// node tests/correr.mjs tests/multiempresa.test.mjs
// Multiempresa (una base por empresa) y multiagencia (rol por agencia): aislamiento, cambio de agencia,
// suspensión y permisos de administración. Crea una empresa temporal y la borra al terminar.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql, sqlScript } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const CLAVE = 'dermofarm';
const pedir = (metodo, ruta, body, token) => fetch(B + ruta, {
  method: metodo,
  headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}).then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));

async function entrar(usuario, extra = {}, clave = CLAVE) {
  for (let i = 0; i < 10; i++) {
    const r = await pedir('POST', '/auth/login', { usuario, clave, ...extra });
    if (r.s !== 429) return r;
    await new Promise((ok) => setTimeout(ok, 7000));
  }
  throw new Error('login bloqueado por el límite');
}

// Empresa temporal con un RUC válido distinto en cada corrida (dígito verificador módulo 11).
function rucValido() {
  const base = '20' + String(Date.now()).slice(-8);
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const r = 11 - ([...base].reduce((s, d, i) => s + Number(d) * pesos[i], 0) % 11);
  return base + String(r === 10 ? 0 : r === 11 ? 1 : r);
}
const ID = 'prueba_' + Date.now().toString(36);
const BASE_TEMP = `${process.env.PGDATABASE ?? 'dermofarm_test'}_${ID}`;
let agenciaTemp = null;

after(() => {
  // Limpieza: la empresa temporal (registro y base) y la agencia de prueba.
  try {
    sqlScript(`DELETE FROM core.empresa WHERE id = '${ID}';`);
    sql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${BASE_TEMP}'`);
    sql(`DROP DATABASE IF EXISTS "${BASE_TEMP}"`);
  } catch { /* si no llegó a crearse, no hay nada que borrar */ }
  if (agenciaTemp) {
    sqlScript(`DELETE FROM core.usuario_agencia WHERE agencia_id = '${agenciaTemp}';
      UPDATE core.usuario_agencia ua SET principal = true FROM core.usuario u WHERE u.id = ua.usuario_id AND u.usuario = 'cmedina';
      DELETE FROM core.almacen WHERE agencia_id = '${agenciaTemp}'; DELETE FROM core.serie_agencia WHERE agencia_id = '${agenciaTemp}'; DELETE FROM core.caja WHERE agencia_id = '${agenciaTemp}';
      DELETE FROM core.agencia WHERE id = '${agenciaTemp}';`);
  }
});

test('la pantalla de ingreso lista las empresas sin RUC ni base de datos', async () => {
  const r = await pedir('GET', '/publico/empresas');
  assert.equal(r.s, 200);
  const m = r.b.find((e) => e.matriz);
  assert.ok(m, 'la empresa principal aparece');
  assert.deepEqual(Object.keys(m).sort(), ['color', 'id', 'matriz', 'nombre']);
});

test('el login devuelve empresa, agencia activa y las agencias con su rol', async () => {
  const r = await entrar('lbermudez');
  assert.equal(r.s, 200, JSON.stringify(r.b));
  assert.ok(r.b.empresa?.id && r.b.agencia?.id);
  assert.equal(r.b.agencia.rol_id, 'ADMINISTRADOR');
  assert.ok(r.b.refreshToken.startsWith(r.b.empresa.id + '.'), 'el refresco nativo lleva su empresa');
  const yo = await pedir('GET', '/auth/yo', null, r.b.accessToken);
  assert.equal(yo.s, 200);
  assert.equal(yo.b.empresa.id, r.b.empresa.id);
  assert.ok(yo.b.agencias.length >= 1);
  // Renovar conserva empresa y agencia.
  const ren = await pedir('POST', '/auth/refresh', { refreshToken: r.b.refreshToken });
  assert.equal(ren.s, 200);
  assert.equal(ren.b.empresa.id, r.b.empresa.id);
  assert.equal(ren.b.agencia.id, r.b.agencia.id);
});

test('una empresa inexistente no deja entrar', async () => {
  const r = await entrar('lbermudez', { empresa: 'no_existe_xyz' });
  assert.equal(r.s, 404);
  assert.equal(r.b.codigo, 'EMPRESA_NO_DISPONIBLE');
});

