// node tests/correr.mjs tests/maestros-farmacia.test.mjs
// Fase 1 · Maestros de farmacia: pacientes (consentimiento, datos de salud cifrados, bitácora de lectura),
// médicos (CMP único), datos de farmacia de productos e insumos, galería de imágenes y RUC de proveedores.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { sql } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const pedir = (t, m, ruta, body) => fetch(B + ruta, {
  method: m, headers: { ...(t ? { Authorization: 'Bearer ' + t } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}).then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));
async function login(u) {
  for (let i = 0; i < 10; i++) {
    const r = await pedir(null, 'POST', '/auth/login', { usuario: u, clave: 'dermofarm' });
    if (r.s !== 429) return r.b.accessToken;
    await new Promise((ok) => setTimeout(ok, 7000));
  }
  throw new Error('login bloqueado');
}
const dni = () => String(randomInt(10_000_000, 99_999_999));
const cmp = () => String(randomInt(100_000, 999_999));
// PNG de 1×1 válido.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let adm, ven, prod, alm;
before(async () => { [adm, ven, prod, alm] = await Promise.all(['lbermudez', 'cmedina', 'rquispe', 'jramos'].map(login)); });

test('paciente: sin consentimiento no se guardan datos de salud', async () => {
  const r = await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'DNI', nroDoc: dni(), nombres: 'Ana', apellidos: 'Prueba', alergias: 'Sulfas' });
  assert.equal(r.s, 422);
  assert.match(r.b.detail, /consentimiento/i);
  assert.equal((await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'DNI', nroDoc: '123', nombres: 'Ana' })).s, 422, 'DNI de 8 dígitos');
});

test('paciente: alergias cifradas en la base, legibles en la ficha, y cada lectura registrada', async () => {
  const doc = dni();
  const alta = await pedir(ven, 'POST', '/pacientes', {
    tipoDoc: 'DNI', nroDoc: doc, nombres: 'Lucía', apellidos: 'Cifrado', fechaNac: '1990-05-10', whatsapp: '51987654321',
    alergias: 'Alergia a la lanolina', observaciones: 'Piel atópica', consentimientoDatos: true, consentimientoWhatsapp: true,
  });
  assert.equal(alta.s, 201, JSON.stringify(alta.b));
  assert.match(alta.b.codigo, /^PAC-\d{6}$/);
  const enBase = sql(`SELECT alergias_cif FROM core.paciente WHERE id = '${alta.b.id}'`);
  assert.ok(enBase.startsWith('enc:v1:') && !enBase.includes('lanolina'), 'la base guarda el texto cifrado');

  const ficha = await pedir(prod, 'GET', `/pacientes/${alta.b.id}`);
  assert.equal(ficha.s, 200);
  assert.equal(ficha.b.alergias, 'Alergia a la lanolina');
  assert.ok(ficha.b.consentimientoEn, 'registra cuándo se dio el consentimiento');
  assert.equal(sql(`SELECT count(*) FROM core.paciente_acceso WHERE paciente_id = '${alta.b.id}' AND accion = 'VER_FICHA'`), '1');

  const lista = await pedir(ven, 'GET', `/pacientes?q=${doc}`);
  assert.equal(lista.b.length, 1, 'busca por DNI');
  assert.equal(lista.b[0].alergias, undefined, 'el listado no trae datos de salud');
  assert.equal((await pedir(ven, 'GET', '/pacientes?q=cifrado')).b.some((p) => p.id === alta.b.id), true, 'busca por apellido');

  assert.equal((await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'DNI', nroDoc: doc, nombres: 'Otra' })).s, 409, 'DNI duplicado');

  // Retirar el consentimiento exige quitar los datos de salud.
  const sinCons = await pedir(ven, 'PATCH', `/pacientes/${alta.b.id}`, { tipoDoc: 'DNI', nroDoc: doc, nombres: 'Lucía', apellidos: 'Cifrado', consentimientoDatos: false, alergias: 'x' });
  assert.equal(sinCons.s, 422);

  const accesos = await pedir(adm, 'GET', `/pacientes/${alta.b.id}/accesos`);
  assert.equal(accesos.s, 200);
  assert.ok(accesos.b.some((a) => a.accion === 'CREAR') && accesos.b.some((a) => a.accion === 'VER_FICHA'));
});

test('pacientes: permisos por rol', async () => {
  assert.equal((await pedir(alm, 'GET', '/pacientes')).s, 403, 'Almacén no ve pacientes');
  assert.equal((await pedir(prod, 'POST', '/pacientes', { tipoDoc: 'SIN_DOC', nombres: 'Menor' })).s, 403, 'Producción solo consulta');
  assert.equal((await pedir(ven, 'GET', '/pacientes/00000000-0000-0000-0000-000000000000/accesos')).s, 403, 'la bitácora es de auditoría');
});

