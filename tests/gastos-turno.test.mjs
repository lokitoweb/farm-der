// node tests/correr.mjs tests/gastos-turno.test.mjs
// Reporte del ing (26/12/2026): con su turno abierto no podía registrar un gasto porque se exigía una caja chica que ya no está en el menú.
// El gasto sale del turno: en efectivo baja su arqueo; por Yape sale de su cuenta. Administración también paga desde Cuentas y bancos.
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

const suf = randomUUID().slice(0, 4).toUpperCase(), CTA = `QG_${suf}`, CAJA = `Caja gastos ${suf}`;
const lima = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
let adm, ven, previo, turno, cajaId;
const gasto = (t, monto, extra = {}) => api(t, 'POST', '/pagos-costos', { concepto: `Movilidad ${suf}`, fechaOperacion: lima(), periodoMes: Number(lima().slice(5, 7)), periodoAnio: Number(lima().slice(0, 4)),
  monto, caja: 'TURNO', medio: 'EFECTIVO', tipoGasto: sql('SELECT codigo FROM core.tipo_gasto WHERE activo ORDER BY orden LIMIT 1'), autorizadoPor: 'Gerencia', ...extra });
const efectivo = async () => (await api(ven, 'GET', '/caja/turno')).b.esperado.EFECTIVO;
const enCuenta = () => Number(sql(`SELECT core.saldo_cuenta('${CTA}')`));

before(async () => {
  [adm, ven] = await Promise.all(['lbermudez', 'cmedina'].map(entrar));
  assert.equal((await api(adm, 'POST', '/catalogos/cuentas-caja', { codigo: CTA, nombre: `Cuenta gastos ${suf}`, tipo: 'BILLETERA', numero: '999888776', orden: 93 })).s, 201);
  assert.equal((await api(adm, 'POST', '/caja-grande/movimientos', { tipo: 'SALDO_INICIAL', cuenta: CTA, monto: 100 })).s, 201);
  previo = sql("SELECT cuenta_caja FROM core.medio_pago WHERE codigo = 'YAPE'");
  sql(`UPDATE core.medio_pago SET cuenta_caja = '${CTA}' WHERE codigo = 'YAPE'`);
  // Parte sin turno abierto y con una caja propia, sin depender de lo que dejaron otras pruebas.
  sql("UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now(), esperado = '{}', contado = '{}', diferencia = 0 WHERE estado = 'ABIERTO' AND usuario_id = (SELECT id FROM core.usuario WHERE usuario = 'cmedina')");
  const agencia = (await api(ven, 'GET', '/auth/yo')).b?.agencia?.id ?? sql("SELECT agencia_id FROM core.usuario_agencia WHERE usuario_id = (SELECT id FROM core.usuario WHERE usuario = 'cmedina') LIMIT 1");
  cajaId = sql(`WITH x AS (INSERT INTO core.caja (agencia_id, nombre) VALUES ('${agencia}', '${CAJA}') RETURNING id) SELECT id FROM x`);
});
after(() => {
  sql(`UPDATE core.medio_pago SET cuenta_caja = ${previo ? `'${previo}'` : 'NULL'} WHERE codigo = 'YAPE'`);
  sql(`UPDATE core.caja SET estado = 'INACTIVA' WHERE id = '${cajaId}'`);
});

test('sin turno abierto, el aviso dice dónde abrirlo', async () => {
  const r = await gasto(ven, 5);
  assert.equal(r.s, 409);
  assert.match(r.b.detail, /Caja por turno/);
});

test('el gasto en efectivo baja el arqueo del turno, no lo sobregira y al anularlo vuelve', async () => {
  const a = await api(ven, 'POST', '/caja/turno/abrir', { montoInicial: 50, cajaId });
  assert.equal(a.s, 201, JSON.stringify(a.b));
  turno = (await api(ven, 'GET', '/caja/turno')).b;
  const g = await gasto(ven, 20);
  assert.equal(g.s, 201, JSON.stringify(g.b));
  assert.equal(await efectivo(), 30);
  assert.equal((await gasto(ven, 30.01)).s, 422, 'no supera el efectivo del turno');
  // Dos a la vez por 20 con 30 en caja: solo entra uno.
  const dos = (await Promise.all([gasto(ven, 20), gasto(ven, 20)])).map((x) => x.s).sort();
  assert.deepEqual(dos, [201, 422]);
  assert.equal(await efectivo(), 10);
  assert.ok((await api(ven, 'GET', '/caja/turno')).b.movimientos.some((m) => m.concepto.includes(g.b.codigo)), 'sale en los movimientos del turno');
  assert.equal((await api(adm, 'GET', '/pagos-costos')).b.find((x) => x.codigo === g.b.codigo).apertura, turno.codigo);
  assert.equal((await api(adm, 'POST', `/pagos-costos/${g.b.codigo}/anular`, { motivo: 'Gasto de prueba' })).s, 200);
  assert.equal(await efectivo(), 30);
  assert.equal((await api(adm, 'POST', `/pagos-costos/${g.b.codigo}/anular`, { motivo: 'Gasto de prueba' })).s, 409, 'no se anula dos veces');
  assert.equal(await efectivo(), 30);
});

test('por Yape sale de su cuenta y no del cajón; quien solo registra gastos no usa Cuentas y bancos', async () => {
  const antes = await efectivo();
  assert.equal((await gasto(ven, 15, { medio: 'YAPE' })).s, 422, 'pide n.° de operación');
  assert.equal((await gasto(ven, 15, { medio: 'YAPE', nroOperacion: 'OP-' + suf })).s, 201);
  assert.equal(await efectivo(), antes);
  assert.equal(enCuenta(), 85);
  assert.equal((await gasto(ven, 5, { caja: 'GRANDE', medio: 'YAPE', nroOperacion: 'OQ-' + suf })).s, 403);
  assert.equal((await gasto(adm, 5, { caja: 'GRANDE', medio: 'YAPE', nroOperacion: 'OR-' + suf })).s, 201);
  assert.equal(enCuenta(), 80);
});

test('con el turno cerrado el gasto en efectivo ya no se anula: su arqueo está firmado', async () => {
  const g = await gasto(ven, 4);
  const t = (await api(ven, 'GET', '/caja/turno')).b;
  const c = await api(ven, 'POST', '/caja/turno/cerrar', { observacion: 'Cierre de prueba', contado: Object.fromEntries(Object.entries(t.esperado).map(([k, v]) => [k, Math.max(v, 0)])) });
  assert.equal(c.s, 200, JSON.stringify(c.b));
  assert.equal(c.b.diferencia, 0, 'cuadra con los gastos descontados');
  const r = await api(adm, 'POST', `/pagos-costos/${g.b.codigo}/anular`, { motivo: 'Gasto de prueba' });
  assert.equal(r.s, 409);
  assert.equal(sql(`SELECT estado FROM core.pago_costo WHERE codigo = '${g.b.codigo}'`), 'VIGENTE', 'no queda a medias');
});
