// node tests/correr.mjs tests/preparacion-magistral.test.mjs
// Preparación al paso (pedido del ingeniero): envase + 1 a 4 sustancias con % + base c.s.p. con cantidad y precio,
// sin fórmula maestra previa; sustancias/bases/envases sin stock; etiqueta «LOCIÓN csp 30g / AZUFRE 2% + …»;
// precio de la base al POS; y la carga del catálogo del ingeniero (productos + insumos) desde su hoja.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { sql } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const pedir = (t, m, ruta, body) => fetch(B + ruta, {
  method: m, headers: { ...(t ? { Authorization: 'Bearer ' + t } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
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
const check = { aspecto: true, color: true, olor: true, homogeneidad: true, envase: true, rotulado: true };

let adm, prod, sup, ven, azufre, salicilico, locion, tubo, recetaId, item;
const insumo = async (nombre, tipo, extra = {}) => {
  const r = await pedir(adm, 'POST', '/insumos', { codigo: `MG${suf}${tipo.slice(0, 2)}${nombre.length}`, nombre: nombre.includes(suf) ? nombre : `${nombre} ${suf}`, tipo, unidad: tipo === 'ENVASE' ? 'UNIDAD' : 'G',
    minimo: 0, proveedor: '', activo: true, manejaStock: false, requiereLote: false, ...extra });
  assert.equal(r.s, 201, JSON.stringify(r.b));
  return r.b.id;
};

before(async () => {
  [adm, prod, sup, ven] = await Promise.all(['lbermudez', 'rquispe', 'superadmin', 'cmedina'].map(token));
  sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`);
  sql(`UPDATE core.configuracion SET valor = valor || '{"proveedor":"SIMULADO"}' WHERE clave IN ('facturacion','consultas')`);
  // Como el Excel del ingeniero: nada maneja stock; la base trae precio y vía.
  azufre = await insumo('Azufre', 'ACTIVO');
  salicilico = await insumo('Acido salicilico', 'ACTIVO');
  locion = await insumo(`Locion ${suf} csp`, 'BASE', { precioVenta: 56, viaAplicacion: 'USO EXTERNO' });
  tubo = await insumo('Tubo de Aluminio 22 D', 'ENVASE');
  const pac = (await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'DNI', nroDoc: String(randomInt(1e7, 1e8 - 1)), nombres: 'Carlos', apellidos: 'Mendoza ' + suf, consentimientoDatos: true })).b.id;
  const rec = await pedir(ven, 'POST', '/recetas-medicas', { pacienteId: pac, fechaReceta: sql('SELECT core.hoy_lima()::text'), items: [
    { tipo: 'FORMULA', descripcion: 'Azufre 2% + ácido salicílico 3% loción csp 30 g', cantidad: 30, unidad: 'G', indicaciones: 'Aplicar dos veces al día' }] });
  assert.equal(rec.s, 201, JSON.stringify(rec.b));
  recetaId = rec.b.id;
  item = Number(sql(`SELECT id FROM core.receta_medica_item WHERE receta_id = '${recetaId}'`));
});
after(() => { sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`); });

const comp = (extra = {}) => ({ envaseId: tubo, sustancias: [{ insumoId: azufre, porcentaje: 2 }, { insumoId: salicilico, porcentaje: 3 }], baseId: locion, cantidad: 30, unidad: 'G', ...extra });

test('validaciones: hasta 4 sustancias, la base debe ser base, sin repetir', async () => {
  const cinco = Array.from({ length: 5 }, () => ({ insumoId: azufre, porcentaje: 1 }));
  assert.equal((await pedir(prod, 'POST', '/preparaciones', { tipo: 'DEMANDA', recetaItemId: item, composicion: comp({ sustancias: cinco }) })).s, 422, 'más de 4');
  assert.equal((await pedir(prod, 'POST', '/preparaciones', { tipo: 'DEMANDA', recetaItemId: item, composicion: comp({ baseId: azufre }) })).b.codigo, 'NO_ES_BASE');
  assert.equal((await pedir(prod, 'POST', '/preparaciones', { tipo: 'DEMANDA', recetaItemId: item, composicion: comp({ sustancias: [{ insumoId: locion, porcentaje: 2 }] }) })).b.codigo, 'NO_ES_SUSTANCIA');
  assert.equal((await pedir(prod, 'POST', '/preparaciones', { tipo: 'DEMANDA', recetaItemId: item, composicion: comp({ sustancias: [{ insumoId: azufre, porcentaje: 2 }, { insumoId: azufre, porcentaje: 3 }] }) })).s, 422, 'repetida');
});

test('al paso: receta → composición → consumo sin stock → firma → etiqueta como el ejemplo → venta con el precio de la base', async () => {
  const p = await pedir(prod, 'POST', '/preparaciones', { tipo: 'DEMANDA', recetaItemId: item, composicion: comp() });
  assert.equal(p.s, 201, JSON.stringify(p.b));
  const id = p.b.id;
  const det = (await pedir(prod, 'GET', `/preparaciones/${id}`)).b;
  assert.equal(det.magistral, true);
  assert.equal(det.precio, 56, 'el precio sale de la base');
  assert.equal(det.formula, `LOCION ${suf} csp 30g · AZUFRE ${suf} 2% + ACIDO SALICILICO ${suf} 3%`);
  assert.equal(det.consumo.find((c) => c.insumoId === azufre).teorica, 0.6);
  assert.equal(det.consumo.find((c) => c.insumoId === locion).teorica, 28.5, 'c.s.p.');
  assert.equal(det.consumo.find((c) => c.insumoId === tubo).teorica, 1, 'un envase');
  // No ensucia el listado de fórmulas maestras.
  assert.ok(!(await pedir(prod, 'GET', '/formulas')).b.some((f) => f.nombre === det.formula));

  assert.equal((await pedir(prod, 'POST', `/preparaciones/${id}/iniciar`, {})).s, 200);
  const ok = await pedir(prod, 'POST', `/preparaciones/${id}/consumo`, { lineas: det.consumo.map((l) => ({ consumoId: l.id, cantidadReal: l.teorica })) });
  assert.equal(ok.s, 200, `sin stock no se traba: ${JSON.stringify(ok.b)}`);
  assert.equal(sql(`SELECT count(*) FROM core.movimiento_inventario WHERE documento = '${det.codigo}'`), '0', 'sin kárdex para insumos que no manejan stock');
  assert.equal(sql(`SELECT fecha_vencimiento - fecha_elaboracion > 170 FROM core.orden_preparacion WHERE id = '${id}'`), 't', 'FV = FF + 6 meses');
  assert.equal((await pedir(sup, 'POST', `/preparaciones/${id}/verificar`, { clave: 'dermofarm', aprobado: true, checklist: check })).s, 200);

  const et = (await pedir(prod, 'GET', `/preparaciones/${id}/etiqueta`)).b;
  assert.equal(et.titulo, `LOCION ${suf} csp 30g`, 'la base, grande');
  assert.equal(et.composicion, `AZUFRE ${suf} 2% + ACIDO SALICILICO ${suf} 3%`, 'las sustancias, corridas; sin el envase');
  assert.equal(et.via, 'APLICACIÓN: USO EXTERNO');
  assert.equal(et.pao, '6M');

  const pos = (await pedir(ven, 'GET', `/pos/preparaciones?pacienteId=${det.pacienteId}`)).b.find((x) => x.id === id);
  assert.equal(Number(pos.precioOrden), 56);
  assert.equal((await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0 })).s, 201);
  const v = await pedir(ven, 'POST', '/pos/ventas', { comprobante: 'BOLETA', recetaId, lineas: [{ preparacionId: id, cantidad: 1 }], pagos: [{ medio: 'EFECTIVO', monto: 56 }] });
  assert.equal(v.s, 201, JSON.stringify(v.b));
  const linea = sql(`SELECT producto || ' | ' || precio_con_igv::numeric(10,2) FROM core.venta_detalle WHERE orden_preparacion_id = '${id}'`);
  assert.match(linea, new RegExp(`^LOCION ${suf} csp 30g · AZUFRE .* 3% \\(PRE-\\d+\\) \\| 56\\.00$`), 'la boleta dice la base y su composición');
});

