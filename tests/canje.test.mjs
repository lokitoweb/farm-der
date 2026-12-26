// node tests/correr.mjs tests/canje.test.mjs
// Canje de comprobantes que SUNAT ya no acepta, régimen con tope del año, firmas de la liquidación y RUC del proveedor. Proveedor SIMULADO: nada sale a internet.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { sql, sqlScript } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const pedir = (t, m, ruta, body) => fetch(B + ruta, {
  method: m, headers: { Connection: 'close', ...(t ? { Authorization: 'Bearer ' + t } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
}).then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));
async function token(u) {
  for (let i = 0; i < 10; i++) {
    const r = await pedir(null, 'POST', '/auth/login', { usuario: u, clave: 'dermofarm' });
    if (r.s !== 429) return r.b.accessToken;
    await new Promise((ok) => setTimeout(ok, 7000));
  }
  throw new Error('login bloqueado');
}
const suf = String(randomInt(1e6)), PARAMS = ['canje_comprobantes', 'facturacion_regimen', 'facturacion_tope_anual', 'liquidacion_firmas', 'proveedor_ruc_obligatorio'];
const poner = (clave, valor) => pedir(adm, 'PATCH', `/parametros/${clave}`, { valor });
const dia = (n) => sql(`SELECT core.hoy_lima() - ${n}`);
let adm, ven, prod, turno, antes, cfgAntes;
const vender = async (extra = {}) => { const r = await pedir(ven, 'POST', '/pos/ventas', { comprobante: 'BOLETA', lineas: [{ productoId: prod, cantidad: 1 }], pagos: [{ medio: 'EFECTIVO', monto: 20 }], ...extra }); assert.equal(r.s, 201, JSON.stringify(r.b)); return r.b.comprobanteId; };
const dejar = (id, estado, dias, codigo = '', intentos = 0) => sql(`UPDATE core.comprobante SET retenido = false, estado_sunat = '${estado}', sunat_codigo = '${codigo}', intentos = ${intentos}, enviando_hasta = NULL, fecha_emision = core.hoy_lima() - ${dias}, proximo_intento = now() + interval '1 day' WHERE id = '${id}'`);
const canjear = (id, x = {}, t = adm) => pedir(t, 'POST', `/facturacion/comprobantes/${id}/canjear`, { fecha: dia(0), motivo: 'Venció el plazo', ...x });
const fila = (id) => sql(`SELECT estado || '|' || estado_sunat FROM core.comprobante WHERE id = '${id}'`);

before(async () => {
  [adm, ven] = await Promise.all(['superadmin', 'cmedina'].map(token));
  cfgAntes = sql("SELECT coalesce((SELECT valor::text FROM core.configuracion WHERE clave = 'facturacion'), '{}')");
  antes = PARAMS.map((k) => [k, sql(`SELECT valor FROM core.parametro WHERE clave = '${k}'`)]);
  assert.equal((await pedir(adm, 'PUT', '/sistema/config/facturacion', { proveedor: 'SIMULADO', url: '', ambiente: 'PRUEBAS', envioBoletas: 'INMEDIATO' })).s, 200);
  assert.equal((await poner('canje_comprobantes', 'true')).s, 200);
  sql("UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'");
  const cat = sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  prod = (await pedir(adm, 'POST', '/productos', { nombre: `Gel canje ${suf}`, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 20, tipo: 'TERMINADO' })).b.id;
  sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
    VALUES ('APERTURA','PRODUCTO','${prod}','prueba',1000,5,5000,1000,5000,5,core.almacen_principal('PRODUCTOS'),'L1', core.hoy_lima() + 300);`);
  sql(`UPDATE core.producto SET stock = 1000, costo_unitario = 5 WHERE id = '${prod}'`);
  const caja = sql("SELECT k.id FROM core.caja k JOIN core.agencia a ON a.id = k.agencia_id WHERE a.principal AND k.estado = 'ACTIVA' ORDER BY k.creado_en LIMIT 1");
  const t = await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: caja });
  assert.equal(t.s, 201, JSON.stringify(t.b));
  turno = (await pedir(ven, 'GET', '/caja/turno')).b;
});
after(() => {
  sql(`UPDATE core.configuracion SET valor = '${cfgAntes.replace(/'/g, "''")}'::jsonb WHERE clave = 'facturacion'`);
  for (const [k, v] of antes) sql(`UPDATE core.parametro SET valor = '${v}' WHERE clave = '${k}'`);
  sql("UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'");
});

