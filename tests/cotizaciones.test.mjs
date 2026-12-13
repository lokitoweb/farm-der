// node tests/correr.mjs tests/cotizaciones.test.mjs
// RF-27 · Cotizaciones: productos a precio de lista y preparaciones a precio libre, regla de descuento del POS,
// seguimiento (enviada/aceptada/vencida/anulada) y conversión a venta una sola vez, sin reingresar datos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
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

let ven, adm, prod, formula;
before(async () => {
  [ven, adm] = await Promise.all(['cmedina', 'lbermudez'].map(token));
  sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`);
  const cat = sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  prod = (await pedir(adm, 'POST', '/productos', { nombre: `Protector solar ${suf}`, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 50, tipo: 'TERMINADO' })).b.id;
  sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
    VALUES ('APERTURA','PRODUCTO','${prod}','prueba',10,20,200,10,200,20,core.almacen_principal('PRODUCTOS'),'PS-1', core.hoy_lima() + 300);
    UPDATE core.producto SET stock = 10, costo_unitario = 20 WHERE id = '${prod}';`);
  formula = sql(`INSERT INTO core.formula_maestra (codigo, nombre, forma_farmaceutica, unidad_total, creado_por)
    VALUES ('COTF${suf}', 'Crema despigmentante ${suf}', 'CREMA', 'G', (SELECT id FROM core.usuario WHERE usuario = 'lbermudez')) RETURNING id`).split('\n')[0];
  sql(`UPDATE core.configuracion SET valor = valor || '{"proveedor":"SIMULADO"}' WHERE clave IN ('facturacion','consultas')`);
});
after(() => { sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`); });

const nueva = (extra = {}) => ({
  cliente: { tipoDoc: 'DNI', numero: '45678912', nombre: 'Ana Torres' }, whatsapp: '51987654321',
  lineas: [{ productoId: prod, cantidad: 2, descuento: 5 }, { formulaId: formula, cantidad: 1, precio: 85 }], ...extra,
});

test('crear: precio de lista para productos, precio libre para preparaciones, total y vigencia', async () => {
  const r = await pedir(ven, 'POST', '/cotizaciones', nueva());
  assert.equal(r.s, 201, JSON.stringify(r.b));
  assert.match(r.b.codigo, /^COT-\d{6}$/);
  assert.equal(r.b.total, 2 * 50 - 5 + 85);
  const d = (await pedir(ven, 'GET', `/cotizaciones/${r.b.id}`)).b;
  assert.equal(d.estado, 'EMITIDA');
  assert.equal(d.cliente, 'ANA TORRES');
  assert.equal(d.lineas.length, 2);
  assert.equal(d.lineas[0].precio, 50, 'el precio del producto lo pone el catálogo');
  // Un precio enviado para un producto se ignora; la preparación sin precio se rechaza.
  const sinPrecio = await pedir(ven, 'POST', '/cotizaciones', nueva({ lineas: [{ formulaId: formula, cantidad: 1 }] }));
  assert.equal(sinPrecio.s, 422);
  assert.equal((await pedir(ven, 'POST', '/cotizaciones', nueva({ cliente: { tipoDoc: 'RUC', numero: '20123456789', nombre: 'X' } }))).s, 422, 'RUC con dígito verificador');
});

test('el descuento sigue la regla del POS; sin permiso no se cotiza', async () => {
  const r = await pedir(ven, 'POST', '/cotizaciones', nueva({ lineas: [{ productoId: prod, cantidad: 1, descuento: 25 }] }));
  assert.equal(r.s, 403, 'el 50 % supera el descuento máximo del vendedor');
  const cat = (await pedir(ven, 'GET', `/cotizaciones/catalogo?q=${suf}`)).b;
  assert.ok(cat.productos.some((p) => p.id === prod) && cat.formulas.some((x) => x.id === formula), 'el catálogo trae productos y fórmulas vigentes');
  const tVer = await token('superadmin');
  assert.equal((await pedir(tVer, 'GET', '/cotizaciones')).s, 200);
});

test('seguimiento: enviada → aceptada; vencida se calcula; anulada no vuelve', async () => {
  const id = (await pedir(ven, 'POST', '/cotizaciones', nueva())).b.id;
  assert.equal((await pedir(ven, 'POST', `/cotizaciones/${id}/estado`, { estado: 'ENVIADA' })).s, 200);
  assert.equal((await pedir(ven, 'POST', `/cotizaciones/${id}/estado`, { estado: 'ACEPTADA' })).s, 200);
  assert.equal((await pedir(ven, 'POST', `/cotizaciones/${id}/estado`, { estado: 'ENVIADA' })).s, 409, 'no retrocede');
  sql(`UPDATE core.cotizacion SET vence_en = core.hoy_lima() - 1 WHERE id = '${id}'`);
  assert.equal((await pedir(ven, 'GET', `/cotizaciones/${id}`)).b.estado, 'VENCIDA');
  assert.ok((await pedir(ven, 'GET', '/cotizaciones?estado=VENCIDA')).b.some((c) => c.id === id));
  assert.equal((await pedir(ven, 'POST', `/cotizaciones/${id}/estado`, { estado: 'ANULADA' })).s, 200, 'una vencida se puede anular');
  assert.equal((await pedir(ven, 'POST', `/cotizaciones/${id}/estado`, { estado: 'ACEPTADA' })).s, 409);
});

test('conversión: la venta marca la cotización CONVERTIDA una sola vez; vencida no convierte', async () => {
  assert.equal((await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0 })).s, 201);
  const cot = (await pedir(ven, 'POST', '/cotizaciones', nueva({ lineas: [{ productoId: prod, cantidad: 2, descuento: 5 }] }))).b;
  const venta = { comprobante: 'BOLETA', cotizacionId: cot.id, cliente: { tipoDoc: 'DNI', numero: '45678912', nombre: 'Ana Torres' },
    lineas: [{ productoId: prod, cantidad: 2, descuento: 5 }], pagos: [{ medio: 'EFECTIVO', monto: 95 }] };
  const v = await pedir(ven, 'POST', '/pos/ventas', venta);
  assert.equal(v.s, 201, JSON.stringify(v.b));
  const d = (await pedir(ven, 'GET', `/cotizaciones/${cot.id}`)).b;
  assert.equal(d.estado, 'CONVERTIDA');
  assert.equal(d.ventaId, v.b.id);
  assert.equal(sql(`SELECT cotizacion_id FROM core.venta WHERE id = '${v.b.id}'`), cot.id);
  const otra = await pedir(ven, 'POST', '/pos/ventas', venta);
  assert.equal(otra.s, 409, 'no se convierte dos veces');
  assert.equal(otra.b.codigo, 'COTIZACION_NO_VIGENTE');
  assert.equal(Number(sql(`SELECT count(*) FROM core.venta WHERE cotizacion_id = '${cot.id}'`)), 1, 'la venta rechazada no quedó a medias');
  const vieja = (await pedir(ven, 'POST', '/cotizaciones', nueva({ lineas: [{ productoId: prod, cantidad: 1 }] }))).b;
  sql(`UPDATE core.cotizacion SET vence_en = core.hoy_lima() - 1 WHERE id = '${vieja.id}'`);
  assert.equal((await pedir(ven, 'POST', '/pos/ventas', { ...venta, cotizacionId: vieja.id, lineas: [{ productoId: prod, cantidad: 1 }], pagos: [{ medio: 'EFECTIVO', monto: 50 }] })).s, 409);
});

test('otra agencia no ve la cotización', async () => {
  const id = (await pedir(ven, 'POST', '/cotizaciones', nueva())).b.id;
  sql(`UPDATE core.cotizacion SET agencia_id = (SELECT id FROM core.agencia WHERE NOT principal LIMIT 1) WHERE id = '${id}'
       AND EXISTS (SELECT 1 FROM core.agencia WHERE NOT principal)`);
  if (sql(`SELECT principal FROM core.agencia a JOIN core.cotizacion c ON c.agencia_id = a.id WHERE c.id = '${id}'`) === 't') return; // sin segunda agencia
  assert.equal((await pedir(ven, 'GET', `/cotizaciones/${id}`)).s, 404);
});
