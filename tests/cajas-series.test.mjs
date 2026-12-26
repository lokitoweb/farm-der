// node tests/correr.mjs tests/cajas-series.test.mjs
// Cajas por agencia: una persona por caja, serie de la agencia o propia, próximo número configurable y nunca un número repetido.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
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
const cerrarTurnos = () => sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`);
let ven, adm, sup, ag, prod, caja1, caja2;
const vender = (t, comprobante = 'BOLETA', extra = {}) => pedir(t, 'POST', '/pos/ventas', { comprobante, lineas: [{ productoId: prod, cantidad: 1 }], pagos: [{ medio: 'EFECTIVO', monto: 20 }], ...extra });
const verCajas = async () => (await pedir(adm, 'GET', `/agencias/${ag}/cajas`)).b;
const serieDe = async (cajaId, tipo) => (await verCajas()).series.find((s) => s.cajaId === cajaId && s.tipo === tipo);

before(async () => {
  [ven, adm, sup] = await Promise.all(['cmedina', 'lbermudez', 'superadmin'].map(token));
  cerrarTurnos();
  sql(`UPDATE core.configuracion SET valor = valor || '{"proveedor":"SIMULADO"}' WHERE clave IN ('facturacion','consultas')`);
  ag = sql('SELECT id FROM core.agencia WHERE principal');
  caja1 = sql(`SELECT id FROM core.caja WHERE agencia_id = '${ag}' ORDER BY creado_en, nombre LIMIT 1`);
  prod = (await pedir(adm, 'POST', '/productos', { nombre: `Prueba cajas ${suf}`, categoriaId: sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1'), unidad: 'UNIDAD', precioConIgv: 20, tipo: 'TERMINADO' })).b.id;
  sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
    VALUES ('APERTURA','PRODUCTO','${prod}','prueba',50,5,250,50,250,5,core.almacen_principal('PRODUCTOS'),'CJ-1',core.hoy_lima() + 300);
    UPDATE core.producto SET stock = 50, costo_unitario = 5 WHERE id = '${prod}';`);
});
// La agencia queda como estaba: solo sus cajas de siempre activas (las de prueba, inactivas y liberadas).
after(() => { cerrarTurnos(); if (caja2) sql(`UPDATE core.caja SET estado = 'INACTIVA', series_propias = false WHERE id = '${caja2}'`); });

test('solo quien administra agencias ve y cambia cajas y series', async () => {
  assert.equal((await pedir(ven, 'GET', `/agencias/${ag}/cajas`)).s, 403);
  assert.equal((await pedir(ven, 'POST', `/agencias/${ag}/cajas`, { nombre: 'X1' })).s, 403);
  assert.equal((await pedir(ven, 'PATCH', `/cajas/${caja1}`, { nombre: 'X1' })).s, 403);
  assert.equal((await pedir(ven, 'PUT', `/agencias/${ag}/series`, { cajaId: null, series: [{ tipo: 'BOLETA', serie: 'B001', proximo: 1 }] })).s, 403);
});

test('con varias cajas se elige una; una caja la abre una sola persona', async () => {
  caja2 = (await pedir(adm, 'POST', `/agencias/${ag}/cajas`, { nombre: `Caja T${suf}`, seriesPropias: false })).b.id;
  assert.equal((await pedir(adm, 'POST', `/agencias/${ag}/cajas`, { nombre: `caja t${suf}` })).s, 409, 'nombre repetido');
  assert.equal((await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0 })).b.codigo, 'ELIGE_CAJA');
  const t = await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: caja1 });
  assert.equal(t.s, 201, JSON.stringify(t.b));
  assert.equal((await pedir(adm, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: caja1 })).b.codigo, 'CAJA_OCUPADA');
  assert.ok((await pedir(adm, 'GET', '/caja/cajas')).b.find((k) => k.id === caja1).ocupadaPor);
  const otraAg = sql(`SELECT k.id FROM core.caja k WHERE k.agencia_id <> '${ag}' LIMIT 1`);
  if (otraAg) assert.equal((await pedir(adm, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: otraAg })).b.codigo, 'CAJA_INVALIDA', 'no se abre la caja de otra agencia');
  assert.equal((await pedir(adm, 'POST', '/caja/turno/abrir', { montoInicial: 0, cajaId: caja2 })).s, 201);
  assert.equal((await pedir(adm, 'PATCH', `/cajas/${caja2}`, { estado: 'INACTIVA' })).b.codigo, 'CAJA_ABIERTA');
});