test('canje: factura vencida → una nueva con el número siguiente; no toca stock, caja ni lo facturado', async () => {
  const id = await vender({ comprobante: 'FACTURA', cliente: { tipoDoc: 'RUC', numero: '20133531239', nombre: `Empresa ${suf} SAC`, direccion: 'AV 1' } });
  const foto = () => sql(`SELECT (SELECT stock FROM core.producto WHERE id = '${prod}') || '|' || (SELECT count(*) || '/' || sum(monto) FROM core.venta_pago WHERE turno_id = '${turno.id}')`);
  dejar(id, 'PENDIENTE', 3);
  assert.equal((await canjear(id)).s, 409, 'dentro del plazo todavía se puede enviar');
  dejar(id, 'PENDIENTE', 4);
  const total = async () => (await pedir(adm, 'GET', '/facturacion/acumulado')).b.anual.total;
  const [f0, t0] = [foto(), await total()];
  const d = (await pedir(adm, 'GET', `/facturacion/comprobantes/${id}`)).b;
  assert.deepEqual(d.canje, { desde: dia(3), hasta: dia(0), dudoso: false });
  assert.equal((await canjear(id, { fecha: dia(4) })).s, 422, 'fecha que SUNAT no aceptaría');
  assert.equal((await canjear(id, { fecha: dia(-1) })).s, 422, 'fecha futura');
  assert.equal((await canjear(id, { motivo: 'x' })).s, 422);
  assert.equal((await canjear(id, {}, ven)).s, 403);
  // Dos clics a la vez: solo uno canjea.
  const [a, b] = await Promise.all([canjear(id, { fecha: dia(1) }), canjear(id, { fecha: dia(1) })]);
  assert.deepEqual([a.s, b.s].sort(), [201, 409], JSON.stringify([a.b, b.b]));
  const n = a.s === 201 ? a.b : b.b;
  assert.deepEqual([n.serie, n.numero > d.numero, n.estadoSunat], [d.serie, true, 'ACEPTADO']);
  assert.equal(fila(id), 'CONVERTIDO|NO_APLICA');
  assert.equal(foto(), f0);
  // Con el año recién empezado, la fecha anterior podía ser del año pasado.
  if (dia(4).slice(0, 4) === dia(0).slice(0, 4)) assert.equal(await total(), t0, 'se cuenta una sola vez');
  const nuevo = (await pedir(adm, 'GET', `/facturacion/comprobantes/${n.id}`)).b, viejo = (await pedir(adm, 'GET', `/facturacion/comprobantes/${id}`)).b;
  assert.deepEqual([nuevo.fecha, nuevo.referencia, nuevo.totales.total, nuevo.cliente.numero, nuevo.canje], [dia(1), `${d.serie}-${d.numero}`, 20, '20133531239', null]);
  assert.deepEqual([viejo.canjeadoPor, viejo.canje, viejo.motivo], [`${n.serie}-${n.numero}`, null, 'Venció el plazo']);
  assert.equal((await pedir(adm, 'POST', `/facturacion/comprobantes/${id}/reenviar`, {})).s, 409, 'el canjeado no se envía');
  assert.equal(sql(`SELECT count(*) FROM audit.evento WHERE entidad_id = '${id}' AND accion = 'COMPROBANTE_CANJEADO'`), '1');
  const det = (await pedir(ven, 'GET', `/caja/turnos/${turno.id}`)).b.comprobantes;
  assert.ok(det.some((x) => x.id === n.id) && !det.some((x) => x.id === id), 'la liquidación lista solo el nuevo');
  // Anular después recae en el comprobante nuevo.
  assert.equal((await pedir(adm, 'POST', `/pos/ventas/${nuevo.ventaId}/anular`, { motivo: 'Devolvió el producto' })).s, 200);
  assert.deepEqual([fila(n.id).split('|')[0], fila(id)], ['ANULADO', 'CONVERTIDO|NO_APLICA']);
});

