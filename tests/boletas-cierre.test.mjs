// node tests/correr.mjs tests/boletas-cierre.test.mjs
// Boletas que esperan el cierre de caja, anulación antes de enviarlas (solo se informa la baja) y lo facturado del mes con su tope.
// El proveedor es un servidor local que imita a EFactura: aquí no sale nada a internet.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomInt } from 'node:crypto';
import { sql, sqlScript } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const pedir = (t, m, ruta, body) => fetch(B + ruta, {
  method: m, headers: { ...(t ? { Authorization: 'Bearer ' + t } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
}).then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));
async function token(u) {
  for (let i = 0; i < 10; i++) {
    const r = await pedir(null, 'POST', '/auth/login', { usuario: u, clave: 'dermofarm' });
    if (r.s !== 429) return r.b.accessToken;
    await new Promise((ok) => setTimeout(ok, 7000));
  }
  throw new Error('login bloqueado');
}
const suf = String(randomInt(1e6));
const esperar = async (fn, que) => { for (let i = 0; i < 80; i++) { if (await fn()) return; await new Promise((ok) => setTimeout(ok, 500)); } assert.fail(`no llegó: ${que}`); };
const estado = (id) => sql(`SELECT estado || '|' || estado_sunat || '|' || baja_estado || '|' || retenido FROM core.comprobante WHERE id = '${id}'`);

let adm, ven, prod, srv, recibidos = [], responde, cfgAntes;
const OK = '[Cod: IMA01] | aceptado';
/** Configuración por la API (vacía la memoria del servidor) y el servidor local por SQL: la API no acepta direcciones internas. */
async function configurar(envioBoletas) {
  const r = await pedir(adm, 'PUT', '/sistema/config/facturacion', { proveedor: 'SIMULADO', url: '', ambiente: 'PRUEBAS', envioBoletas });
  assert.equal(r.s, 200, JSON.stringify(r.b));
  sql(`UPDATE core.configuracion SET valor = valor || '${JSON.stringify({ proveedor: 'EFACTURA', url: `http://127.0.0.1:${srv.address().port}/`, rucPruebas: '20111111111', razonSocial: 'EMPRESA', direccion: 'AV 1', ubigeo: '150101', departamento: 'LIMA', provincia: 'LIMA', distrito: 'LIMA' })}'::jsonb WHERE clave = 'facturacion'`);
}
const vender = (precio = 20, extra = {}) => pedir(ven, 'POST', '/pos/ventas', { comprobante: 'BOLETA', lineas: [{ productoId: prod, cantidad: precio / 20 }], pagos: [{ medio: 'EFECTIVO', monto: precio }], ...extra });
const enviados = (c) => recibidos.filter((x) => x.xml.includes(`<docNumero>${c.numero}</docNumero>`) && x.xml.includes(`<docSerie>${c.serie}</docSerie>`) || x.xml.includes(`>${c.serie}-${c.numero}<`)).map((x) => x.op);
const abrir = async () => { const r = await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: caja }); assert.equal(r.s, 201, JSON.stringify(r.b)); };
const cerrar = async () => { const t = (await pedir(ven, 'GET', '/caja/turno')).b; const r = await pedir(ven, 'POST', '/caja/turno/cerrar', { contado: t.esperado }); assert.equal(r.s, 200, JSON.stringify(r.b)); return r.b; };
let caja;

before(async () => {
  srv = createServer((q, r) => { let b = ''; q.on('data', (x) => { b += x; }).on('end', () => {
    const op = /<soap:Body><(\w+)/.exec(b)[1]; recibidos.push({ op, xml: b });
    r.writeHead(200, { 'Content-Type': 'text/xml' }).end(`<x><${op}Response><${op}Result>${responde(op, b)}</${op}Result></${op}Response></x>`);
  }); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  responde = () => OK;
  cfgAntes = sql("SELECT coalesce((SELECT valor::text FROM core.configuracion WHERE clave = 'facturacion'), '{}')");
  [adm, ven] = await Promise.all(['superadmin', 'cmedina'].map(token));
  sql("UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'");
  const cat = sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  prod = (await pedir(adm, 'POST', '/productos', { nombre: `Jabón cierre ${suf}`, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 20, tipo: 'TERMINADO' })).b.id;
  sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
    VALUES ('APERTURA','PRODUCTO','${prod}','prueba',100000,5,500000,100000,500000,5,core.almacen_principal('PRODUCTOS'),'L1', core.hoy_lima() + 300);`);
  sql(`UPDATE core.producto SET stock = 100000, costo_unitario = 5 WHERE id = '${prod}'`);
  caja = sql("SELECT k.id FROM core.caja k JOIN core.agencia a ON a.id = k.agencia_id WHERE a.principal AND k.estado = 'ACTIVA' ORDER BY k.creado_en LIMIT 1");
  await configurar('AL_CIERRE');
  await new Promise((ok) => setTimeout(ok, 31_000)); // el servidor recuerda la configuración 30 segundos
  await abrir();
});
after(async () => {
  sql("UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'");
  await pedir(adm, 'PUT', '/sistema/config/facturacion', { proveedor: 'SIMULADO', url: '', ambiente: 'PRUEBAS', envioBoletas: 'INMEDIATO' });
  sql(`UPDATE core.configuracion SET valor = '${cfgAntes.replace(/'/g, "''")}'::jsonb || '{"envioBoletas":"INMEDIATO"}' WHERE clave = 'facturacion'`);
  sql("UPDATE core.parametro SET valor = '0' WHERE clave = 'facturacion_tope_mensual'");
  srv.close();
});