test('catálogo del ingeniero: productos terminados a Productos; sustancia, base y envase a Insumos; repetidos se informan', async () => {
  const fila = (codigo, producto, precio, aplicacion, tipo, stock) => ({ CODIGO: codigo, PRODUCTO: producto, PRECIO: precio, PESO: 0, 'APLICACIÓN': aplicacion, 'TIPO INSUMO': tipo, 'maneja sotck': stock });
  const r = await pedir(adm, 'POST', '/migracion/catalogo', { filas: [
    fila(`9${suf}1`, `SENSIBIO GEL ${suf}`, 85, '', 'PRODUCTOS TERMINADOS', 'si'),
    fila(`9${suf}2`, `Urea ${suf}`, 0, '', 'SUSTANCIA', 'no'),
    fila(`9${suf}3`, `Gel csp ${suf}`, 30, 'USO INTERNO', 'BASE', 'no'),
    fila(`9${suf}4`, `Gotero 60ml ${suf}`, 0, 'USO EXTERNO', 'ENVASE', 'no'),
    fila(`9${suf}5`, `urea ${suf}`, 0, '', 'SUSTANCIA', 'no'),
    fila(`9${suf}6`, `Raro ${suf}`, 0, '', 'OTRA COSA', 'no'),
  ] });
  assert.equal(r.s, 200, JSON.stringify(r.b));
  assert.equal(r.b.creados.length, 4, JSON.stringify(r.b.errores));
  assert.deepEqual(r.b.errores.map((e) => e.fila), [6, 7], 'el repetido y el tipo desconocido');
  assert.equal(sql(`SELECT tipo || ' ' || precio_con_igv::numeric(10,2) || ' ' || categoria_id FROM core.producto WHERE codigo = '9${suf}1'`), 'TERMINADO 85.00 POR_CLASIFICAR');
  assert.equal(sql(`SELECT tipo || ' ' || maneja_stock FROM core.insumo WHERE codigo = '9${suf}2'`), 'ACTIVO false');
  assert.equal(sql(`SELECT tipo || ' ' || precio_venta || ' ' || via_aplicacion FROM core.insumo WHERE codigo = '9${suf}3'`), 'BASE 30.00 USO INTERNO');
  assert.equal(sql(`SELECT tipo || ' ' || unidad FROM core.insumo WHERE codigo = '9${suf}4'`), 'ENVASE UNIDAD');
});