test('dos cajas con la serie de la agencia: números seguidos, también vendiendo a la vez; el punto de venta anuncia el que sigue', async () => {
  const anuncio = (await pedir(ven, 'GET', '/caja/turno')).b.proximos.BOLETA;
  const v = await vender(ven);
  assert.equal(v.s, 201, JSON.stringify(v.b));
  assert.equal(`${v.b.serie}-${v.b.numero}`, anuncio);
  const r = await Promise.all([vender(ven), vender(adm), vender(ven), vender(adm)]);
  assert.ok(r.every((x) => x.s === 201 && x.b.serie === v.b.serie), JSON.stringify(r.map((x) => x.b)));
  assert.deepEqual(r.map((x) => x.b.numero).sort((a, b) => a - b), [1, 2, 3, 4].map((n) => v.b.numero + n));
});

test('serie propia: la caja emite con la suya, la otra sigue con la de la agencia, y la nota de crédito sale con la de la venta', async () => {
  assert.equal((await pedir(adm, 'PATCH', `/cajas/${caja2}`, { seriesPropias: true })).s, 200);
  const propia = await serieDe(caja2, 'BOLETA'), deAgencia = await serieDe(null, 'BOLETA');
  assert.match(propia.serie, /^B\d{3}$/);
  assert.notEqual(propia.serie, deAgencia.serie);
  assert.equal(propia.emitido, 0, 'nace con una serie que nunca se usó');
  const [a, b] = [await vender(adm), await vender(ven)];
  assert.equal(`${a.b.serie}-${a.b.numero}`, `${propia.serie}-1`);
  assert.equal(b.b.serie, deAgencia.serie);
  // Caja cerrada → se anula con nota de crédito, desde otra caja, con la serie de la caja que vendió.
  sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO' AND caja_id = '${caja2}'`);
  assert.equal((await pedir(adm, 'POST', '/caja/turno/abrir', { montoInicial: 100, cajaId: caja2 })).s, 201);
  const nc = await pedir(adm, 'POST', `/pos/ventas/${a.b.id}/anular`, { motivo: 'Prueba de serie propia' });
  assert.equal(nc.s, 200, JSON.stringify(nc.b));
  assert.equal(sql(`SELECT serie || '-' || numero FROM core.comprobante WHERE id = '${nc.b.notaCreditoId}'`), `${(await serieDe(caja2, 'NC_BOLETA')).serie}-1`);
  const nota = await vender(adm, 'NOTA_PEDIDO');
  const canje = await pedir(adm, 'POST', `/facturacion/comprobantes/${nota.b.comprobanteId}/convertir`, { tipo: 'BOLETA', cliente: { tipoDoc: '-' } });
  assert.equal(`${canje.b.serie}-${canje.b.numero}`, `${propia.serie}-2`);
});

test('numeración: continúa la de otro sistema y nunca repite un número ni una serie', async () => {
  const poner = (tipo, serie, proximo, cajaId = caja2) => pedir(adm, 'PUT', `/agencias/${ag}/series`, { cajaId, series: [{ tipo, serie, proximo }] });
  const actual = await serieDe(caja2, 'BOLETA');
  assert.equal((await poner('BOLETA', actual.serie, 1)).b.codigo, 'NUMERO_EMITIDO');
  assert.equal((await poner('BOLETA', 'F999', 1)).b.codigo, 'SERIE_INVALIDA');
  assert.equal((await poner('FACTURA', 'B999', 1)).b.codigo, 'SERIE_INVALIDA');
  assert.equal((await poner('NOTA_PEDIDO', 'B999', 1)).b.codigo, 'SERIE_INVALIDA');
  assert.equal((await poner('BOLETA', 'B1', 1)).s, 422);
  assert.equal((await poner('BOLETA', actual.serie, 0)).s, 422);
  assert.equal((await poner('BOLETA', (await serieDe(null, 'BOLETA')).serie, 999999)).b.codigo, 'SERIE_EN_USO');
  assert.equal((await poner('BOLETA', actual.serie, 1501)).s, 200);
  const v = await vender(adm);
  assert.equal(`${v.b.serie}-${v.b.numero}`, `${actual.serie}-1501`);
  assert.equal((await poner('BOLETA', actual.serie, 1501)).b.codigo, 'NUMERO_EMITIDO');
  // Si un dato falla no se guarda ninguno.
  const f = await serieDe(caja2, 'FACTURA');
  const mixto = await pedir(adm, 'PUT', `/agencias/${ag}/series`, { cajaId: caja2, series: [{ tipo: 'FACTURA', serie: f.serie, proximo: 77 }, { tipo: 'BOLETA', serie: actual.serie, proximo: 3 }] });
  assert.equal(mixto.s, 409);
  assert.equal((await serieDe(caja2, 'FACTURA')).proximo, f.proximo);
  assert.ok(Number(sql(`SELECT count(*) FROM audit.evento WHERE accion = 'SERIES_EDITADAS' AND entidad_id::text = '${ag}'`)) > 0);
});