test('canje: rechazada sí, aceptada no; si pudo llegar a SUNAT pide comprobarlo; se apaga en Parámetros', async () => {
  const [ok, rech, red, dup] = [await vender(), await vender(), await vender(), await vender()];
  dejar(ok, 'ACEPTADO', 9); dejar(rech, 'RECHAZADO', 0, '2323'); dejar(red, 'PENDIENTE', 8, 'RED', 3); dejar(dup, 'RECHAZADO', 0, 'IMA02');
  sql(`UPDATE core.comprobante SET sunat_mensaje = 'ERROR SUNAT 1033 registrado previamente' WHERE id = '${dup}'`);
  assert.equal((await canjear(ok)).s, 409, 'lo aceptado va con nota de crédito');
  for (const id of [red, dup]) {
    assert.equal((await pedir(adm, 'GET', `/facturacion/comprobantes/${id}`)).b.canje.dudoso, true);
    assert.equal((await canjear(id)).b.codigo, 'CONFIRMAR_NO_LLEGO');
  }
  assert.equal((await poner('canje_comprobantes', 'false')).s, 200);
  assert.equal((await canjear(rech)).s, 409);
  assert.equal((await poner('canje_comprobantes', 'true')).s, 200);
  assert.equal((await canjear(rech)).s, 201);
  assert.equal((await canjear(red, { confirmado: true })).s, 201);
  const lista = (await pedir(adm, 'GET', '/facturacion/comprobantes?estadoSunat=RECHAZADO')).b;
  assert.ok(lista.some((x) => x.id === dup && x.canjeable) && !lista.some((x) => x.id === rech));
  assert.equal((await canjear(dup, { confirmado: true })).s, 201);
});

test('régimen y tope del año: valores válidos, nivel y monto sin IGV', async () => {
  assert.equal((await poner('facturacion_regimen', 'OTRO')).s, 422);
  assert.equal((await poner('facturacion_regimen', 'RER')).s, 200);
  const a = (await pedir(adm, 'GET', '/facturacion/acumulado')).b;
  assert.equal(a.regimen, 'RER');
  assert.equal(a.anual.total, +a.meses.filter((m) => m.mes.startsWith(String(a.anual.anio))).reduce((s, m) => s + m.sinIgv, 0).toFixed(2));
  assert.ok(a.anual.total > 0);
  await poner('facturacion_tope_anual', String(a.anual.total));
  assert.equal((await pedir(adm, 'GET', '/facturacion/acumulado')).b.anual.nivel, 'SUPERADO');
  await poner('facturacion_tope_anual', '0');
  assert.equal((await pedir(adm, 'GET', '/facturacion/acumulado')).b.anual.nivel, 'SIN_TOPE');
});

test('firmas de la liquidación y RUC del proveedor: configurables', async () => {
  assert.equal((await poner('liquidacion_firmas', 'a,b,c,d,e')).s, 422);
  assert.equal((await poner('liquidacion_firmas', 'Vendedor ,Supervisor,, Gerente')).s, 200);
  assert.deepEqual((await pedir(ven, 'GET', `/caja/turnos/${turno.id}`)).b.firmas, ['Vendedor', 'Supervisor', 'Gerente']);

  await poner('proveedor_ruc_obligatorio', 'false');
  const p = await pedir(adm, 'POST', '/proveedores', { razonSocial: `Sin RUC ${suf}` });
  assert.equal(p.s, 201);
  await poner('proveedor_ruc_obligatorio', 'true');
  assert.equal((await pedir(ven, 'GET', '/catalogos')).b.rucProveedorObligatorio, true);
  assert.equal((await pedir(adm, 'POST', '/proveedores', { razonSocial: `Otro sin RUC ${suf}` })).b.codigo, 'RUC_OBLIGATORIO');
  assert.equal((await pedir(adm, 'PATCH', `/proveedores/${p.b.id}`, { razonSocial: `Sin RUC ${suf}`, telefono: '987654321' })).s, 200, 'el que ya estaba sin RUC se puede corregir');
  sql(`UPDATE core.proveedor SET ruc = '20999${suf.padStart(6, '0')}' WHERE id = '${p.b.id}'`);
  assert.equal((await pedir(adm, 'PATCH', `/proveedores/${p.b.id}`, { razonSocial: `Sin RUC ${suf}`, ruc: '' })).s, 422, 'no se le quita');
  sql(`DELETE FROM core.proveedor WHERE id = '${p.b.id}'`);
});
