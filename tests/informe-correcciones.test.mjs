// node tests/correr.mjs tests/informe-correcciones.test.mjs
// Informe de correcciones del 26/12/2026: cierre de turno → Caja grande, liquidación, Excel del contador, pendientes de SUNAT y RUC de proveedores.
// El proveedor de facturación es un servidor local: aquí no sale nada a internet.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomInt } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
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
const saldo = (c) => Number(sql(`SELECT core.saldo_cuenta('${c}')`));
const suf = String(randomInt(1e6));
let sa, adm, ven, alm, prod, caja, cfgAntes, srv, responde;
const RUC = '20481880522';
const config = (x = {}) => pedir(sa, 'PUT', '/sistema/config/facturacion', { proveedor: 'SIMULADO', url: '', ambiente: 'PRUEBAS', envioBoletas: 'INMEDIATO', ...x });
const abrir = (montoInicial = 0) => pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial, cajaId: caja });
const vender = (n, pagos, extra = {}) => pedir(ven, 'POST', '/pos/ventas', { comprobante: 'BOLETA', lineas: [{ productoId: prod, cantidad: n }], pagos, ...extra });
const cerrar = async (cambio = {}, observacion = '') => {
  const t = (await pedir(ven, 'GET', '/caja/turno')).b;
  return { t, r: await pedir(ven, 'POST', '/caja/turno/cerrar', { contado: { ...Object.fromEntries(Object.entries(t.esperado).map(([k, v]) => [k, Math.max(0, v)])), ...cambio }, observacion }) };
};
const efectivo = (monto) => [{ medio: 'EFECTIVO', monto }];
/** Hoja 1 del .xlsx como filas de { ref: { tipo, estilo, valor } }. */
function hoja(b) {
  for (let i = 0; i < b.length - 4; i++) {
    if (b.readUInt32LE(i) !== 0x04034b50) continue;
    const n = b.readUInt16LE(i + 26), nombre = b.toString('utf8', i + 30, i + 30 + n);
    if (nombre !== 'xl/worksheets/sheet1.xml') continue;
    const x = inflateRawSync(b.subarray(i + 30 + n, i + 30 + n + b.readUInt32LE(i + 18))).toString('utf8');
    return [...x.matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)].map((f) => [...f[1].matchAll(/<c r="[A-Z]+\d+" s="(\d)"(?: t="(\w+)")?(?:\/>|>(?:<is><t[^>]*>([\s\S]*?)<\/t><\/is>|<v>([^<]*)<\/v>)<\/c>)/g)]
      .map((c) => ({ estilo: c[1], texto: c[2] === 'inlineStr', v: c[3] ?? (c[4] === undefined ? '' : Number(c[4])) })));
  }
}
const excel = async (t, q) => { const r = await fetch(`${B}/facturacion/contador?${q}`, { headers: { Authorization: 'Bearer ' + t } }); return { s: r.status, filas: r.ok ? hoja(Buffer.from(await r.arrayBuffer())) : null }; };

before(async () => {
  srv = createServer((q, r) => { let b = ''; q.on('data', (x) => { b += x; }).on('end', () => {
    const op = /<soap:Body><(\w+)/.exec(b)[1], x = responde(op, b);
    if (x === null) { r.destroy(); return; }
    r.writeHead(200, { 'Content-Type': 'text/xml' }).end(`<x><${op}Response><${op}Result>${x}</${op}Result></${op}Response></x>`);
  }); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  cfgAntes = sql("SELECT coalesce((SELECT valor::text FROM core.configuracion WHERE clave = 'facturacion'), '{}')");
  [sa, adm, ven] = await Promise.all(['superadmin', 'lbermudez', 'cmedina'].map(token));
  sql("UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'");
  sql('UPDATE core.turno_caja SET en_caja_grande = now() WHERE en_caja_grande IS NULL'); // lo de otras pruebas no cuenta aquí
  const cat = sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  prod = (await pedir(sa, 'POST', '/productos', { nombre: `Crema informe ${suf}`, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 10, tipo: 'TERMINADO' })).b.id;
  sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
    VALUES ('APERTURA','PRODUCTO','${prod}','prueba',100000,5,500000,100000,500000,5,core.almacen_principal('PRODUCTOS'),'L1', core.hoy_lima() + 300);`);
  sql(`UPDATE core.producto SET stock = 100000, costo_unitario = 5 WHERE id = '${prod}'`);
  caja = sql("SELECT k.id FROM core.caja k JOIN core.agencia a ON a.id = k.agencia_id WHERE a.principal AND k.estado = 'ACTIVA' ORDER BY k.creado_en LIMIT 1");
  assert.equal((await config()).s, 200);
});
after(async () => {
  sql("UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'");
  sql("UPDATE core.medio_pago SET cuenta_caja = 'BANCO' WHERE codigo = 'YAPE' AND cuenta_caja IS NULL");
  await config();
  sql(`UPDATE core.configuracion SET valor = '${cfgAntes.replace(/'/g, "''")}'::jsonb || '{"envioBoletas":"INMEDIATO"}' WHERE clave = 'facturacion'`);
  srv.close();
});

