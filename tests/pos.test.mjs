// node tests/correr.mjs tests/pos.test.mjs
// Fase 4 · Punto de venta: turno de caja, stock FEFO por agencia, pago mixto, comprobantes (boleta, factura, nota de pedido,
// cortesía), facturación simulada, nota de crédito al anular, correlativos sin saltos, consulta DNI/RUC y cierre con arqueo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { sql, sqlScript } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const pedir = (t, m, ruta, body, extra = {}) => fetch(B + ruta, {
  method: m, headers: { ...(t ? { Authorization: 'Bearer ' + t } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra },
  body: body ? JSON.stringify(body) : undefined,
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
const almProd = () => sql("SELECT core.almacen_principal('PRODUCTOS')");
const lote = (prod, l) => Number(sql(`SELECT coalesce(sum(saldo),0) FROM core.lote_producto WHERE producto_id = '${prod}' AND lote = '${l}'`));
/** Producto terminado con lotes en el almacén de productos de la agencia principal. */
async function producto(adm, nombre, precio, lotes, extra = {}) {
  const cat = sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  const id = (await pedir(adm, 'POST', '/productos', { nombre: `${nombre} ${suf}`, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: precio, tipo: 'TERMINADO', ...extra })).b.id;
  let stock = 0;
  for (const l of lotes) {
    stock += l.cantidad;
    sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
      VALUES ('APERTURA','PRODUCTO','${id}','prueba',${l.cantidad},${precio / 3},${l.cantidad * precio / 3},${stock},${stock * precio / 3},${precio / 3},'${almProd()}','${l.lote}', core.hoy_lima() + ${l.dias});`);
  }
  sql(`UPDATE core.producto SET stock = ${stock}, costo_unitario = ${precio / 3} WHERE id = '${id}'`);
  return id;
}
const rucValido = () => {
  const b = '20' + String(randomInt(1e8)).padStart(8, '0');
  const r = 11 - ([...b].reduce((s, d, i) => s + Number(d) * [5, 4, 3, 2, 7, 6, 5, 4, 3, 2][i], 0) % 11);
  return b + String(r === 10 ? 0 : r === 11 ? 1 : r);
};

let ven, adm, crema, exonerado, conReceta, caja1, caja2; // cada persona abre su propia caja
before(async () => {
  [ven, adm] = await Promise.all(['cmedina', 'lbermudez'].map(token));
  // Cierra turnos que hayan quedado de corridas anteriores.
  sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`);
  crema = await producto(adm, 'Crema hidratante', 20, [{ lote: 'CR-VENCIDO', cantidad: 50, dias: -1 }, { lote: 'CR-CERCA', cantidad: 3, dias: 30 }, { lote: 'CR-LEJOS', cantidad: 20, dias: 300 }]);
  exonerado = await producto(adm, 'Producto exonerado', 10, [{ lote: 'EX-1', cantidad: 10, dias: 300 }], { afectacionIgv: '20' });
  conReceta = await producto(adm, 'Producto con receta', 15, [{ lote: 'RX-1', cantidad: 10, dias: 300 }], { requiereReceta: true });
  const ag = sql('SELECT id FROM core.agencia WHERE principal');
  caja1 = sql(`SELECT id FROM core.caja WHERE agencia_id = '${ag}' ORDER BY creado_en, nombre LIMIT 1`);
  caja2 = (await pedir(adm, 'POST', `/agencias/${ag}/cajas`, { nombre: `POS ${suf}`, seriesPropias: false })).b.id;
  sql(`UPDATE core.configuracion SET valor = valor || '{"proveedor":"SIMULADO"}' WHERE clave = 'consultas'`);
  assert.equal((await pedir(await token('superadmin'), 'PUT', '/sistema/config/facturacion', { proveedor: 'SIMULADO', url: '', ambiente: 'PRUEBAS', envioBoletas: 'INMEDIATO' })).s, 200); // el envío al cierre se prueba en boletas-cierre
});
after(() => { sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`); sql(`UPDATE core.caja SET estado = 'INACTIVA' WHERE id = '${caja2}'`); });

const boleta = (lineas, pagos, extra = {}) => ({ comprobante: 'BOLETA', lineas, pagos, ...extra });

test('sin turno abierto no se vende; un turno por cajero', async () => {
  const r = await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: crema, cantidad: 1 }], [{ medio: 'EFECTIVO', monto: 20 }]));
  assert.equal(r.s, 409);
  assert.equal(r.b.codigo, 'SIN_TURNO');
  assert.equal((await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 100, cajaId: caja1 })).s, 201);
  assert.equal((await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 100, cajaId: caja1 })).s, 409);
});

test('boleta en efectivo: vuelto, stock FEFO vigente del almacén de la agencia y aceptación (simulada)', async () => {
  const r = await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: crema, cantidad: 4 }], [{ medio: 'EFECTIVO', monto: 100 }]));
  assert.equal(r.s, 201, JSON.stringify(r.b));
  assert.equal(r.b.total, 80);
  assert.equal(r.b.vuelto, 20);
  assert.match(r.b.serie, /^B\d{3}$/);
  assert.equal(r.b.estadoSunat, 'ACEPTADO');
  assert.equal(lote(crema, 'CR-CERCA'), 0, 'sale primero el que vence antes');
  assert.equal(lote(crema, 'CR-LEJOS'), 19);
  assert.equal(lote(crema, 'CR-VENCIDO'), 50, 'nunca se vende un vencido');
  assert.equal(sql(`SELECT sum(monto) FROM core.venta_pago WHERE venta_id = '${r.b.id}'`), '80.00', 'en caja queda lo cobrado, no lo entregado');
  const c = await pedir(ven, 'GET', `/facturacion/comprobantes/${r.b.comprobanteId}`);
  assert.equal(c.b.totales.igv, 12.2);
  assert.equal(c.b.totales.gravada, 67.8);
  assert.ok(c.b.qr.startsWith('data:image/png'), 'representación impresa con QR');
  assert.equal(c.b.totales.letras, 'OCHENTA CON 00/100 SOLES');
  assert.equal(c.b.prueba, true, 'simulado: la impresión avisa que no tiene validez');
  assert.equal(c.b.hash, '', 'nunca se inventa el valor resumen');
});

test('pago mixto con número de operación; pagos incompletos o sin referencia se rechazan', async () => {
  const lineas = [{ productoId: crema, cantidad: 2 }];
  assert.equal((await pedir(ven, 'POST', '/pos/ventas', boleta(lineas, [{ medio: 'EFECTIVO', monto: 10 }, { medio: 'YAPE', monto: 30 }]))).s, 422, 'Yape sin operación');
  assert.equal((await pedir(ven, 'POST', '/pos/ventas', boleta(lineas, [{ medio: 'EFECTIVO', monto: 10 }]))).s, 422, 'incompleto');
  assert.equal((await pedir(ven, 'POST', '/pos/ventas', boleta(lineas, [{ medio: 'YAPE', monto: 50, referencia: '123' }]))).s, 422, 'solo el efectivo da vuelto');
  const ok = await pedir(ven, 'POST', '/pos/ventas', boleta(lineas, [{ medio: 'EFECTIVO', monto: 10 }, { medio: 'YAPE', monto: 30, referencia: 'OP-998877' }]));
  assert.equal(ok.s, 201, JSON.stringify(ok.b));
  assert.equal(sql(`SELECT forma_pago FROM core.venta WHERE id = '${ok.b.id}'`), 'MIXTO');
});

test('reglas: stock vigente, receta obligatoria, descuento máximo y boleta con DNI desde el umbral', async () => {
  const s = await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: crema, cantidad: 30 }], [{ medio: 'EFECTIVO', monto: 600 }]));
  assert.equal(s.s, 409, 'los vencidos no cuentan como stock');
  assert.equal((await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: conReceta, cantidad: 1 }], [{ medio: 'EFECTIVO', monto: 15 }]))).b.codigo, 'REQUIERE_RECETA');
  assert.equal((await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: crema, cantidad: 1, descuento: 5 }], [{ medio: 'EFECTIVO', monto: 15 }]))).s, 403, '25 % sin permiso');
  sql(`UPDATE core.parametro SET valor = '50' WHERE clave = 'boleta_monto_identificacion'`);
  const sinDni = await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: crema, cantidad: 3 }], [{ medio: 'EFECTIVO', monto: 60 }]));
  assert.equal(sinDni.b.codigo, 'BOLETA_SIN_DOCUMENTO');
  const conDni = await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: crema, cantidad: 3 }], [{ medio: 'EFECTIVO', monto: 60 }], { cliente: { tipoDoc: 'DNI', numero: '45678912', nombre: 'María Pérez' } }));
  assert.equal(conDni.s, 201, JSON.stringify(conDni.b));
  sql(`UPDATE core.parametro SET valor = '700' WHERE clave = 'boleta_monto_identificacion'`);
});

test('factura: RUC válido, razón social y dirección; IGV por afectación (gravado y exonerado)', async () => {
  const lineas = [{ productoId: crema, cantidad: 1 }, { productoId: exonerado, cantidad: 2 }];
  assert.equal((await pedir(ven, 'POST', '/pos/ventas', { comprobante: 'FACTURA', lineas, pagos: [{ medio: 'EFECTIVO', monto: 40 }], cliente: { tipoDoc: 'RUC', numero: '20123456780', nombre: 'X', direccion: 'Y' } })).s, 422);
  const ruc = rucValido();
  const f = await pedir(ven, 'POST', '/pos/ventas', { comprobante: 'FACTURA', lineas, pagos: [{ medio: 'TRANSFERENCIA', monto: 40, referencia: 'TRF-1' }],
    cliente: { tipoDoc: 'RUC', numero: ruc, nombre: 'Clínica Dermatológica SAC', direccion: 'Av. Siempre Viva 123' } });
  assert.equal(f.s, 201, JSON.stringify(f.b));
  assert.match(f.b.serie, /^F\d{3}$/);
  const c = (await pedir(ven, 'GET', `/facturacion/comprobantes/${f.b.comprobanteId}`)).b;
  assert.equal(c.totales.exonerada, 20);
  assert.equal(c.totales.gravada, 16.95);
  assert.equal(c.totales.igv, 3.05);
  assert.equal(c.totales.total, 40);
  assert.equal(c.cliente.tipoDoc, '6');
  assert.equal(sql(`SELECT count(*) FROM core.cliente WHERE doc_tipo = 'RUC' AND doc_numero = '${ruc}'`), '1', 'el cliente queda registrado');
});

test('cortesía: con permiso, sin pagos ni ingreso en caja, operación gratuita y descuenta stock', async () => {
  assert.equal((await pedir(ven, 'POST', '/pos/ventas', { comprobante: 'CORTESIA', lineas: [{ productoId: crema, cantidad: 1 }] })).s, 403);
  assert.equal((await pedir(adm, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: caja2 })).s, 201);
  const antes = lote(crema, 'CR-LEJOS');
  const r = await pedir(adm, 'POST', '/pos/ventas', { comprobante: 'CORTESIA', lineas: [{ productoId: crema, cantidad: 1 }] });
  assert.equal(r.s, 201, JSON.stringify(r.b));
  assert.equal(r.b.total, 0);
  assert.equal(sql(`SELECT op_gratuita FROM core.comprobante WHERE id = '${r.b.comprobanteId}'`), '20.00');
  assert.equal(sql(`SELECT count(*) FROM core.venta_pago WHERE venta_id = '${r.b.id}'`), '0');
  assert.equal(lote(crema, 'CR-LEJOS'), antes - 1);
});

test('nota de pedido → factura sin volver a registrar la venta', async () => {
  const np = await pedir(ven, 'POST', '/pos/ventas', { comprobante: 'NOTA_PEDIDO', lineas: [{ productoId: exonerado, cantidad: 1 }], pagos: [{ medio: 'EFECTIVO', monto: 10 }] });
  assert.equal(np.s, 201);
  assert.equal(np.b.estadoSunat, 'NO_APLICA');
  const conv = await pedir(ven, 'POST', `/facturacion/comprobantes/${np.b.comprobanteId}/convertir`, { tipo: 'FACTURA', cliente: { tipoDoc: 'RUC', numero: rucValido(), nombre: 'Empresa SAC', direccion: 'Lima' } });
  assert.equal(conv.s, 201, JSON.stringify(conv.b));
  assert.equal(sql(`SELECT estado FROM core.comprobante WHERE id = '${np.b.comprobanteId}'`), 'CONVERTIDO');
  assert.equal((await pedir(ven, 'POST', `/facturacion/comprobantes/${np.b.comprobanteId}/convertir`, { tipo: 'BOLETA', cliente: {} })).s, 409, 'una sola vez');
});

test('anular con la caja abierta: sin nota de crédito, el stock vuelve a su lote y el dinero sale de la caja de la venta', async () => {
  const v = await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: crema, cantidad: 2 }], [{ medio: 'EFECTIVO', monto: 40 }]));
  const antes = lote(crema, 'CR-LEJOS');
  assert.equal((await pedir(ven, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'Cliente se arrepintió' })).s, 403, 'el cajero no anula');
  const a = await pedir(adm, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'Cliente se arrepintió' });
  assert.equal(a.s, 200, JSON.stringify(a.b));
  assert.equal(lote(crema, 'CR-LEJOS'), antes + 2);
  assert.equal(a.b.notaCreditoId, null);
  assert.equal(sql(`SELECT string_agg(tipo || '|' || estado || '|' || baja_estado, ',') FROM core.comprobante WHERE venta_id = '${v.b.id}'`), 'BOLETA|ANULADO|ACEPTADO', 'solo la boleta, dada de baja');
  assert.equal(sql(`SELECT count(DISTINCT turno_id) FROM core.venta_pago WHERE venta_id = '${v.b.id}'`), '1', 'sale de la misma caja');
  assert.equal(sql(`SELECT sum(monto) FROM core.venta_pago WHERE venta_id = '${v.b.id}'`), '0.00', 'cobro y devolución se compensan');
  assert.equal((await pedir(adm, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'otra vez' })).s, 409);
});

test('idempotencia y correlativos sin saltos con ventas simultáneas', async () => {
  const clave = randomUUID();
  const cuerpo = boleta([{ productoId: exonerado, cantidad: 1 }], [{ medio: 'EFECTIVO', monto: 10 }]);
  const a = await pedir(ven, 'POST', '/pos/ventas', cuerpo, { 'Idempotency-Key': clave });
  const b = await pedir(ven, 'POST', '/pos/ventas', cuerpo, { 'Idempotency-Key': clave });
  assert.equal(a.b.id, b.b.id, 'un reintento no duplica la venta');
  const r = await Promise.all(Array.from({ length: 4 }, () => pedir(ven, 'POST', '/pos/ventas', cuerpo)));
  r.forEach((x) => assert.equal(x.s, 201, JSON.stringify(x.b)));
  const nums = r.map((x) => x.b.numero).sort((m, n) => m - n);
  assert.equal(new Set(nums).size, 4);
  assert.equal(nums[3] - nums[0], 3, 'consecutivos, sin saltos');
});

test('consulta DNI/RUC: validación, proveedor simulado y caché', async () => {
  assert.equal((await pedir(ven, 'GET', '/consultas/dni/123')).s, 422);
  const dni = String(randomInt(1e7, 1e8 - 1));
  const r = await pedir(ven, 'GET', `/consultas/dni/${dni}`);
  assert.equal(r.s, 200, JSON.stringify(r.b));
  assert.equal(r.b.simulado, true);
  assert.equal(sql(`SELECT count(*) FROM core.consulta_documento WHERE tipo = 'DNI' AND numero = '${dni}'`), '1');
  assert.match((await pedir(ven, 'GET', `/consultas/dni/${dni}`)).b.fuente, /caché/);
});

/** RUC válido (dígito verificador módulo 11) con el prefijo dado. */
function ruc(prefijo, ocho) {
  const diez = `${prefijo}${ocho}`, pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const r = 11 - ([...diez].reduce((s, d, i) => s + Number(d) * pesos[i], 0) % 11);
  return `${diez}${r === 10 ? 0 : r === 11 ? 1 : r}`;
}

test('consulta DNI/RUC: padrón SUNAT local, DNI dentro del RUC 10, clientes propios y caché permanente', async () => {
  const sa = await token('superadmin');
  assert.equal((await pedir(sa, 'GET', '/sistema/padron')).s, 200, 'crea el esquema del padrón si no existe');
  const ocho = String(randomInt(1e7, 1e8 - 1)), dni = String(randomInt(1e7, 1e8 - 1));
  const empresa = ruc('20', ocho), persona = ruc('10', dni);
  sql(`INSERT INTO padron.ruc (ruc, nombre, estado, condicion, direccion) VALUES
       ('${empresa}', 'LABORATORIO PADRON S.A.C.', 'ACTIVO', 'HABIDO', 'AV. PRUEBA NRO. 1'),
       ('${persona}', 'QUISPE MAMANI ROSA', 'ACTIVO', 'HABIDO', '') ON CONFLICT DO NOTHING`);
  try {
    const r = await pedir(ven, 'GET', `/consultas/ruc/${empresa}`);
    assert.equal(r.s, 200, JSON.stringify(r.b));
    assert.equal(r.b.nombre, 'LABORATORIO PADRON S.A.C.');
    assert.equal(r.b.fuente, 'Padrón SUNAT');
    // El DNI de una persona con RUC 10 sale del mismo padrón.
    const d = await pedir(ven, 'GET', `/consultas/dni/${dni}`);
    assert.equal(d.b.nombre, 'QUISPE MAMANI ROSA');
    assert.equal(d.b.fuente, 'Padrón SUNAT');
    // Queda guardado: la segunda vez no se busca de nuevo, aunque el padrón ya no lo tenga.
    sql(`DELETE FROM padron.ruc WHERE ruc = '${persona}'`);
    assert.match((await pedir(ven, 'GET', `/consultas/dni/${dni}`)).b.fuente, /Padrón SUNAT \(caché\)/);
    // Un RUC que el padrón marca como no habido no se puede facturar.
    sql(`UPDATE padron.ruc SET condicion = 'NO HABIDO' WHERE ruc = '${empresa}'`);
    const f = await pedir(ven, 'GET', `/consultas/ruc/${empresa}`);
    assert.equal(f.b.condicion, 'NO HABIDO', 'el padrón manda sobre lo guardado: el estado del RUC cambia');
  } finally { sql(`DELETE FROM padron.ruc WHERE ruc IN ('${empresa}', '${persona}')`); }

  // Un DNI que ya es cliente de la empresa se toma de ahí (sin pedirlo afuera ni duplicarlo en la caché).
  const propio = String(randomInt(1e7, 1e8 - 1));
  // Código fuera de la numeración CLI-0001… (que sigue al máximo): así la prueba no altera los códigos del sistema.
  sql(`INSERT INTO core.cliente (codigo, nombre, doc_tipo, doc_numero) VALUES ('TEST-${propio}', 'Ana Torres Ríos', 'DNI', '${propio}')`);
  const c = await pedir(ven, 'GET', `/consultas/dni/${propio}`);
  assert.equal(c.b.fuente, 'Clientes');
  assert.equal(c.b.nombre, 'ANA TORRES RÍOS');
  assert.equal(sql(`SELECT count(*) FROM core.consulta_documento WHERE tipo = 'DNI' AND numero = '${propio}'`), '0');
});

test('consulta DNI/RUC: los respaldos guardan su token cifrado y rechazan direcciones internas', async () => {
  const adm = await token('superadmin');
  const actual = (await pedir(adm, 'GET', '/sistema/config')).b.consultas;
  const base = { proveedor: actual.proveedor, url: actual.url ?? '', token: actual.token ?? '', diasCache: actual.diasCache ?? 30 };
  const malo = await pedir(adm, 'PUT', '/sistema/config/consultas', { ...base, url2: 'https://127.0.0.1/dni/{numero}', token2: 'x' });
  assert.equal(malo.s, 422, JSON.stringify(malo.b));
  const r = await pedir(adm, 'PUT', '/sistema/config/consultas', { ...base, url2: 'https://example.com/v2/reniec/{tipo}?numero={numero}', token2: 'secreto-respaldo' });
  assert.equal(r.s, 200, JSON.stringify(r.b));
  assert.notEqual(r.b.token2, 'secreto-respaldo', 'el token no vuelve a mostrarse');
  assert.doesNotMatch(sql("SELECT valor->>'token2' FROM core.configuracion WHERE clave = 'consultas'"), /secreto-respaldo/, 'se guarda cifrado');
  await pedir(adm, 'PUT', '/sistema/config/consultas', { ...base, url2: '', token2: '' });
});

test('cierre de turno con arqueo por medio de pago; después del cierre se anula con nota de crédito', async () => {
  const v = await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: crema, cantidad: 1 }], [{ medio: 'EFECTIVO', monto: 20 }]));
  assert.equal((await pedir(adm, 'GET', `/facturacion/comprobantes/${v.b.comprobanteId}`)).b.anulaDirecto, true);
  const t = (await pedir(ven, 'GET', '/caja/turno')).b;
  assert.ok(t.esperado.EFECTIVO > 100);
  const malo = await pedir(ven, 'POST', '/caja/turno/cerrar', { contado: { ...t.esperado, EFECTIVO: t.esperado.EFECTIVO - 5 } });
  assert.equal(malo.s, 422, 'una diferencia exige observación');
  const ok = await pedir(ven, 'POST', '/caja/turno/cerrar', { contado: t.esperado });
  assert.equal(ok.s, 200, JSON.stringify(ok.b));
  assert.equal(ok.b.diferencia, 0);
  assert.equal((await pedir(ven, 'GET', '/caja/turno')).b, null);
  assert.ok((await pedir(adm, 'GET', '/caja/turnos')).b.some((x) => x.id === t.id));
  assert.equal((await pedir(adm, 'GET', `/facturacion/comprobantes/${v.b.comprobanteId}`)).b.anulaDirecto, false);
  await pedir(adm, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: caja2 }); // 409 si ya está abierto
  const a = await pedir(adm, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'Devolución al día siguiente' });
  assert.equal(a.s, 200, JSON.stringify(a.b));
  assert.equal(sql(`SELECT tipo || '|' || codigo_sunat || '|' || estado_sunat FROM core.comprobante WHERE id = '${a.b.notaCreditoId}'`), 'NC_BOLETA|07|ACEPTADO');
  assert.equal(sql(`SELECT estado || '|' || baja_estado FROM core.comprobante WHERE id = '${v.b.comprobanteId}'`), 'EMITIDO|NO_APLICA');
  assert.equal(sql(`SELECT coalesce(sum(monto), 0) FROM core.venta_pago WHERE venta_id = '${v.b.id}' AND turno_id = '${t.id}'`), '20.00', 'la caja cerrada no se toca');
});

test('venta mixta: producto + preparación verificada de la receta; la preparación queda entregada y la receta atendida', async () => {
  assert.equal((await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: caja1 })).s, 201);
  const pac = (await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'DNI', nroDoc: String(randomInt(1e7, 1e8 - 1)), nombres: 'Ana', apellidos: 'Mixta ' + suf, consentimientoDatos: true })).b.id;
  const rec = (await pedir(ven, 'POST', '/recetas-medicas', { pacienteId: pac, fechaReceta: sql('SELECT core.hoy_lima()::text'),
    items: [{ tipo: 'FORMULA', descripcion: 'Crema urea 10% csp 50 g', cantidad: 50, unidad: 'G' }] })).b;
  const item = sql(`SELECT id FROM core.receta_medica_item WHERE receta_id = '${rec.id}'`);
  const usuario = sql("SELECT id FROM core.usuario WHERE usuario = 'superadmin'");
  const formula = sql(`WITH f AS (INSERT INTO core.formula_maestra (codigo, nombre, forma_farmaceutica, unidad_total, creado_por)
    VALUES ('FM-T${suf}', 'Crema de urea ${suf}', 'CREMA', 'G', '${usuario}') RETURNING id) SELECT id FROM f`);
  const prep = sql(`WITH o AS (INSERT INTO core.orden_preparacion (codigo, numero, tipo, receta_item_id, paciente_id, formula_id, agencia_id, almacen_insumos_id,
      cantidad_total, unidad, estado, qf_id, verificado_en, fecha_elaboracion, fecha_vencimiento, costo_total, creado_por)
    VALUES ('PRE-T${suf}', ${900000 + randomInt(99999)}, 'DEMANDA', ${item}, '${pac}', '${formula}', (SELECT id FROM core.agencia WHERE principal),
      core.almacen_principal('INSUMOS'), 50, 'G', 'VERIFICADA', '${usuario}', now(), core.hoy_lima(), core.hoy_lima() + 90, 12, '${usuario}') RETURNING id) SELECT id FROM o`);
  const lista = await pedir(ven, 'GET', `/pos/preparaciones?pacienteId=${pac}`);
  assert.ok(lista.b.some((p) => p.id === prep), 'aparece en el POS para ese paciente');
  const sinPrecio = await pedir(ven, 'POST', '/pos/ventas', boleta([{ preparacionId: prep, cantidad: 1 }], [{ medio: 'EFECTIVO', monto: 50 }], { recetaId: rec.id }));
  assert.equal(sinPrecio.b.codigo, 'SIN_PRECIO', 'una fórmula sin producto pide precio');
  const doble = await pedir(ven, 'POST', '/pos/ventas', boleta([{ preparacionId: prep, cantidad: 1, precio: 45 }, { preparacionId: prep, cantidad: 1, precio: 45 }], [{ medio: 'EFECTIVO', monto: 90 }]));
  assert.equal(doble.s, 422, 'la misma receta dos veces');
  assert.match(JSON.stringify(doble.b), /repetida/);
  const v = await pedir(ven, 'POST', '/pos/ventas', boleta([{ preparacionId: prep, cantidad: 1, precio: 45 }, { productoId: crema, cantidad: 1 }],
    [{ medio: 'EFECTIVO', monto: 65 }], { recetaId: rec.id }));
  assert.equal(v.s, 201, JSON.stringify(v.b));
  assert.equal(v.b.total, 65);
  assert.equal(sql(`SELECT estado FROM core.orden_preparacion WHERE id = '${prep}'`), 'ENTREGADA');
  assert.equal(sql(`SELECT estado FROM core.receta_medica WHERE id = '${rec.id}'`), 'ATENDIDA');
  assert.equal(sql(`SELECT paciente_id FROM core.venta WHERE id = '${v.b.id}'`), pac, 'el paciente que recibe queda en la venta');
  const otra = await pedir(ven, 'POST', '/pos/ventas', boleta([{ preparacionId: prep, cantidad: 1, precio: 45 }], [{ medio: 'EFECTIVO', monto: 45 }]));
  assert.equal(otra.s, 409, 'no se entrega dos veces');
});

test('catálogo por páginas: total, sin repetidos y el código exacto primero', async () => {
  const p1 = (await pedir(ven, 'GET', '/pos/catalogo?q=&pagina=1&tam=2')).b;
  const p2 = (await pedir(ven, 'GET', '/pos/catalogo?q=&pagina=2&tam=2')).b;
  assert.equal(p1.filas.length, 2);
  assert.ok(p1.total >= 3);
  assert.equal(new Set([...p1.filas, ...p2.filas].map((x) => x.id)).size, 2 + p2.filas.length, 'una página no repite la anterior');
  const codigo = sql(`SELECT codigo FROM core.producto WHERE id = '${crema}'`);
  await producto(adm, `AAA ${codigo}`, 5, [{ lote: 'A-1', cantidad: 1, dias: 300 }]);
  assert.equal((await pedir(ven, 'GET', `/pos/catalogo?q=${codigo}&pagina=1&tam=1`)).b.filas[0].id, crema, 'el lector de barras siempre encuentra su código');
});

test('IGV administrable: la venta usa la tasa vigente y el comprobante conserva la suya', async () => {
  await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: caja1 }); // 409 si ya está abierto
  const previa = sql("SELECT valor FROM core.parametro WHERE clave = 'igv'");
  try {
    assert.equal((await pedir(adm, 'PATCH', '/parametros/igv', { valor: '0,10' })).s, 200);
    assert.equal(sql("SELECT valor FROM core.parametro WHERE clave = 'igv'"), '0.10', 'la coma decimal se guarda con punto');
    const v = await pedir(ven, 'POST', '/pos/ventas', boleta([{ productoId: crema, cantidad: 1 }], [{ medio: 'EFECTIVO', monto: 20 }]));
    assert.equal(v.s, 201, JSON.stringify(v.b));
    await pedir(adm, 'PATCH', '/parametros/igv', { valor: '0.18' });
    const c = (await pedir(ven, 'GET', `/facturacion/comprobantes/${v.b.comprobanteId}`)).b.totales;
    assert.deepEqual([c.total, c.gravada, c.igv, c.igvTasa], [20, 18.18, 1.82, 0.1]);
    // Interruptor apagado: mismo precio, sin IGV; al encenderlo vuelve la tasa.
    assert.equal((await pedir(ven, "PATCH", "/parametros/igv_activo", { valor: "false" })).s, 403, "el vendedor no lo cambia");
    assert.equal((await pedir(adm, "PATCH", "/parametros/igv_activo", { valor: "false" })).s, 200);
    const vender = async () => {
      const x = await pedir(ven, "POST", "/pos/ventas", boleta([{ productoId: crema, cantidad: 1 }], [{ medio: "EFECTIVO", monto: 20 }]));
      assert.equal(x.s, 201, JSON.stringify(x.b));
      const t = (await pedir(ven, "GET", `/facturacion/comprobantes/${x.b.comprobanteId}`)).b.totales;
      return [t.total, t.gravada, t.igv];
    };
    assert.deepEqual(await vender(), [20, 0, 0]);
    assert.equal((await pedir(adm, "GET", "/datos")).b.negocio.igv, 0);
    assert.equal((await pedir(adm, "PATCH", "/parametros/igv_activo", { valor: "true" })).s, 200);
    assert.deepEqual(await vender(), [20, 16.95, 3.05]);
  } finally { sql(`UPDATE core.parametro SET valor = CASE clave WHEN 'igv' THEN '${previa}' ELSE 'true' END WHERE clave IN ('igv','igv_activo')`); }
});