test('rol por agencia: el mismo usuario es Vendedor en una agencia y Almacén en otra', async () => {
  const adm = (await entrar('lbermudez')).b.accessToken;
  const codigo = 'T' + Date.now().toString(36).slice(-6).toUpperCase();
  const nueva = await pedir('POST', '/agencias', { codigo, nombre: `Agencia prueba ${codigo}`, codigoSunat: '0002', whatsapp: '51987654321' }, adm);
  assert.equal(nueva.s, 201, JSON.stringify(nueva.b));
  agenciaTemp = nueva.b.id;
  assert.equal(sql(`SELECT count(*) FROM core.almacen WHERE agencia_id = '${agenciaTemp}'`), '2', 'nace con almacén de insumos y de productos');

  const vendedorId = sql("SELECT id FROM core.usuario WHERE usuario = 'cmedina'");
  const principal = sql('SELECT id FROM core.agencia WHERE principal');
  const asignar = await pedir('PUT', `/usuarios/${vendedorId}/agencias`, { asignaciones: [
    { agenciaId: principal, rolId: 'VENDEDOR', principal: true },
    { agenciaId: agenciaTemp, rolId: 'ALMACEN' },
  ] }, adm);
  assert.equal(asignar.s, 200, JSON.stringify(asignar.b));

  const v = (await entrar('cmedina')).b;
  assert.equal(v.agencia.id, principal, 'entra a su agencia principal');
  assert.equal(v.rol, 'VENDEDOR');
  assert.ok(!v.permisos.includes('inventario.mover'));

  const cambio = await pedir('POST', '/auth/agencia', { agencia: agenciaTemp, refreshToken: v.refreshToken }, v.accessToken);
  assert.equal(cambio.s, 200, JSON.stringify(cambio.b));
  const exp = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).exp;
  assert.equal(exp(cambio.b.accessToken), exp(v.accessToken), 'cambiar de agencia no alarga la sesión');
  assert.equal(cambio.b.rol, 'ALMACEN');
  assert.ok(cambio.b.permisos.includes('inventario.mover'), 'en la otra agencia tiene los permisos de Almacén');
  assert.ok(!cambio.b.permisos.includes('ventas.registrar'), 'y pierde los de venta');
  const yo = await pedir('GET', '/auth/yo', null, cambio.b.accessToken);
  assert.equal(yo.b.agencia.id, agenciaTemp);

  // Elegir la agencia en el login también funciona.
  const directo = (await entrar('cmedina', { agencia: agenciaTemp })).b;
  assert.equal(directo.rol, 'ALMACEN');

  // Desactivar la agencia corta en el acto el token emitido para ella.
  assert.equal((await pedir('PATCH', `/agencias/${agenciaTemp}`, { estado: 'INACTIVA' }, adm)).s, 200);
  const cortado = await pedir('GET', '/auth/yo', null, cambio.b.accessToken);
  assert.equal(cortado.s, 401);
  assert.equal((await pedir('PATCH', `/agencias/${agenciaTemp}`, { estado: 'ACTIVA' }, adm)).s, 200);
});

test('el Superadministrador trabaja en todas las sedes activas sin asignarlas; los demás, solo en las suyas', async () => {
  const s = (await entrar('superadmin')).b;
  const asignadas = () => sql("SELECT count(*) FROM core.usuario_agencia ua JOIN core.usuario u ON u.id = ua.usuario_id WHERE u.usuario = 'superadmin'");
  const antes = asignadas();
  const yo = (await pedir('GET', '/auth/yo', null, s.accessToken)).b;
  assert.equal(yo.agencias.length, Number(sql("SELECT count(*) FROM core.agencia WHERE estado = 'ACTIVA'")));
  assert.equal(yo.agencia.id, sql('SELECT id FROM core.agencia WHERE principal'), 'entra a su sede principal');
  const cambio = await pedir('POST', '/auth/agencia', { agencia: agenciaTemp, refreshToken: s.refreshToken }, s.accessToken);
  assert.equal(cambio.s, 200, JSON.stringify(cambio.b));
  assert.equal(cambio.b.rol, 'SUPERADMIN');
  assert.equal((await pedir('GET', '/auth/yo', null, cambio.b.accessToken)).b.agencia.id, agenciaTemp);
  assert.equal(asignadas(), antes, 'no deja asignaciones sueltas');
  // Una sede inactiva no se ofrece ni se acepta.
  const inactiva = sql("SELECT id FROM core.agencia WHERE estado = 'INACTIVA' LIMIT 1");
  if (inactiva) assert.equal((await pedir('POST', '/auth/agencia', { agencia: inactiva, refreshToken: s.refreshToken }, cambio.b.accessToken)).s, 403);
  // El Administrador no hereda la regla.
  const adm = (await entrar('lbermudez')).b;
  assert.equal((await pedir('POST', '/auth/agencia', { agencia: agenciaTemp, refreshToken: adm.refreshToken }, adm.accessToken)).s, 403);
});