let turno1;
test('1 · el cierre entra a Caja grande por medio de pago: lo contado, sin el sencillo; el retiro a la caja fuerte también', async () => {
  const [ef, ba] = [saldo('EFECTIVO'), saldo('BANCO')];
  assert.equal((await abrir(100)).s, 201);
  await vender(10, efectivo(100));
  await vender(5, [{ medio: 'YAPE', monto: 50, referencia: 'OP1' }]);
  await vender(3, [{ medio: 'TARJETA', monto: 30, referencia: 'OP2' }]);
  assert.equal((await pedir(ven, 'POST', '/caja/turno/movimientos', { tipo: 'EGRESO', monto: 40, concepto: 'Retiro a caja fuerte', aCajaGrande: true })).s, 201);
  assert.equal((await pedir(ven, 'POST', '/caja/turno/movimientos', { tipo: 'INGRESO', monto: 5, concepto: 'No es retiro', aCajaGrande: true })).s, 422);
  assert.equal((await pedir(ven, 'POST', '/caja/turno/movimientos', { tipo: 'EGRESO', monto: 10, concepto: 'Movilidad' })).s, 201);
  // En el cajón: 100 + 100 − 40 − 10 = 150; cuenta 148 (faltan 2).
  const { t, r } = await cerrar({ EFECTIVO: 148 }, 'Faltaron dos soles');
  turno1 = t;
  assert.equal(r.s, 200, JSON.stringify(r.b));
  assert.deepEqual([r.b.diferencia, r.b.cajaGrande.total, r.b.cajaGrande.falta], [-2, 168, '']);
  assert.equal(+(saldo('EFECTIVO') - ef).toFixed(2), 88, '148 contados − 100 de sencillo + 40 ya retirados');
  assert.equal(+(saldo('BANCO') - ba).toFixed(2), 80);
  const cg = (await pedir(adm, 'GET', '/caja-grande')).b;
  const mios = cg.movimientos.filter((m) => m.turnoId === t.id);
  assert.equal(mios.length, 3, 'un ingreso por medio de pago');
  assert.ok(mios.every((m) => m.referencia === t.codigo && m.tipo === 'CIERRE_TURNO'));
  assert.ok((await pedir(adm, 'GET', '/caja-grande?cuenta=EFECTIVO')).b.movimientos.every((m) => m.cuenta === 'EFECTIVO'));
  // Repetir no duplica.
  assert.equal((await pedir(ven, 'POST', '/caja/turno/cerrar', { contado: {} })).s, 409);
  assert.equal((await pedir(adm, 'POST', '/caja-grande/ingresar-cierres', {})).b.ingresados.length, 0);
  assert.equal((await pedir(adm, 'POST', `/caja-grande/movimientos/${mios[0].codigo}/anular`, { motivo: 'por fuera no' })).s, 409);
});

test('1 · un medio sin cuenta no traba el cierre: avisa qué falta y entra después, una sola vez', async () => {
  await abrir();
  await vender(2, [{ medio: 'YAPE', monto: 20, referencia: 'OP3' }]);
  sql("UPDATE core.medio_pago SET cuenta_caja = NULL WHERE codigo = 'YAPE'");
  const { t, r } = await cerrar();
  assert.equal(r.s, 200);
  assert.match(r.b.cajaGrande.falta, /Yape/);
  assert.equal((await pedir(adm, 'GET', '/caja-grande')).b.cierresPorIngresar, 1);
  assert.match((await pedir(adm, 'POST', '/caja-grande/ingresar-cierres', {})).b.faltan[0], /Yape/);
  sql("UPDATE core.medio_pago SET cuenta_caja = 'BANCO' WHERE codigo = 'YAPE'");
  assert.equal((await pedir(ven, 'POST', '/caja-grande/ingresar-cierres', {})).s, 403);
  const antes = saldo('BANCO');
  const [x, y] = await Promise.all([1, 2].map(() => pedir(adm, 'POST', '/caja-grande/ingresar-cierres', {})));
  assert.equal(x.b.ingresados.length + y.b.ingresados.length, 1, 'dos clics a la vez no duplican');
  assert.equal(+(saldo('BANCO') - antes).toFixed(2), 20);
  assert.equal(sql(`SELECT count(*) FROM core.movimiento_caja WHERE origen_id = '${t.id}'`), '1');
});

