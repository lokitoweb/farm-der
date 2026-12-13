// node tests/correr.mjs tests/migracion.test.mjs
// Fase 6 · Migración de datos: las plantillas pasan por el mismo alta manual (validación, cifrado, duplicados y
// permisos), las fórmulas se arman por código y el saldo inicial admite varios lotes sin duplicarse.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { sql } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const pedir = (t, m, ruta, body) => fetch(B + ruta, {
  method: m, headers: { Authorization: 'Bearer ' + t, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
}).then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));
async function token(u) {
  for (let i = 0; i < 10; i++) {
    const r = await fetch(B + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: u, clave: 'dermofarm' }) });
    if (r.status !== 429) return (await r.json()).accessToken;
    await new Promise((ok) => setTimeout(ok, 7000));
  }
  throw new Error('login bloqueado');
}
const suf = String(randomInt(1e6));
let adm, ven;
before(async () => { [adm, ven] = await Promise.all(['lbermudez', 'cmedina'].map(token)); });

test('pacientes: el mismo alta manual (DNI válido, cifrado de alergias, sin duplicados)', async () => {
  const dni = String(randomInt(1e7, 1e8));
  const r = await pedir(adm, 'POST', '/migracion/pacientes', { filas: [
    { 'Tipo doc': 'DNI', 'Nro doc': dni, Nombres: 'Rosa', Apellidos: `Migrada ${suf}`, 'Fecha nacimiento': '05/03/1990', Sexo: 'Femenino', WhatsApp: '51 987 654 321',
      Alergias: 'Penicilina', 'Consentimiento datos': 'SI', 'Consentimiento WhatsApp': 'sí' },
    { 'Tipo doc': 'DNI', 'Nro doc': '123', Nombres: 'Mal', Apellidos: 'DNI' },
    { 'Tipo doc': 'DNI', 'Nro doc': dni, Nombres: 'Rosa', Apellidos: 'Repetida' },
  ] });
  assert.equal(r.s, 200, JSON.stringify(r.b));
  assert.equal(r.b.creados.length, 1);
  assert.deepEqual(r.b.errores.map((e) => e.fila), [3, 4]);
  assert.match(r.b.errores[0].motivo, /8 dígitos/);
  assert.match(r.b.errores[1].motivo, /Ya existe/);
  const p = sql(`SELECT fecha_nac::text || '|' || sexo || '|' || whatsapp || '|' || consentimiento_whatsapp || '|' || (alergias_cif <> 'Penicilina') FROM core.paciente WHERE nro_doc = '${dni}'`);
  assert.equal(p, '1990-03-05|F|51987654321|true|true', 'fecha peruana, sexo, WhatsApp limpio y alergias cifradas');
});

test('médicos y productos; sin permiso se corta en la primera fila', async () => {
  const cmp = String(randomInt(1e5, 1e6));
  const m = await pedir(adm, 'POST', '/migracion/medicos', { filas: [{ CMP: cmp, Nombres: 'Jorge', Apellidos: `Médico ${suf}`, Especialidad: 'Dermatología' }, { CMP: 'ABC', Nombres: 'X' }] });
  assert.equal(m.b.creados.length, 1);
  assert.equal(m.b.errores.length, 1);
  const cat = sql('SELECT nombre FROM core.categoria ORDER BY orden LIMIT 1');
  const p = await pedir(adm, 'POST', '/migracion/productos', { filas: [
    { Código: `MG${suf}`, Nombre: `Protector migrado ${suf}`, Categoría: cat, Precio: 'S/ 59.90', Marca: 'Marca X', 'Afectación IGV': 'Exonerado', 'Requiere receta': 'NO' },
    { Nombre: 'Sin categoría', Categoría: 'NO EXISTE', Precio: 10 },
  ] });
  assert.equal(p.b.creados.length, 1, JSON.stringify(p.b.errores));
  assert.match(p.b.errores[0].motivo, /categoría/);
  assert.equal(sql(`SELECT precio_con_igv::numeric(10,2) || '|' || afectacion_igv || '|' || marca FROM core.producto WHERE codigo = 'MG${suf}'`), '59.90|20|Marca X');
  const sinPermiso = await pedir(ven, 'POST', '/migracion/productos', { filas: [{ Nombre: 'A1 prueba', Categoría: cat, Precio: 1 }, { Nombre: 'B2 prueba', Categoría: cat, Precio: 1 }] });
  assert.equal(sinPermiso.b.creados.length, 0);
  assert.equal(sinPermiso.b.errores.length, 1, 'el primer 403 corta');
});