test('no se cambia a una agencia no asignada ni se desactiva la principal', async () => {
  const adm = (await entrar('lbermudez')).b.accessToken;
  const principal = sql('SELECT id FROM core.agencia WHERE principal');
  const r = await pedir('PATCH', `/agencias/${principal}`, { estado: 'INACTIVA' }, adm);
  assert.equal(r.s, 409);
  const prod = (await entrar('rquispe')).b;
  const otra = sql("SELECT id FROM core.agencia WHERE NOT principal LIMIT 1") || '00000000-0000-0000-0000-000000000000';
  const cambio = await pedir('POST', '/auth/agencia', { agencia: otra, refreshToken: prod.refreshToken }, prod.accessToken);
  assert.equal(cambio.s, 403);
});

test('cambiar de agencia exige una sesión viva: sin refresco o tras «Salir» no renueva el token', async () => {
  const s = (await entrar('lbermudez')).b;
  const principal = sql('SELECT id FROM core.agencia WHERE principal');
  assert.equal((await pedir('POST', '/auth/agencia', { agencia: principal }, s.accessToken)).s, 401, 'sin refresco');
  assert.equal((await pedir('POST', '/auth/agencia', { agencia: principal, refreshToken: s.refreshToken }, s.accessToken)).s, 200);
  await pedir('POST', '/auth/logout', { refreshToken: s.refreshToken }, s.accessToken);
  assert.equal((await pedir('POST', '/auth/agencia', { agencia: principal, refreshToken: s.refreshToken }, s.accessToken)).s, 401, 'tras salir');
});

test('roles heredados: el de mayor rango manda en la agencia y el rol único no se cambia si tiene varias agencias', async () => {
  const id = sql("SELECT id FROM core.usuario WHERE usuario = 'jramos'");
  const rol = () => sql(`SELECT rol_id FROM core.usuario_agencia WHERE usuario_id = '${id}' AND principal`);
  const antes = rol();
  sql(`INSERT INTO core.usuario_rol (usuario_id, rol_id) VALUES ('${id}', 'SOPORTE') ON CONFLICT DO NOTHING`);
  assert.equal(rol(), antes, 'un rol extra de menor rango no reemplaza al principal');
  sql(`DELETE FROM core.usuario_rol WHERE usuario_id = '${id}' AND rol_id = 'SOPORTE'`);

  const adm = (await entrar('lbermudez')).b.accessToken;
  const vendedorId = sql("SELECT id FROM core.usuario WHERE usuario = 'cmedina'");
  if (Number(sql(`SELECT count(*) FROM core.usuario_agencia WHERE usuario_id = '${vendedorId}'`)) > 1) {
    const r = await pedir('PATCH', `/usuarios/${vendedorId}/rol`, { rol: 'ALMACEN' }, adm);
    assert.equal(r.s, 409, JSON.stringify(r.b));
  }
});

test('asignar agencias respeta permisos y jerarquía', async () => {
  const vend = (await entrar('cmedina')).b.accessToken;
  const gerenteId = sql("SELECT id FROM core.usuario WHERE usuario = 'osquilcate'");
  const principal = sql('SELECT id FROM core.agencia WHERE principal');
  const sinPermiso = await pedir('PUT', `/usuarios/${gerenteId}/agencias`, { asignaciones: [{ agenciaId: principal, rolId: 'CLIENTE', principal: true }] }, vend);
  assert.equal(sinPermiso.s, 403);
  const adm = (await entrar('lbermudez')).b.accessToken;
  const superId = sql("SELECT id FROM core.usuario WHERE usuario = 'superadmin'");
  const arriba = await pedir('PUT', `/usuarios/${superId}/agencias`, { asignaciones: [{ agenciaId: principal, rolId: 'CLIENTE', principal: true }] }, adm);
  assert.equal(arriba.s, 403, 'un Administrador no toca al Superadministrador');
  const dosPrincipales = await pedir('PUT', `/usuarios/${gerenteId}/agencias`, { asignaciones: [] }, adm);
  assert.equal(dosPrincipales.s, 422);
});