test('1 · saldo inicial con cierres ya ingresados: se escribe lo que hay hoy y no se suma dos veces', async () => {
  const cta = `QT_${suf}`;
  sql(`INSERT INTO core.cuenta_caja (codigo, nombre, tipo, orden) VALUES ('${cta}', 'Yape QA ${suf}', 'BILLETERA', 95)`);
  sql(`UPDATE core.medio_pago SET cuenta_caja = '${cta}' WHERE codigo = 'YAPE'`);
  try {
    await abrir(); await vender(3, [{ medio: 'YAPE', monto: 30, referencia: 'OP4' }]); await cerrar();
    assert.equal(saldo(cta), 30);
    assert.equal((await pedir(adm, 'GET', '/caja-grande')).b.cuentas.find((k) => k.codigo === cta).sinInicial, true);
    assert.equal((await pedir(adm, 'POST', '/caja-grande/movimientos', { tipo: 'SALDO_INICIAL', cuenta: cta, monto: 500 })).s, 201);
    assert.equal(saldo(cta), 500, 'hoy hay 500, no 530');
    // Un cierre anterior al saldo inicial que entra tarde: ya estaba contado.
    await abrir(); await vender(1, [{ medio: 'YAPE', monto: 10, referencia: 'OP5' }]); const { t } = await cerrar();
    assert.equal(saldo(cta), 510);
    sql(`UPDATE core.movimiento_caja SET estado = 'ANULADO' WHERE origen_id = '${t.id}'`);
    sql(`UPDATE core.turno_caja SET en_caja_grande = NULL, cerrado_en = now() - interval '1 day' WHERE id = '${t.id}'`);
    assert.equal((await pedir(adm, 'POST', '/caja-grande/ingresar-cierres', {})).b.omitido, 10);
    assert.equal(saldo(cta), 500);
  } finally { sql("UPDATE core.medio_pago SET cuenta_caja = 'BANCO' WHERE codigo = 'YAPE'"); sql(`UPDATE core.cuenta_caja SET activo = false WHERE codigo = '${cta}'`); }
});

test('1 · reabrir un cierre: ingresos anulados con motivo, totales como antes, y al volver a cerrar entra una vez', async () => {
  await abrir(); await vender(7, efectivo(70));
  const antes = saldo('EFECTIVO');
  const { t } = await cerrar();
  assert.equal(+(saldo('EFECTIVO') - antes).toFixed(2), 70);
  assert.equal((await pedir(ven, 'POST', `/caja/turnos/${t.id}/reabrir`, { motivo: 'sin permiso' })).s, 403);
  assert.equal((await pedir(adm, 'POST', `/caja/turnos/${t.id}/reabrir`, { motivo: 'no' })).s, 422);
  const r = await pedir(adm, 'POST', `/caja/turnos/${t.id}/reabrir`, { motivo: 'Contó mal los billetes' });
  assert.equal(r.s, 200, JSON.stringify(r.b));
  assert.equal(saldo('EFECTIVO'), antes);
  assert.match(sql(`SELECT motivo_anulacion FROM core.movimiento_caja WHERE origen_id = '${t.id}'`), /Contó mal/);
  assert.equal((await pedir(adm, 'POST', `/caja/turnos/${t.id}/reabrir`, { motivo: 'otra vez' })).s, 409);
  assert.equal((await pedir(ven, 'GET', '/caja/turno')).b.id, t.id, 'vuelve a su cajero');
  await cerrar({ EFECTIVO: 60 }, 'Faltan diez soles');
  assert.equal(+(saldo('EFECTIVO') - antes).toFixed(2), 60);
  assert.equal(sql(`SELECT count(*) FROM core.movimiento_caja WHERE origen_id = '${t.id}' AND estado = 'VIGENTE'`), '1');
});