test('médicos: CMP único y validado', async () => {
  const c = cmp();
  const alta = await pedir(ven, 'POST', '/medicos', { cmp: c, nombres: 'Rosa', apellidos: 'Dermatóloga', especialidad: 'Dermatología' });
  assert.equal(alta.s, 201, JSON.stringify(alta.b));
  assert.equal((await pedir(ven, 'POST', '/medicos', { cmp: c, nombres: 'Otro' })).s, 409);
  assert.equal((await pedir(ven, 'POST', '/medicos', { cmp: 'ABC', nombres: 'Otro' })).s, 422);
  assert.equal((await pedir(prod, 'POST', '/medicos', { cmp: cmp(), nombres: 'Otro' })).s, 403);
  assert.ok((await pedir(prod, 'GET', '/medicos')).b.some((m) => m.cmp === c));
});

test('producto: datos de farmacia y galería de imágenes con principal', async () => {
  const cat = sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  const alta = await pedir(adm, 'POST', '/productos', {
    nombre: 'Protector solar FPS 50 prueba ' + randomInt(1e6), categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 59.9,
    marca: 'Dermo', laboratorio: 'Lab Andino', afectacionIgv: '10', tipo: 'TERMINADO', registroSanitario: 'NSOC12345-20PE', requiereReceta: false,
  });
  assert.equal(alta.s, 201, JSON.stringify(alta.b));
  const id = alta.b.id;
  assert.equal(sql(`SELECT marca || '|' || laboratorio || '|' || registro_sanitario FROM core.producto WHERE id = '${id}'`), 'Dermo|Lab Andino|NSOC12345-20PE');
  assert.equal((await pedir(adm, 'POST', '/productos', { nombre: 'X', categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 1, afectacionIgv: '99' })).s, 422);

  const i1 = await pedir(adm, 'POST', `/productos/${id}/imagenes`, { imagen: PNG });
  const i2 = await pedir(adm, 'POST', `/productos/${id}/imagenes`, { imagen: PNG });
  assert.equal(i1.s, 201, JSON.stringify(i1.b));
  assert.equal(i1.b.principal, true, 'la primera es la principal');
  assert.equal(sql(`SELECT imagen_id FROM core.producto WHERE id = '${id}'`), i1.b.id, 'el catálogo usa la principal');
  assert.equal((await pedir(adm, 'PATCH', `/productos/${id}/imagenes/${i2.b.id}/principal`, {})).s, 200);
  assert.equal(sql(`SELECT imagen_id FROM core.producto WHERE id = '${id}'`), i2.b.id);
  assert.equal((await pedir(adm, 'DELETE', `/productos/${id}/imagenes/${i2.b.id}`)).s, 204);
  assert.equal(sql(`SELECT imagen_id FROM core.producto WHERE id = '${id}'`), i1.b.id, 'al quitar la principal pasa la siguiente');
  assert.equal((await pedir(ven, 'POST', `/productos/${id}/imagenes`, { imagen: PNG })).s, 403);
  const lista = await pedir(adm, 'GET', `/productos/${id}/imagenes`);
  assert.equal(lista.b.length, 1);
});

test('insumo: lote, fiscalizado, máximo y densidad', async () => {
  const id = sql('SELECT id FROM core.insumo ORDER BY codigo LIMIT 1');
  const actual = (await pedir(adm, 'GET', '/datos')).b.insumos.find((i) => i.id === id);
  const cuerpo = { codigo: actual.codigo, nombre: actual.nombre, unidad: actual.unidad, unidadInventario: actual.unidadInventario, minimo: actual.minimo,
    proveedor: actual.proveedor ?? '', activo: true, tipo: actual.tipo, presentacion: actual.presentacion ?? '', cantPresentacion: actual.contenido ?? 1,
    equivKg: actual.equivKg, manejaStock: actual.manejaStock, presentacionCodigo: actual.presentacionCodigo ?? '' };
  const r = await pedir(adm, 'PATCH', `/insumos/${id}`, { ...cuerpo, fiscalizado: true, densidad: 1.26, maximo: actual.minimo + 100 });
  assert.equal(r.s, 200, JSON.stringify(r.b));
  assert.equal(sql(`SELECT fiscalizado || '|' || densidad FROM core.insumo WHERE id = '${id}'`), 'true|1.2600');
  assert.equal((await pedir(adm, 'PATCH', `/insumos/${id}`, { ...cuerpo, densidad: 40 })).s, 422, 'densidad fuera de rango');
  await pedir(adm, 'PATCH', `/insumos/${id}`, { ...cuerpo, fiscalizado: false, densidad: null, maximo: null });
});

test('proveedor: RUC con dígito verificador e historial de compras', async () => {
  const malo = await pedir(adm, 'POST', '/proveedores', { ruc: '20123456780', razonSocial: 'Proveedor RUC malo ' + randomInt(1e6) });
  assert.equal(malo.s, 422);
  const prov = sql("SELECT id FROM core.proveedor ORDER BY codigo LIMIT 1");
  const h = await pedir(adm, 'GET', `/proveedores/${prov}/compras`);
  assert.equal(h.s, 200);
  assert.ok(Array.isArray(h.b));
});