test('automático: sigue al último emitido; con una serie nueva empieza en 1', async () => {
  const auto = (serie, proximo = null) => pedir(adm, 'PUT', `/agencias/${ag}/series`, { cajaId: caja2, series: [{ tipo: 'BOLETA', serie, proximo }] });
  const s = await serieDe(caja2, 'BOLETA');
  assert.equal((await auto(s.serie, 9000)).s, 200);
  assert.equal((await auto(s.serie)).s, 200);
  assert.equal((await serieDe(caja2, 'BOLETA')).proximo, s.emitido + 1, 'un salto sin usar se deshace');
  const nueva = 'B' + suf.padStart(6, '7').slice(-3).replace(/^\d/, 'Z');
  assert.equal((await auto(nueva)).s, 200);
  const v = await vender(adm);
  assert.equal(`${v.b.serie}-${v.b.numero}`, `${nueva}-1`);
  assert.equal((await auto(s.serie)).s, 200, 'vuelve a su serie anterior');
  assert.equal((await serieDe(caja2, 'BOLETA')).proximo, s.emitido + 1, 'y continúa donde quedó');
});

test('máximo de cajas por agencia, configurable; la caja nueva nace con su propia serie desde el 1', async () => {
  const creadas = [];
  try {
    assert.equal((await verCajas()).maximo, 3);
    const libres = 3 - (await verCajas()).cajas.filter((k) => k.estado === 'ACTIVA').length;
    // Altas a la vez: solo entran las que caben.
    const r = await Promise.all(Array.from({ length: libres + 2 }, (_, i) => pedir(adm, 'POST', `/agencias/${ag}/cajas`, { nombre: `Max${i} ${suf}` })));
    creadas.push(...r.filter((x) => x.s === 201).map((x) => x.b.id));
    assert.equal(creadas.length, libres);
    assert.ok(r.filter((x) => x.s !== 201).every((x) => x.b.codigo === 'MAXIMO_CAJAS'), JSON.stringify(r.map((x) => x.b)));
    const boletas = (await verCajas()).series.filter((x) => creadas.includes(x.cajaId) && x.tipo === 'BOLETA');
    assert.equal(new Set(boletas.map((x) => x.serie)).size, libres, 'una serie distinta por caja');
    assert.ok(boletas.every((x) => x.proximo === 1 && x.emitido === 0));
    // Reactivar también cuenta.
    assert.equal((await pedir(adm, 'PATCH', `/cajas/${creadas[0]}`, { estado: 'INACTIVA' })).s, 200);
    const otra = await pedir(adm, 'POST', `/agencias/${ag}/cajas`, { nombre: `Max9 ${suf}` });
    creadas.push(otra.b.id);
    assert.equal((await pedir(adm, 'PATCH', `/cajas/${creadas[0]}`, { estado: 'ACTIVA' })).b.codigo, 'MAXIMO_CAJAS');
    assert.equal((await pedir(adm, 'PATCH', '/parametros/cajas_por_agencia', { valor: '4' })).s, 403, 'solo el Superadministrador');
    for (const malo of ['0', '2.5', '51']) assert.equal((await pedir(sup, 'PATCH', '/parametros/cajas_por_agencia', { valor: malo })).s, 422);
    assert.equal((await pedir(sup, 'PATCH', '/parametros/cajas_por_agencia', { valor: '4' })).s, 200);
    assert.equal((await pedir(adm, 'PATCH', `/cajas/${creadas[0]}`, { estado: 'ACTIVA' })).s, 200);
  } finally {
    sql("UPDATE core.parametro SET valor = '3' WHERE clave = 'cajas_por_agencia'");
    if (creadas.length) sql(`UPDATE core.caja SET estado = 'INACTIVA' WHERE id IN (${creadas.filter(Boolean).map((x) => `'${x}'`).join(',')})`);
  }
});

test('vuelve a la serie de la agencia y la agencia nunca se queda sin cajas', async () => {
  assert.equal((await pedir(adm, 'PATCH', `/cajas/${caja2}`, { seriesPropias: false })).s, 200);
  assert.equal((await vender(adm)).b.serie, (await serieDe(null, 'BOLETA')).serie);
  cerrarTurnos();
  const activas = (await verCajas()).cajas.filter((k) => k.estado === 'ACTIVA');
  const res = [];
  for (const k of activas) res.push(await pedir(adm, 'PATCH', `/cajas/${k.id}`, { estado: 'INACTIVA' }));
  assert.equal(res.at(-1).b.codigo, 'ULTIMA_CAJA');
  for (const k of activas) assert.equal((await pedir(adm, 'PATCH', `/cajas/${k.id}`, { estado: 'ACTIVA' })).s, 200);
});