test('2 · detalle de la liquidación: todos los bloques cuadran; el cajero ve solo lo suyo; la reimpresión sale como COPIA', async () => {
  const d = (await pedir(ven, 'GET', `/caja/turnos/${turno1.id}`)).b;
  const suma = (l, k = 'monto') => +l.reduce((s, x) => s + x[k], 0).toFixed(2);
  assert.equal(suma(d.ventasPorMedio), 180);
  assert.equal(suma(d.porTipo, 'total'), 180, 'por comprobante y por medio suman lo mismo');
  const mov = d.movimientos.reduce((s, m) => s + (m.tipo === 'INGRESO' ? 1 : -1) * m.monto, 0);
  assert.equal(d.montoInicial + suma(d.ventasPorMedio) + mov - suma(d.devoluciones), suma(d.cuadre, 'esperado'), 'inicial + ventas + ingresos − egresos − devoluciones');
  assert.deepEqual([d.diferencia, suma(d.cuadre, 'diferencia')], [-2, -2]);
  assert.deepEqual([d.enCajaGrande, suma(d.cajaGrande), d.observacion, d.comprobantes.length], [true, 168, 'Faltaron dos soles', 3]);
  assert.ok(d.cajero && d.caja && d.agencia && d.abiertoEn && d.cerradoEn);

  const [a, b] = [await pedir(ven, 'POST', `/caja/turnos/${turno1.id}/imprimir`, {}), await pedir(ven, 'POST', `/caja/turnos/${turno1.id}/imprimir`, {})];
  assert.deepEqual([a.b.copia, b.b.copia, b.b.numero], [false, true, 2]);
  assert.equal(sql(`SELECT string_agg(accion, ',' ORDER BY id) FROM audit.evento WHERE entidad_id = '${turno1.id}' AND accion LIKE 'LIQUIDACION%'`), 'LIQUIDACION_IMPRESA,LIQUIDACION_REIMPRESA');

  // Turno de otra persona.
  const ajeno = sql(`INSERT INTO core.turno_caja (codigo, agencia_id, usuario_id, monto_inicial, caja_id, estado, cerrado_en, en_caja_grande) SELECT 'TQA-${suf}', agencia_id, (SELECT id FROM core.usuario WHERE usuario = 'lbermudez'), 0, caja_id, 'CERRADO', now(), now() FROM core.turno_caja WHERE id = '${turno1.id}' RETURNING id`).split('\n')[0];
  assert.equal((await pedir(ven, 'GET', `/caja/turnos/${ajeno}`)).s, 404);
  assert.equal((await pedir(ven, 'POST', `/caja/turnos/${ajeno}/imprimir`, {})).s, 404);
  assert.ok(!(await pedir(ven, 'GET', '/caja/turnos')).b.some((x) => x.id === ajeno));
  assert.ok((await pedir(adm, 'GET', '/caja/turnos')).b.some((x) => x.id === ajeno));
  assert.equal((await pedir(adm, 'GET', `/caja/turnos/${turno1.id}`)).s, 200);
});

test('2 · una devolución mayor que lo cobrado con ese medio no es un sobrante, y sale de la cuenta', async () => {
  await abrir(); const v = await vender(4, [{ medio: 'YAPE', monto: 40, referencia: 'OP6' }]); await cerrar();
  await abrir();
  sql(`UPDATE core.turno_caja SET usuario_id = (SELECT id FROM core.usuario WHERE usuario = 'lbermudez') WHERE estado = 'ABIERTO'`);
  const an = await pedir(adm, 'POST', `/pos/ventas/${v.b.id}/anular`, { motivo: 'Devolvió el producto' });
  assert.equal(an.s, 200, JSON.stringify(an.b));
  sql(`UPDATE core.turno_caja SET usuario_id = (SELECT id FROM core.usuario WHERE usuario = 'cmedina') WHERE estado = 'ABIERTO'`);
  const antes = saldo('BANCO');
  const { t, r } = await cerrar();
  assert.deepEqual([r.s, r.b.diferencia, r.b.cajaGrande.total], [200, 0, -40], JSON.stringify(r.b));
  assert.equal(+(saldo('BANCO') - antes).toFixed(2), -40);
  const d = (await pedir(ven, 'GET', `/caja/turnos/${t.id}`)).b;
  assert.deepEqual([d.devoluciones.length, d.devoluciones[0].monto, d.devoluciones[0].medios], [1, 40, 'Yape']);
});