test('la boleta espera el cierre; la factura sale al momento; al cerrar se envían solo las válidas', async () => {
  const a = await vender(), b = await vender();
  assert.equal(a.s, 201, JSON.stringify(a.b));
  assert.deepEqual([a.b.estadoSunat, a.b.mensajeSunat], ['PENDIENTE', 'Se envía a SUNAT al cerrar la caja.']);
  const f = await vender(20, { comprobante: 'FACTURA', cliente: { tipoDoc: 'RUC', numero: '20481880522', nombre: 'CLIENTE SAC', direccion: 'AV 2' } });
  assert.equal(f.b.estadoSunat, 'ACEPTADO', JSON.stringify(f.b));
  assert.equal((await pedir(ven, 'GET', '/caja/turno')).b.porEnviar, 2);
  await new Promise((ok) => setTimeout(ok, 17_000)); // la tarea en segundo plano pasa y no la toca
  assert.deepEqual([enviados(a.b), estado(a.b.comprobanteId)], [[], 'EMITIDO|PENDIENTE|NO_APLICA|true']);

  // Anulada antes de enviarse: sin nota de crédito, y a SUNAT solo se le informa la baja (estado 3).
  const an = await pedir(adm, 'POST', `/pos/ventas/${b.b.id}/anular`, { motivo: 'El cliente desistió' });
  assert.deepEqual([an.s, an.b.notaCreditoId], [200, null], JSON.stringify(an.b));
  assert.deepEqual(enviados(b.b), ['procesarResumenDiarioNuevo']);
  assert.equal(estado(b.b.comprobanteId), 'ANULADO|PENDIENTE|ACEPTADO|true');

  const c = await cerrar();
  assert.equal(c.porEnviar, 1);
  await esperar(() => estado(a.b.comprobanteId) === 'EMITIDO|ACEPTADO|NO_APLICA|false', 'boleta enviada al cerrar');
  assert.deepEqual(enviados(a.b), ['procesarBoleta'], 'una sola vez');
  assert.deepEqual(enviados(b.b), ['procesarResumenDiarioNuevo'], 'la anulada nunca se envió como venta');
  await abrir();
});

test('error 2992 del proveedor: la baja queda pendiente y se vuelve a pedir; la boleta anulada nunca sale como venta', async () => {
  const v = await vender();
  responde = () => '[Cod: IMA02] | ERROR SUNAT 2992';
  await pedir(adm, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'Se equivocó de producto' });
  assert.equal(estado(v.b.comprobanteId), 'ANULADO|PENDIENTE|PENDIENTE|true');
  const pend = (await pedir(adm, 'GET', '/facturacion/comprobantes?estadoSunat=PENDIENTE')).b;
  assert.ok(pend.some((x) => x.id === v.b.comprobanteId), 'se ve en Pendientes');
  responde = () => OK;
  assert.equal((await pedir(adm, 'POST', `/facturacion/comprobantes/${v.b.comprobanteId}/reenviar`, {})).b.estado, 'ACEPTADO');
  assert.ok(enviados(v.b).every((op) => op === 'procesarResumenDiarioNuevo'));
  assert.equal((await pedir(adm, 'POST', `/facturacion/comprobantes/${v.b.comprobanteId}/reenviar`, {})).s, 409);
});

test('si SUNAT exige registrarla antes (2105): se envía y luego se da de baja, sin intervención', async () => {
  const v = await vender();
  let visto = false;
  responde = (op) => { if (op === 'procesarBoleta') visto = true; return op === 'procesarResumenDiarioNuevo' && !visto ? '[Cod: IMA02] | ERROR SUNAT 2105' : OK; };
  await pedir(adm, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'Pago rechazado' });
  sql(`UPDATE core.comprobante SET proximo_intento = NULL WHERE id = '${v.b.comprobanteId}'`);
  await esperar(() => estado(v.b.comprobanteId) === 'ANULADO|ACEPTADO|ACEPTADO|false', 'registrada y dada de baja');
  assert.deepEqual(enviados(v.b), ['procesarResumenDiarioNuevo', 'procesarBoleta', 'procesarResumenDiarioNuevo']);
  responde = () => OK;
});

