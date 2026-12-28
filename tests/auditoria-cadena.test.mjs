// node tests/correr.mjs tests/auditoria-cadena.test.mjs
// La cadena de auditoría no da falsas alarmas (fechas dentro del detalle) y nota si borran los últimos eventos.
// Corre en una base propia y vacía: la de pruebas guarda eventos firmados con el fallo anterior, que no se reescriben.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql, sqlScript } from './_sql.mjs';

try { process.loadEnvFile('.env'); } catch { /* en CI las variables vienen del workflow */ }
const API = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const principal = process.env.PGDATABASE ?? 'dermofarm', BASE = `cadena_prueba_${Date.now()}`;
const migracion = (n) => readFileSync(new URL(`../apps/api/db/migrations/${n}`, import.meta.url), 'utf8');
const enPrincipal = (s) => { process.env.PGDATABASE = principal; try { return sql(s); } finally { process.env.PGDATABASE = BASE; } };
let auditar, verificarCadena, cerrarPools, baseNoDisponible;

before(async () => {
  enPrincipal(`CREATE DATABASE ${BASE}`);
  const tabla = /CREATE TABLE audit\.evento \([\s\S]*?\n\);/.exec(migracion('001_esquema_base.sql'))[0].replace(' REFERENCES core.usuario(id)', '');
  sqlScript(`CREATE SCHEMA audit; ${tabla}`);
  sqlScript(migracion('005_auditoria_inmutable.sql'));
  ({ cerrarPools, baseNoDisponible } = await import('../apps/api/dist/src/db.js'));
  ({ auditar, verificarCadena } = await import('../apps/api/dist/src/auditoria.js'));
});
after(async () => { await cerrarPools?.(); enPrincipal(`DROP DATABASE IF EXISTS ${BASE} WITH (FORCE)`); });

const evento = (n, detalle = {}) => auditar({ accion: `PRUEBA_${n}`, entidad: 'prueba', entidadId: String(n), detalle });
const manipular = (s) => sqlScript(`ALTER TABLE audit.evento DISABLE TRIGGER USER; ${s}; ALTER TABLE audit.evento ENABLE TRIGGER USER`);

test('una fecha dentro del detalle verifica; la marca de reinicio se acepta como primer evento', async () => {
  assert.equal(sql('SELECT accion FROM audit.evento ORDER BY id LIMIT 1'), 'CADENA_REINICIADA');
  await evento(1, { cerradoEn: new Date(), antes: { lista: [new Date(0), null], nada: undefined } });
  await evento(2);
  assert.deepEqual(await verificarCadena(), { ok: true, total: 3 });
});

test('escribir mientras se verifica no parece una manipulación', async () => {
  const [v] = await Promise.all([Promise.all(Array.from({ length: 8 }, () => verificarCadena())), ...Array.from({ length: 8 }, (_, i) => evento(`P${i}`))]);
  assert.ok(v.every((r) => r.ok), JSON.stringify(v));
});

test('la marca de reinicio en medio de la cadena no se acepta', async () => {
  manipular(`INSERT INTO audit.evento (accion, entidad, hash_anterior, hash_actual) VALUES ('CADENA_REINICIADA', 'audit.evento', '', 'CORTE-1')`);
  const id = Number(sql('SELECT max(id) FROM audit.evento'));
  assert.deepEqual(await verificarCadena(), { ok: false, total: 12, roto: id });
  manipular(`DELETE FROM audit.evento WHERE id = ${id}`);
  assert.equal((await verificarCadena()).ok, true);
});

test('un evento modificado se detecta', async () => {
  const id = Number(sql("SELECT id FROM audit.evento WHERE accion = 'PRUEBA_2'"));
  manipular(`UPDATE audit.evento SET detalle = '{"x":1}' WHERE id = ${id}`);
  assert.deepEqual(await verificarCadena(), { ok: false, total: 11, roto: id });
  manipular(`UPDATE audit.evento SET detalle = '{}' WHERE id = ${id}`);
});

test('un evento firmado con el fallo anterior (fecha como {}) se muestra aparte y se sigue revisando lo demás', async () => {
  const previo = sql('SELECT hash_actual FROM audit.cadena_estado'), t = '2026-12-22T18:48:23.758Z';
  const hash = createHash('sha256').update(previo + JSON.stringify({ a: 'ANTIGUO', e: 'prueba', i: null, d: { creado: {}, nombre: 'Sede' }, t })).digest('hex');
  manipular(`INSERT INTO audit.evento (accion, entidad, detalle, hash_anterior, hash_actual, ocurrido_en) VALUES ('ANTIGUO', 'prueba', '{"creado":"${t}","nombre":"Sede"}', '${previo}', '${hash}', '${t}'); UPDATE audit.cadena_estado SET hash_actual = '${hash}'`);
  const id = Number(sql('SELECT max(id) FROM audit.evento'));
  await evento('DESPUES', { a: 1 });
  assert.deepEqual(await verificarCadena(), { ok: true, total: 13, antiguos: [id] });
  manipular(`UPDATE audit.evento SET detalle = jsonb_set(detalle, '{nombre}', '"Otra"') WHERE id = ${id}`);
  assert.deepEqual(await verificarCadena(), { ok: false, total: 13, roto: id }, 'cambiarle otro dato sí se detecta');
  manipular(`UPDATE audit.evento SET detalle = jsonb_set(detalle, '{nombre}', '"Sede"') WHERE id = ${id}; UPDATE audit.evento SET detalle = '{"a":2}' WHERE accion = 'PRUEBA_DESPUES'`);
  const r = await verificarCadena();
  assert.ok(!r.ok && r.roto > id, 'una alteración posterior se detecta');
  manipular(`DELETE FROM audit.evento WHERE id >= ${id}; UPDATE audit.cadena_estado SET hash_actual = '${previo}'`);
});

test('borrar los eventos finales, o todos, se detecta', async () => {
  manipular('DELETE FROM audit.evento WHERE id IN (SELECT id FROM audit.evento ORDER BY id DESC LIMIT 2)');
  assert.deepEqual(await verificarCadena(), { ok: false, total: 9, roto: Number(sql('SELECT max(id) FROM audit.evento')), borrados: true });
  manipular('DELETE FROM audit.evento');
  assert.deepEqual(await verificarCadena(), { ok: false, total: 0, roto: 0, borrados: true });
});

test('base caída, llena o sin responder se reconoce; un error del dato no', () => {
  for (const e of [{ code: 'ECONNREFUSED' }, { code: '53300' }, { code: '57P01' }, { message: 'timeout exceeded when trying to connect' }, { message: 'Connection terminated unexpectedly' }]) assert.ok(baseNoDisponible(e), JSON.stringify(e));
  for (const e of [{ code: '23505' }, { code: '42P01', message: 'relation "x" does not exist' }, { message: 'fetch failed' }]) assert.ok(!baseNoDisponible(e), JSON.stringify(e));
});

test('recuperar contraseña responde lo mismo exista o no la cuenta', async () => {
  const pedir = (identificador) => fetch(`${API}/auth/recuperar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identificador }) }).then(async (r) => [r.status, await r.json()]);
  const correo = enPrincipal("SELECT email FROM core.usuario WHERE usuario = 'cmedina'");
  enPrincipal("UPDATE core.usuario SET email = 'cmedina@prueba.test' WHERE usuario = 'cmedina'");
  try { assert.deepEqual(await pedir('cmedina'), await pedir('nadie-con-este-usuario')); }
  finally { enPrincipal(`UPDATE core.usuario SET email = '${correo}' WHERE usuario = 'cmedina'`); }
});