test('3 · Excel del contador: 9 columnas, textos con sus ceros, fecha real, base + IGV = total, orden y filtros', async () => {
  await abrir();
  const cliente = { tipoDoc: 'RUC', numero: RUC, nombre: `RAZON SOCIAL LARGA DE MAS DE CINCUENTA CARACTERES PARA EL CONTADOR ${suf} SAC`, direccion: 'AV 1' };
  const f = await vender(9, efectivo(90), { comprobante: 'FACTURA', cliente });
  assert.equal(f.s, 201, JSON.stringify(f.b));
  assert.equal((await vender(1, efectivo(10), { comprobante: 'FACTURA', cliente: { ...cliente, nombre: 'Clientes Varios' } })).s, 422);
  await vender(1, efectivo(10), { comprobante: 'NOTA_PEDIDO' });
  const nula = await vender(2, efectivo(20), { comprobante: 'FACTURA', cliente });
  await pedir(adm, 'POST', `/pos/ventas/${nula.b.id}/anular`, { motivo: 'No va en el registro' });

  const hoy = sql('SELECT core.hoy_lima()'), q = `desde=${hoy}&hasta=${hoy}`;
  const x = await excel(adm, q);
  assert.deepEqual(x.filas[0].map((c) => c.v), ['FECHA', 'TIPO', 'SERIE', 'NRO DOC', 'R.U.C', 'RAZ SOCIAL', 'BASE IMP.', 'IGV', 'TOTAL']);
  const datos = x.filas.slice(1);
  assert.ok(datos.length > 5);
  for (const c of datos) {
    assert.equal(c.length, 9);
    assert.ok(c[0].estilo === '3' && typeof c[0].v === 'number', 'fecha de Excel');
    assert.ok(['01', '03', '07'].includes(c[1].v) && c[1].texto);
    assert.ok(c[3].texto && /^\d{6,}$/.test(c[3].v));
    assert.equal(+(c[6].v + c[7].v).toFixed(2), c[8].v);
  }
  const claves = datos.map((c) => [c[0].v, c[2].v, c[3].v].join('|'));
  assert.deepEqual(claves, [...claves].sort());
  const mias = datos.filter((c) => String(c[5].v).includes(suf));
  assert.deepEqual(mias.map((c) => [c[1].v, c[4].v, c[4].texto, c[6].v, c[7].v, c[8].v]), [['01', RUC, true, 76.27, 13.73, 90], ['01', RUC, true, 0, 0, 0]]);
  assert.ok(mias[0][5].v.length > 50, 'completa');

  assert.equal((await config({ contadorNombre: 'CORTO', contadorAnuladas: 'OMITIR', contadorTipos: 'FACTURAS', contadorTotales: 'SI' })).s, 200);
  const y = (await excel(adm, `${q}&q=${suf}`)).filas.slice(1);
  assert.equal(y.length, 2, 'una factura y la fila de totales');
  assert.equal(y[0][5].v.length, 50);
  assert.deepEqual([y[1][5].v, y[1][8].v], ['TOTAL', 90]);
  assert.equal((await excel(adm, 'desde=2001-01-01&hasta=2001-01-02')).s, 404);
});