test('con la caja cerrada: nota de crédito, y espera a que SUNAT conozca la boleta', async () => {
  const v = await vender();
  responde = (op) => (op === 'procesarBoleta' ? '[Cod: IMAEX01] | sin servicio' : OK);
  await cerrar(); await abrir();
  await esperar(() => estado(v.b.comprobanteId).endsWith('|false') && enviados(v.b).length > 0, 'intento de envío');
  const an = await pedir(ven, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'Devolución' });
  const quien = an.s === 403 ? adm : ven;
  if (quien === adm) await pedir(adm, 'POST', '/caja/turno/abrir', { montoInicial: 0 });
  const r = an.s === 200 ? an : await pedir(quien, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'Devolución' });
  if (r.b?.codigo === 'SIN_TURNO') { // el administrador no tiene caja: se prueba con el turno del vendedor a su nombre
    sql(`UPDATE core.turno_caja SET usuario_id = (SELECT id FROM core.usuario WHERE usuario = 'superadmin') WHERE estado = 'ABIERTO'`);
    Object.assign(r, await pedir(adm, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'Devolución' }));
  }
  assert.equal(r.s, 200, JSON.stringify(r.b));
  assert.equal(estado(r.b.notaCreditoId), 'EMITIDO|PENDIENTE|NO_APLICA|false', 'la nota espera');
  assert.ok(!recibidos.some((x) => x.op === 'procesarNotaCredito'));
  responde = () => OK;
  sql(`UPDATE core.comprobante SET proximo_intento = NULL WHERE id = '${v.b.comprobanteId}'`);
  await esperar(() => estado(r.b.notaCreditoId) === 'EMITIDO|ACEPTADO|NO_APLICA|false', 'nota enviada después de la boleta');
  sql(`UPDATE core.turno_caja SET usuario_id = (SELECT id FROM core.usuario WHERE usuario = 'cmedina') WHERE estado = 'ABIERTO'`);
});

test('una caja olvidada abierta no se come el plazo: a las 24 horas la boleta sale igual', async () => {
  const v = await vender();
  sql(`UPDATE core.comprobante SET creado_en = now() - interval '25 hours' WHERE id = '${v.b.comprobanteId}'`);
  await esperar(() => estado(v.b.comprobanteId) === 'EMITIDO|ACEPTADO|NO_APLICA|false', 'enviada sin cerrar la caja');
});

test('lo facturado del mes: boletas y facturas menos notas y anuladas; avisa una vez al acercarse al tope', async () => {
  assert.equal((await pedir(ven, 'GET', '/facturacion/acumulado')).s, 403);
  const ver = async () => (await pedir(adm, 'GET', '/facturacion/acumulado')).b;
  const a = await ver();
  assert.equal(a.meses.length, 12);
  assert.equal(a.nivel, 'SIN_TOPE');
  const propio = Number(sql(`SELECT coalesce(sum(CASE WHEN tipo LIKE 'NC_%' THEN -total ELSE total END), 0) FROM core.comprobante WHERE codigo_sunat IS NOT NULL AND estado = 'EMITIDO'
    AND estado_sunat <> 'RECHAZADO' AND date_trunc('month', fecha_emision) = date_trunc('month', core.hoy_lima())`));
  assert.equal(a.meses[0].total, propio);
  const v = await vender(40);
  await pedir(adm, 'POST', `/pos/ventas/${(await vender(60)).b.id}/anular`, { motivo: 'No cuenta en el total' });
  assert.equal((await vender(20, { comprobante: 'NOTA_PEDIDO' })).s, 201);
  const b = await ver();
  assert.equal(+(b.meses[0].total - a.meses[0].total).toFixed(2), 40, 'ni la anulada ni la nota de pedido suman');
  assert.equal(+(b.meses[0].boletas - a.meses[0].boletas).toFixed(2), 40);
  assert.equal(v.s, 201);

  const tope = Math.ceil(b.meses[0].total / 0.9);
  const avisos = () => Number(sql(`SELECT count(*) FROM core.notificacion n JOIN core.usuario u ON u.id = n.usuario_id WHERE u.usuario = 'superadmin' AND n.tipo = 'facturacion' AND n.titulo LIKE '%tope%' AND n.creado_en > now() - interval '3 minutes'`));
  const antes = avisos();
  assert.equal((await pedir(adm, 'PATCH', '/parametros/facturacion_tope_mensual', { valor: String(tope) })).s, 200);
  assert.equal((await ver()).nivel, 'CERCA');
  await esperar(() => avisos() === antes + 1, 'aviso de cercanía');
  await new Promise((ok) => setTimeout(ok, 17_000));
  assert.equal(avisos(), antes + 1, 'una sola vez');
  assert.equal((await pedir(adm, 'PATCH', '/parametros/facturacion_alerta', { valor: '1.5' })).s, 422);
  assert.equal((await vender(Math.ceil((tope * 0.2) / 20) * 20, { cliente: { tipoDoc: 'DNI', numero: '45678912', nombre: 'Ana Ruiz' } })).s, 201, 'pasar el tope no bloquea la venta');
  assert.equal((await ver()).nivel, 'SUPERADO');
});

test('con envío inmediato la boleta sale al cobrar, como antes', async () => {
  await configurar('INMEDIATO');
  const v = await vender();
  await esperar(() => estado(v.b.comprobanteId) === 'EMITIDO|ACEPTADO|NO_APLICA|false', 'envío inmediato');
});
