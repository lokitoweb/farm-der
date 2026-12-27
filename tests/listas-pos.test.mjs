// node tests/correr.mjs tests/listas-pos.test.mjs
// Revisión de pantallas heredadas (26/12/2026): Clientes dejaba elegir una lista de precios que el POS y las cotizaciones no cobraban,
// y los Costos fijos alimentan el punto de equilibrio del Dashboard sin tener dónde cargarse.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sql } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const entrar = async (u) => {
  for (let i = 0; i < 10; i++) {
    const r = await fetch(B + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: u, clave: 'dermofarm' }) });
    if (r.status !== 429) return (await r.json()).accessToken;
    await new Promise((ok) => setTimeout(ok, 7000));
  }
  throw new Error('login bloqueado por el límite');
};
const api = (t, m, ruta, body) => fetch(B + ruta, {
  method: m, headers: { Authorization: 'Bearer ' + t, ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}).then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));

const suf = randomUUID().slice(0, 4).toUpperCase(), LISTA = `QL_${suf}`, DNI = String(10_000_000 + Math.floor(Math.random() * 80_000_000));
const lima = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
let adm, ven, prod, catalogo, cajaId;
const persona = (numero) => ({ tipoDoc: 'DNI', numero, nombre: `CLIENTE ${suf}` });
const vender = (numero, monto) => api(ven, 'POST', '/pos/ventas', { comprobante: 'NOTA_PEDIDO', cliente: persona(numero), lineas: [{ productoId: prod, cantidad: 1, descuento: 0 }], pagos: [{ medio: 'EFECTIVO', monto, referencia: '' }] });
const cobrado = (id) => Number(sql(`SELECT precio_con_igv FROM core.venta_detalle WHERE venta_id = '${id}'`));

before(async () => {
  [adm, ven] = await Promise.all(['lbermudez', 'cmedina'].map(entrar));
  sql("UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now(), esperado = '{}', contado = '{}', diferencia = 0 WHERE estado = 'ABIERTO' AND usuario_id = (SELECT id FROM core.usuario WHERE usuario = 'cmedina')");
  const agencia = (await api(ven, 'GET', '/auth/yo')).b?.agencia?.id ?? sql("SELECT agencia_id FROM core.usuario_agencia WHERE usuario_id = (SELECT id FROM core.usuario WHERE usuario = 'cmedina') LIMIT 1");
  cajaId = sql(`WITH x AS (INSERT INTO core.caja (agencia_id, nombre) VALUES ('${agencia}', 'Caja listas ${suf}') RETURNING id) SELECT id FROM x`);
  const a = await api(ven, 'POST', '/caja/turno/abrir', { montoInicial: 50, cajaId });
  assert.equal(a.s, 201, JSON.stringify(a.b));
  const p = (await api(ven, 'GET', '/pos/catalogo')).b.find((x) => x.stock >= 5 && !x.requiereReceta && x.precio > 2);
  assert.ok(p, 'la semilla tiene un producto con stock');
  prod = p.id; catalogo = p.precio;
  sql(`INSERT INTO core.lista_precio (codigo, nombre, activa, orden) VALUES ('${LISTA}', 'Lista ${suf}', true, 90)`);
  sql(`INSERT INTO core.lista_precio_item (lista_codigo, producto_id, precio_con_igv) VALUES ('${LISTA}', '${prod}', 1.5)`);
  sql(`INSERT INTO core.cliente (codigo, nombre, doc_tipo, doc_numero, lista_precio) VALUES ('QL-${suf}', 'CLIENTE ${suf}', 'DNI', '${DNI}', '${LISTA}')`);
});
after(() => {
  sql(`UPDATE core.cliente SET lista_precio = 'GENERAL' WHERE doc_numero = '${DNI}'`);
  sql(`DELETE FROM core.lista_precio_item WHERE lista_codigo = '${LISTA}'`);
  sql(`DELETE FROM core.lista_precio WHERE codigo = '${LISTA}'`);
  sql(`UPDATE core.caja SET estado = 'INACTIVA' WHERE id = '${cajaId}'`);
});

test('el POS cobra el precio de la lista del cliente y muestra lo mismo', async () => {
  const l = (await api(ven, 'GET', `/pos/precios?tipoDoc=DNI&numero=${DNI}`)).b;
  assert.deepEqual(l, { lista: `Lista ${suf}`, precios: { [prod]: 1.5 } });
  const v = await vender(DNI, 1.5);
  assert.equal(v.s, 201, JSON.stringify(v.b));
  assert.equal(cobrado(v.b.id), 1.5);
});

test('otro cliente, o una lista inactiva, paga el precio del catálogo', async () => {
  const otro = await vender(String(Number(DNI) + 1), catalogo);
  assert.equal(otro.s, 201, JSON.stringify(otro.b));
  assert.equal(cobrado(otro.b.id), catalogo);
  sql(`UPDATE core.lista_precio SET activa = false WHERE codigo = '${LISTA}'`);
  assert.deepEqual((await api(ven, 'GET', `/pos/precios?tipoDoc=DNI&numero=${DNI}`)).b, { lista: '', precios: {} });
  assert.equal((await vender(DNI, 1.5)).s, 422, 'con la lista apagada ya no alcanza');
  sql(`UPDATE core.lista_precio SET activa = true WHERE codigo = '${LISTA}'`);
});

test('la cotización promete el mismo precio que cobra la caja', async () => {
  const c = await api(ven, 'POST', '/cotizaciones', { cliente: persona(DNI), whatsapp: '', observacion: '', lineas: [{ productoId: prod, cantidad: 2, descuento: 0 }] });
  assert.equal(c.s, 201, JSON.stringify(c.b));
  assert.equal(c.b.total, 3);
  const d = (await api(ven, 'GET', `/cotizaciones/${c.b.id}`)).b.lineas[0];
  assert.equal(d.precio, 1.5);
  assert.equal(d.precioActual, 1.5, 'no avisa un cambio de precio que no hubo');
});

test('los costos fijos mueven el punto de equilibrio del Dashboard y cuentan el costo real vendido', async () => {
  const pe = async () => Object.fromEntries((await api(adm, 'GET', `/reportes/G-09?desde=${lima()}&hasta=${lima()}`)).b.filas.map((f) => [f.indicador, f.valor]));
  const antes = await pe();
  const n = await api(adm, 'POST', '/costos-indirectos', { codigo: '', concepto: `Alquiler ${suf}`, tipo: 'FIJO', montoMensual: 3000, activo: true, clasificacion: 'OPERATIVO', baseReparto: 'UNIDADES' });
  assert.ok([200, 201].includes(n.s), JSON.stringify(n.b));
  const con = await pe();
  assert.ok(Math.abs(con['Costos fijos del período'] - antes['Costos fijos del período'] - 100) < 0.01, 'S/ 3,000 al mes = S/ 100 por día');
  sql(`DELETE FROM core.costo_indirecto WHERE concepto = 'Alquiler ${suf}'`);
  assert.equal(sql("SELECT count(*) FROM core.navegacion WHERE id IN ('n-listas-precio', 'n-cif', 'n-punto-equilibrio')"), '3', 'las tres pantallas están en el menú');
});