test('empresas: solo con permiso y desde la principal; cada empresa con su propia base y sus propios usuarios', async () => {
  const vend = (await entrar('cmedina')).b.accessToken;
  assert.equal((await pedir('GET', '/empresas', null, vend)).s, 403);

  const adm = (await entrar('superadmin')).b.accessToken;
  const ruc = rucValido();
  const malo = await pedir('POST', '/empresas', { ruc: '20123456780', razonSocial: 'X S.A.C.', nombreComercial: 'X', admin: { nombre: 'Admin X', usuario: 'adminx', clave: 'Clave-segura-123' } }, adm);
  assert.equal(malo.s, 422, 'RUC con dígito verificador inválido');

  const alta = await pedir('POST', '/empresas', {
    id: ID, ruc, razonSocial: 'Farmacia de Prueba S.A.C.', nombreComercial: 'Farma Prueba', color: '#3C8D40',
    admin: { nombre: 'Admin Prueba', usuario: 'adminprueba', clave: 'Clave-segura-123' },
  }, adm);
  assert.equal(alta.s, 201, JSON.stringify(alta.b));
  assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname = '${BASE_TEMP}'`), '1', 'se creó su base de datos');
  assert.equal((await pedir('POST', '/empresas', { id: ID + 'b', ruc, razonSocial: 'Otra', nombreComercial: 'Otra', admin: { nombre: 'Admin', usuario: 'otro', clave: 'Clave-segura-123' } }, adm)).s, 409, 'RUC duplicado');

  // Su administrador entra a SU empresa; los usuarios de la principal no existen allí.
  const b = await entrar('adminprueba', { empresa: ID }, 'Clave-segura-123');
  assert.equal(b.s, 200, JSON.stringify(b.b));
  assert.equal(b.b.empresa.id, ID);
  assert.equal((await entrar('lbermudez', { empresa: ID })).s, 401, 'un usuario de la principal no existe en la otra empresa');
  assert.equal((await entrar('adminprueba', {}, 'Clave-segura-123')).s, 401, 'ni el de la nueva en la principal');

  const usuariosB = await pedir('GET', '/datos', null, b.b.accessToken);
  const listaB = JSON.stringify(usuariosB.b ?? {});
  assert.ok(!listaB.includes('lbermudez'), 'los datos de la nueva empresa no muestran nada de la principal');
  const agenciasB = await pedir('GET', '/agencias', null, b.b.accessToken);
  assert.equal(agenciasB.b.length, 1, 'la nueva empresa nace solo con su agencia principal');

  // Desde una empresa que no es la principal no se administran empresas.
  assert.equal((await pedir('GET', '/empresas', null, b.b.accessToken)).b.codigo, 'SOLO_EMPRESA_PRINCIPAL');

  // Suspender corta sus sesiones; la principal no se puede suspender.
  const principalId = sql('SELECT id FROM core.empresa WHERE matriz');
  assert.equal((await pedir('PATCH', `/empresas/${principalId}`, { estado: 'SUSPENDIDA' }, adm)).s, 409);
  assert.equal((await pedir('PATCH', `/empresas/${ID}`, { estado: 'SUSPENDIDA' }, adm)).s, 200);
  const tras = await pedir('GET', '/auth/yo', null, b.b.accessToken);
  assert.equal(tras.s, 401);
  assert.equal(tras.b.codigo, 'EMPRESA_NO_DISPONIBLE');
  assert.equal((await entrar('adminprueba', { empresa: ID }, 'Clave-segura-123')).s, 404);
  assert.ok(!(await pedir('GET', '/publico/empresas')).b.some((e) => e.id === ID), 'una empresa suspendida no se ofrece al ingresar');
});

test('peticiones simultáneas de dos empresas no se cruzan de base', async () => {
  const a = (await entrar('lbermudez')).b;
  // Reactiva la empresa temporal para la prueba de concurrencia.
  const adm = (await entrar('superadmin')).b.accessToken;
  await pedir('PATCH', `/empresas/${ID}`, { estado: 'ACTIVA' }, adm);
  const b = (await entrar('adminprueba', { empresa: ID }, 'Clave-segura-123')).b;
  const vueltas = await Promise.all(Array.from({ length: 30 }, (_, i) => pedir('GET', '/auth/yo', null, i % 2 ? a.accessToken : b.accessToken)));
  vueltas.forEach((r, i) => {
    assert.equal(r.s, 200);
    assert.equal(r.b.empresa.id, i % 2 ? a.empresa.id : ID, `petición ${i} respondió con la empresa correcta`);
    assert.equal(r.b.usuario.nombre, i % 2 ? a.usuario.nombre : 'Admin Prueba');
  });
});
