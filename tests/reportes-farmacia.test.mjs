// node tests/correr.mjs tests/reportes-farmacia.test.mjs
// Fase 5 · Reportes de farmacia (informe §10): todos responden, respetan permisos y el filtro de agencia,
// y cuadran con sus fuentes (libro de ventas vs. comprobantes, ventas por agencia vs. pagos).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const get = (t, ruta) => fetch(B + ruta, { headers: { Authorization: 'Bearer ' + t } }).then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));
async function token(u) {
  for (let i = 0; i < 10; i++) {
    const r = await fetch(B + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: u, clave: 'dermofarm' }) });
    if (r.status !== 429) return (await r.json()).accessToken;
    await new Promise((ok) => setTimeout(ok, 7000));
  }
  throw new Error('login bloqueado');
}
const F = ['F-01', 'F-03', 'F-04', 'F-05', 'F-06', 'F-07', 'F-11', 'F-13', 'F-14', 'F-15', 'F-16', 'F-17', 'F-19', 'F-20', 'F-21', 'F-22', 'F-23', 'F-24'];
const hoy = new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 10);
const rango = `desde=${hoy.slice(0, 4)}-01-01&hasta=${hoy}`;
let adm, ven, principal;
before(async () => {
  [adm, ven] = await Promise.all(['superadmin', 'cmedina'].map(token));
  principal = sql('SELECT id FROM core.agencia WHERE principal LIMIT 1');
});

test('los 18 reportes de farmacia responden, con y sin agencia', async () => {
  const cat = (await get(adm, '/reportes')).b.map((r) => r.codigo);
  for (const c of F) {
    assert.ok(cat.includes(c), `${c} en el catálogo`);
    for (const extra of ['', `&agencia=${principal}`]) {
      const r = await get(adm, `/reportes/${c}?${rango}${extra}`);
      assert.equal(r.s, 200, `${c}${extra}: ${JSON.stringify(r.b)}`);
      assert.ok(Array.isArray(r.b.filas));
    }
  }
  assert.equal((await get(adm, `/reportes/F-01?${rango}&agencia=no-es-uuid`)).s, 422);
});

test('el filtro de agencia también aplica a los reportes heredados', async () => {
  const todas = (await get(adm, `/reportes/G-01?${rango}`)).b;
  const otra = sql('SELECT id FROM core.agencia WHERE NOT principal LIMIT 1') || '00000000-0000-0000-0000-000000000000';
  const ninguna = (await get(adm, `/reportes/G-01?${rango}&agencia=${otra}`)).b;
  const ventas = (r) => r.filas.find((x) => x.indicador === 'Ventas netas')?.actual ?? 0;
  assert.ok(ventas(ninguna) <= ventas(todas));
});

test('cuadres: libro de ventas = comprobantes electrónicos; ventas por agencia = pagos', async () => {
  const libro = (await get(adm, `/reportes/F-15?${rango}`)).b;
  const esperado = Number(sql(`SELECT coalesce(sum(CASE WHEN estado <> 'EMITIDO' THEN 0 WHEN tipo LIKE 'NC_%' THEN -total ELSE total END), 0) FROM core.comprobante
    WHERE codigo_sunat IS NOT NULL AND fecha_emision BETWEEN '${hoy.slice(0, 4)}-01-01' AND '${hoy}'`));
  assert.ok(Math.abs(libro.resumen.total - esperado) < 0.01, `${libro.resumen.total} ≠ ${esperado}`);
  const porAgencia = (await get(adm, `/reportes/F-01?${rango}`)).b;
  const pagos = Number(sql(`SELECT coalesce(sum(p.monto), 0) FROM core.venta_pago p JOIN core.venta v ON v.id = p.venta_id
    WHERE v.estado = 'CONFIRMADA' AND v.creado_en >= '${hoy.slice(0, 4)}-01-01' AND v.creado_en < '${hoy}'::date + 1`));
  assert.ok(Math.abs(porAgencia.resumen.cobrado - pagos) < 0.01, `${porAgencia.resumen.cobrado} ≠ ${pagos}`);
});

test('permisos: el cajero no ve costos ni auditoría', async () => {
  const cat = (await get(ven, '/reportes')).b.map((r) => r.codigo);
  for (const c of ['F-07', 'F-23', 'F-24']) assert.ok(!cat.includes(c), `${c} oculto al cajero`);
  assert.equal((await get(ven, `/reportes/F-24?${rango}`)).s, 403);
});