test('4 · pendientes: se ven aunque sean antiguos, se cuentan, y un reenvío repetido no duplica', async () => {
  await abrir(); // si la prueba anterior dejó el turno abierto, sigue el mismo
  // El servidor recuerda la configuración 30 s; se entra por la API y se apunta al servidor local por SQL.
  await config();
  sql(`UPDATE core.configuracion SET valor = valor || '${JSON.stringify({ proveedor: 'EFACTURA', url: `http://127.0.0.1:${srv.address().port}/`, rucPruebas: '20111111111', razonSocial: 'EMPRESA', direccion: 'AV 1', ubigeo: '150101', departamento: 'LIMA', provincia: 'LIMA', distrito: 'LIMA' })}'::jsonb WHERE clave = 'facturacion'`);
  responde = () => null; // el servicio se corta sin responder
  await new Promise((ok) => setTimeout(ok, 31_000));
  const cuenta = async () => (await pedir(adm, 'GET', '/facturacion/pendientes')).b;
  const antes = await cuenta();
  const vs = [await vender(1, efectivo(10)), await vender(1, efectivo(10)), await vender(1, efectivo(10))];
  const est = (v) => sql(`SELECT estado_sunat || '|' || sunat_codigo FROM core.comprobante WHERE id = '${v.b.comprobanteId}'`);
  for (let i = 0; i < 12 && !vs.every((v) => est(v) === 'PENDIENTE|RED'); i++) await new Promise((ok) => setTimeout(ok, 250));
  assert.deepEqual(vs.map(est), ['PENDIENTE|RED', 'PENDIENTE|RED', 'PENDIENTE|RED']);
  assert.equal((await cuenta()).pendientes - antes.pendientes, 3);
  sql(`UPDATE core.comprobante SET fecha_emision = fecha_emision - 9 WHERE id = '${vs[0].b.comprobanteId}'`);
  const hoy = sql('SELECT core.hoy_lima()');
  const lista = (await pedir(adm, 'GET', `/facturacion/comprobantes?desde=${hoy}&hasta=${hoy}&estadoSunat=PENDIENTE`)).b;
  assert.ok(vs.every((v) => lista.some((x) => x.id === v.b.comprobanteId)), 'también el de hace 9 días');

  const reenviar = (v) => pedir(adm, 'POST', `/facturacion/comprobantes/${v.b.comprobanteId}/reenviar`, {});
  responde = () => '[Cod: IMA01] | aceptado';
  assert.equal((await reenviar(vs[0])).b.estado, 'ACEPTADO');
  responde = () => '[Cod: IMA02] | ERROR SUNAT 1033 El comprobante fue registrado previamente con otros datos';
  assert.equal((await reenviar(vs[1])).b.estado, 'ACEPTADO', 'el envío anterior sí había llegado');
  // Sin un envío nuestro antes, ese número lo usó otro sistema: hay que mirarlo.
  sql(`UPDATE core.comprobante SET intentos = 0 WHERE id = '${vs[2].b.comprobanteId}'`);
  assert.equal((await reenviar(vs[2])).b.estado, 'RECHAZADO');
  assert.equal((await reenviar(vs[0])).s, 409, 'lo aceptado no se vuelve a enviar');
  assert.equal((await cuenta()).pendientes, antes.pendientes);
  assert.equal((await cuenta()).rechazados - antes.rechazados, 1);
  assert.equal((await pedir(ven, 'POST', `/facturacion/comprobantes/${vs[2].b.comprobanteId}/reenviar`, {})).s, 403);
  assert.ok(!(await excel(adm, `desde=${hoy}&hasta=${hoy}`)).filas.some((c) => c[3].v === String(sql(`SELECT numero FROM core.comprobante WHERE id = '${vs[2].b.comprobanteId}'`)).padStart(6, '0') && c[1].v === '03'), 'lo rechazado no va al contador');
});

test('4 · aviso de comprobante repetido: mismo cliente, mismo total, hoy', async () => {
  const cli = { tipoDoc: 'DNI', numero: `4${String(randomInt(1e7)).padStart(7, '0')}`, nombre: 'Ana Ruiz' };
  assert.equal((await pedir(ven, 'GET', `/pos/ventas/parecida?doc=${cli.numero}&total=60`)).b, null);
  assert.equal((await vender(6, efectivo(60), { cliente: cli })).s, 201);
  assert.match((await pedir(ven, 'GET', `/pos/ventas/parecida?doc=${cli.numero}&total=60`)).b.comprobante, /^B/);
  assert.equal((await pedir(ven, 'GET', `/pos/ventas/parecida?doc=${cli.numero}&total=61`)).b, null);
});

test('5 · proveedores: quien los registra consulta el RUC; dígito mal, inexistente y repetido tienen su mensaje', async () => {
  alm = sql("SELECT string_agg(rol_id, ',') FROM core.rol_permiso WHERE permiso_id = 'proveedores.gestionar' AND rol_id NOT IN (SELECT rol_id FROM core.rol_permiso WHERE permiso_id = 'consultas.documento')");
  assert.equal(alm, '', 'todo rol que gestiona proveedores puede consultar');
  const ok = await pedir(adm, 'GET', '/consultas/ruc/20133531239');
  assert.equal(ok.s, 200);
  assert.ok(ok.b.nombre && ok.b.estado && ok.b.condicion);
  assert.equal((await pedir(adm, 'GET', '/consultas/ruc/20133531238')).s, 422);
  assert.equal((await pedir(adm, 'POST', '/proveedores', { razonSocial: `Prov ${suf}`, ruc: '20133531238' })).s, 422);
});