test('fórmulas: filas con el mismo código forman una fórmula con sus componentes', async () => {
  const ins = async (n) => (await pedir(adm, 'POST', '/insumos', { nombre: `${n} ${suf}`, tipo: 'OTRO', unidad: 'G', minimo: 0, proveedor: '' })).b.codigo;
  const [activo, base] = [await ins('Hidroquinona'), await ins('Base crema')];
  const r = await pedir(adm, 'POST', '/migracion/formulas', { filas: [
    { 'Código fórmula': 'F1', Nombre: `Despigmentante ${suf}`, Forma: 'Crema', 'Unidad total': 'G', Insumo: activo, Modo: 'PORCENTAJE', Valor: 4, Activo: 'SI' },
    { 'Código fórmula': 'F1', Insumo: base, Modo: 'c.s.p.', Activo: 'NO' },
    { 'Código fórmula': 'F2', Nombre: 'Rota', Forma: 'Crema', Insumo: 'NO-EXISTE', Modo: 'CSP' },
  ] });
  assert.equal(r.b.creados.length, 1, JSON.stringify(r.b.errores));
  assert.match(r.b.errores[0].motivo, /NO-EXISTE/);
  assert.equal(sql(`SELECT count(*) FROM core.formula_componente c JOIN core.formula_maestra f ON f.id = c.formula_id WHERE f.nombre = 'Despigmentante ${suf}'`), '2');
});

test('saldo inicial: varios lotes del mismo producto suman con costo promedio y no se duplican', async () => {
  const cat = sql('SELECT nombre FROM core.categoria ORDER BY orden LIMIT 1');
  await pedir(adm, 'POST', '/migracion/productos', { filas: [{ Código: `LT${suf}`, Nombre: `Gel lotes ${suf}`, Categoría: cat, Precio: 40 }] });
  const alm = sql("SELECT codigo FROM core.almacen WHERE tipo = 'PRODUCTOS' AND estado = 'ACTIVO' ORDER BY principal DESC LIMIT 1");
  const fila = (lote, cantidad, costo) => ({ tipo: 'PRODUCTO', codigo: `LT${suf}`, cantidad, costoUnitario: costo, lote, venceEn: '2027-12-31', almacen: alm });
  const r = await pedir(adm, 'POST', '/inventario/inicial', { filas: [fila('A1', 10, 10), fila('B2', 30, 20), fila('A1', 10, 10)] });
  assert.equal(r.b.aplicados.length, 2);
  assert.match(r.b.errores[0].motivo, /ya se cargó/);
  assert.equal(sql(`SELECT stock::numeric(10,2) || '|' || costo_unitario::numeric(10,2) FROM core.producto WHERE codigo = 'LT${suf}'`), '40.00|17.50', '(10×10 + 30×20) / 40');
  assert.equal(sql(`SELECT string_agg(lote || ':' || saldo::int, ',' ORDER BY lote) FROM core.lote_producto l JOIN core.producto p ON p.id = l.producto_id WHERE p.codigo = 'LT${suf}'`), 'A1:10,B2:30');
  const malo = await pedir(adm, 'POST', '/inventario/inicial', { filas: [{ ...fila('C3', 1, 1), almacen: 'NO-EXISTE' }] });
  assert.match(malo.b.errores[0].motivo, /almacén/);
});
