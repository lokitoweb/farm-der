// node tests/correr.mjs tests/preparaciones.test.mjs
// Fase 3 · Fórmula versionada → receta → preparación → consumo FEFO → firma del Q.F. → etiqueta (y anticipada al stock).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { sql, sqlScript } from './_sql.mjs';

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
const almIns = () => sql("SELECT core.almacen_principal('INSUMOS')");
/** Insumo con lotes en el almacén principal: [{lote, cantidad, dias}] (dias hasta el vencimiento). */
function insumo(nombre, unidad, lotes, cpp = 1) {
  const id = sql(`WITH x AS (INSERT INTO core.insumo (codigo, nombre, unidad, unidad_inventario, cpp, stock, tipo) VALUES ('P${suf}-${nombre.slice(0, 4).toUpperCase()}', '${nombre} ${suf}', '${unidad}', '${unidad}', ${cpp}, 0, 'ACTIVO') RETURNING id) SELECT id FROM x`);
  let stock = 0;
  for (const l of lotes) {
    stock += l.cantidad;
    sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,insumo_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
      VALUES ('APERTURA','INSUMO','${id}','prueba',${l.cantidad},${cpp},${l.cantidad * cpp},${stock},${stock * cpp},${cpp},'${almIns()}','${l.lote}', core.hoy_lima() + ${l.dias});`);
  }
  sql(`UPDATE core.insumo SET stock = ${stock} WHERE id = '${id}'`);
  return id;
}

let adm, prod, sup, ven, azufre, salicilico, base, frasco, productoId, formulaV1, formulaV2, recetaId, itemFormula, prepId;
before(async () => {
  [adm, prod, sup, ven] = await Promise.all(['lbermudez', 'rquispe', 'superadmin', 'cmedina'].map(token));
  azufre = insumo('Azufre', 'G', [{ lote: 'AZ-LEJOS', cantidad: 50, dias: 400 }, { lote: 'AZ-CERCA', cantidad: 0.5, dias: 60 }, { lote: 'AZ-VENCIDO', cantidad: 10, dias: -2 }]);
  salicilico = insumo('Salicilico', 'G', [{ lote: 'SA-1', cantidad: 50, dias: 500 }], 2);
  base = insumo('Locion base', 'G', [{ lote: 'BA-1', cantidad: 1000, dias: 700 }], 0.05);
  frasco = insumo('Frasco 30', 'UNIDAD', [{ lote: 'FR-1', cantidad: 100, dias: 3000 }], 0.8);
  const cat = sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  productoId = (await pedir(adm, 'POST', '/productos', { nombre: 'Loción azufrada ' + suf, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 40, tipo: 'ELABORADO' })).b.id;
  sql(`UPDATE core.agencia SET whatsapp = '51987654321' WHERE principal`);
});

const formula = (extra = {}) => ({
  nombre: 'Loción azufrada ' + suf, formaFarmaceutica: 'LOCIÓN', viaAplicacion: 'USO EXTERNO', unidadTotal: 'G', cantidadBase: 100, vigenciaMeses: 6, paoMeses: 6,
  productoId, componentes: [
    { insumoId: azufre, modo: 'PORCENTAJE', valor: 2, unidad: 'G', esActivo: true },
    { insumoId: salicilico, modo: 'PORCENTAJE', valor: 3, unidad: 'G', esActivo: true },
    { insumoId: base, modo: 'CSP', unidad: 'G' },
    { insumoId: frasco, modo: 'FIJO', valor: 1, unidad: 'UNIDAD' },
  ], ...extra,
});

test('fórmula: se valida al guardar, calcula 30 g y se versiona', async () => {
  const mala = await pedir(adm, 'POST', '/formulas', formula({ componentes: [
    { insumoId: azufre, modo: 'PORCENTAJE', valor: 60, esActivo: true }, { insumoId: salicilico, modo: 'PORCENTAJE', valor: 40, esActivo: true }, { insumoId: base, modo: 'CSP' }] }));
  assert.equal(mala.s, 422, 'sin espacio para el c.s.p.');
  const v1 = await pedir(adm, 'POST', '/formulas', formula());
  assert.equal(v1.s, 201, JSON.stringify(v1.b));
  formulaV1 = v1.b.id;
  const calc = await pedir(adm, 'POST', `/formulas/${formulaV1}/calcular`, { cantidad: 30 });
  assert.equal(calc.b.find((l) => l.insumoId === azufre).cantidad, 0.6);
  assert.equal(calc.b.find((l) => l.insumoId === base).cantidad, 28.5);
  assert.equal((await pedir(ven, 'POST', '/formulas', formula())).s, 403, 'el Cajero no edita fórmulas');
  const v2 = await pedir(adm, 'PUT', `/formulas/${formulaV1}`, formula({ instrucciones: 'Disolver el azufre en la base' }));
  assert.equal(v2.s, 200, JSON.stringify(v2.b));
  assert.equal(v2.b.version, 2);
  formulaV2 = v2.b.id;
  assert.equal(sql(`SELECT estado FROM core.formula_maestra WHERE id = '${formulaV1}'`), 'ARCHIVADA');
  assert.equal((await pedir(adm, 'PUT', `/formulas/${formulaV1}`, formula())).s, 409, 'una versión archivada no se edita');
});

test('preparación a demanda desde la receta: una por ítem y con la versión vigente', async () => {
  const pac = (await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'DNI', nroDoc: String(randomInt(1e7, 1e8 - 1)), nombres: 'Carlos', apellidos: 'Mendoza ' + suf, consentimientoDatos: true })).b.id;
  const rec = await pedir(ven, 'POST', '/recetas-medicas', { pacienteId: pac, fechaReceta: sql('SELECT core.hoy_lima()::text'), items: [
    { tipo: 'FORMULA', descripcion: 'Azufre 2% + ácido salicílico 3% loción csp 30 g', cantidad: 30, unidad: 'G', indicaciones: 'Aplicar dos veces al día en la zona afectada' }] });
  recetaId = rec.b.id;
  itemFormula = Number(sql(`SELECT id FROM core.receta_medica_item WHERE receta_id = '${recetaId}'`));
  assert.equal((await pedir(prod, 'POST', '/preparaciones', { tipo: 'DEMANDA', recetaItemId: itemFormula, formulaId: formulaV1, cantidadTotal: 30 })).s, 409, 'versión archivada');
  const p = await pedir(prod, 'POST', '/preparaciones', { tipo: 'DEMANDA', recetaItemId: itemFormula, formulaId: formulaV2, cantidadTotal: 30 });
  assert.equal(p.s, 201, JSON.stringify(p.b));
  prepId = p.b.id;
  assert.equal((await pedir(prod, 'POST', '/preparaciones', { tipo: 'DEMANDA', recetaItemId: itemFormula, formulaId: formulaV2, cantidadTotal: 30 })).s, 409, 'un ítem, una preparación');
  assert.equal((await pedir(adm, 'POST', `/recetas-medicas/${recetaId}/anular`, { motivo: 'Ya no la quiere' })).s, 409, 'receta con preparación activa no se anula');
  assert.equal(sql(`SELECT cantidad_teorica FROM core.orden_preparacion_consumo WHERE orden_id = '${prepId}' AND insumo_id = '${azufre}'`), '0.600000');
});

test('consumo: FEFO sin vencidos, tolerancia con justificación y FV limitado por el lote que vence primero', async () => {
  assert.equal((await pedir(prod, 'POST', `/preparaciones/${prepId}/consumo`, { lineas: [] })).s, 422);
  assert.equal((await pedir(prod, 'POST', `/preparaciones/${prepId}/iniciar`, {})).s, 200);
  const det = (await pedir(prod, 'GET', `/preparaciones/${prepId}`)).b;
  const lineas = (f = (l) => l.teorica) => det.consumo.map((l) => ({ consumoId: l.id, cantidadReal: f(l) }));
  const excede = await pedir(prod, 'POST', `/preparaciones/${prepId}/consumo`, { lineas: lineas((l) => (l.insumoId === azufre ? 0.9 : l.teorica)) });
  assert.equal(excede.s, 422, 'más de 10 % sin justificar');
  const ok = await pedir(prod, 'POST', `/preparaciones/${prepId}/consumo`, { lineas: lineas() });
  assert.equal(ok.s, 200, JSON.stringify(ok.b));
  assert.equal(ok.b.vencimientoPorLote, true, 'el lote AZ-CERCA vence antes que FF + 6 meses');
  assert.equal(sql(`SELECT fecha_vencimiento - core.hoy_lima() FROM core.orden_preparacion WHERE id = '${prepId}'`), '60');
  assert.equal(sql(`SELECT saldo FROM core.lote_insumo WHERE insumo_id = '${azufre}' AND lote = 'AZ-CERCA'`), '0.000000', 'primero el que vence antes');
  assert.equal(sql(`SELECT saldo FROM core.lote_insumo WHERE insumo_id = '${azufre}' AND lote = 'AZ-VENCIDO'`), '10.000000', 'el vencido no se usa');
  assert.equal(sql(`SELECT stock FROM core.insumo WHERE id = '${frasco}'`), '99.000000', 'descuenta el envase');
  const lotes = JSON.parse(sql(`SELECT lotes FROM core.orden_preparacion_consumo WHERE orden_id = '${prepId}' AND insumo_id = '${azufre}'`));
  assert.deepEqual(lotes.map((l) => l.lote), ['AZ-CERCA', 'AZ-LEJOS'], 'trazabilidad de lotes');
  assert.ok(Number(sql(`SELECT costo_total FROM core.orden_preparacion WHERE id = '${prepId}'`)) > 0);
  const previa = await pedir(prod, 'GET', `/preparaciones/${prepId}/etiqueta`);
  assert.equal(previa.s, 200, 'se ve antes de la firma');
  assert.equal(previa.b.porAprobar, true);
  const detalle = (await pedir(prod, 'GET', `/preparaciones/${prepId}`)).b.consumo;
  assert.equal(detalle.find((x) => x.insumoId === azufre).porcentaje, 2, 'el detalle dice el % de la receta, no solo gramos');
  assert.equal(detalle.find((x) => x.modo === 'CSP').porcentaje, null);
  assert.equal(previa.b.qf, 'POR APROBAR', 'no lleva el nombre de un químico que no firmó');
  assert.equal((await pedir(prod, 'POST', `/preparaciones/${prepId}/etiqueta/impresiones`, { copias: 1 })).s, 409, 'sin firma del Q.F. no se imprime');
  assert.equal((await pedir(prod, 'POST', `/preparaciones/${prepId}/anular`, { motivo: 'Ya consumida' })).s, 409, 'con consumo no se anula');
});

test('firma del Q.F.: permiso, su propia clave y checklist conforme', async () => {
  const check = { aspecto: true, color: true, olor: true, homogeneidad: true, envase: true, rotulado: true };
  assert.equal((await pedir(prod, 'POST', `/preparaciones/${prepId}/verificar`, { clave: 'dermofarm', aprobado: true, checklist: check })).s, 403, 'Producción no firma');
  const mala = await pedir(sup, 'POST', `/preparaciones/${prepId}/verificar`, { clave: 'otra-clave', aprobado: true, checklist: check });
  assert.equal(mala.s, 403);
  assert.equal(mala.b.codigo, 'FIRMA_INVALIDA');
  assert.equal((await pedir(sup, 'POST', `/preparaciones/${prepId}/verificar`, { clave: 'dermofarm', aprobado: true, checklist: { ...check, olor: false } })).s, 422);
  const ok = await pedir(sup, 'POST', `/preparaciones/${prepId}/verificar`, { clave: 'dermofarm', aprobado: true, checklist: check });
  assert.equal(ok.s, 200, JSON.stringify(ok.b));
  assert.equal(sql(`SELECT estado FROM core.orden_preparacion WHERE id = '${prepId}'`), 'VERIFICADA');
});

test('etiqueta 80 × 45: campos del informe, QR de WhatsApp y reimpresión auditada', async () => {
  const e = await pedir(prod, 'GET', `/preparaciones/${prepId}/etiqueta`);
  assert.equal(e.s, 200, JSON.stringify(e.b));
  assert.equal(e.b.composicion, `AZUFRE ${suf} 2% + SALICILICO ${suf} 3%`);
  assert.equal(e.b.titulo, 'LOCIÓN csp 30g');
  assert.equal(e.b.via, 'USO EXTERNO');
  assert.match(e.b.paciente, /Carlos Mendoza/);
  // La muestra del cliente lleva el teléfono; se puede ocultar en Parámetros.
  sql("UPDATE core.parametro SET valor = 'false' WHERE clave = 'etiqueta_mostrar_telefono'");
  assert.equal((await pedir(prod, 'GET', `/preparaciones/${prepId}/etiqueta`)).b.telefono, '');
  sql("UPDATE core.parametro SET valor = 'true' WHERE clave = 'etiqueta_mostrar_telefono'");
  assert.match(e.b.enlaceWhatsapp, /^https:\/\/wa\.me\/51987654321\?text=Consulta%20sobre%20RP%20\d{6}$/);
  assert.match(e.b.rp, /^\d{6}$/, "RP con 6 dígitos");
  assert.equal(e.b.qrMm, 12.375, "QR a 3/4: 33 cuadritos de 3 puntos exactos");
  assert.equal(e.b.medicoNombres, '', 'la receta no tiene médico');
  sql(`WITH m AS (INSERT INTO core.medico (cmp, nombres, apellidos) VALUES ((SELECT (coalesce(max(cmp::int), 100000) % 9000000 + 1)::text FROM core.medico), 'Rosa', 'Etiqueta ${suf}') RETURNING id) UPDATE core.receta_medica SET medico_id = (SELECT id FROM m) WHERE id = '${recetaId}'`);
  const conMedico = (await pedir(prod, 'GET', `/preparaciones/${prepId}/etiqueta`)).b;
  assert.deepEqual([conMedico.medicoNombres, conMedico.medicoApellidos], ['Rosa', `Etiqueta ${suf}`], 'la etiqueta trae al médico de la receta');
  assert.ok(e.b.qr.startsWith('data:image/png;base64,'));
  assert.equal(e.b.pao, '6M');
  assert.match(e.b.qf, /^Q\.F\. /);
  assert.deepEqual(e.b.tamano, { anchoMm: 80, altoMm: 45 });
  assert.equal((await pedir(prod, 'POST', `/preparaciones/${prepId}/etiqueta/impresiones`, { copias: 1 })).s, 201, 'primera impresión');
  assert.equal((await pedir(prod, 'POST', `/preparaciones/${prepId}/etiqueta/impresiones`, { copias: 1 })).s, 403, 'reimprimir requiere permiso');
  assert.equal((await pedir(adm, 'POST', `/preparaciones/${prepId}/etiqueta/impresiones`, { copias: 1, motivo: 'Se manchó la etiqueta' })).s, 201);
  assert.equal(sql(`SELECT count(*) FROM core.etiqueta_impresion WHERE orden_id = '${prepId}'`), '2');
});

test('producción anticipada: al firmarla el lote entra al stock vendible con su FF y FV', async () => {
  const stockAntes = Number(sql(`SELECT stock FROM core.producto WHERE id = '${productoId}'`));
  const p = await pedir(prod, 'POST', '/preparaciones', { tipo: 'ANTICIPADA', formulaId: formulaV2, cantidadTotal: 30, unidades: 3 });
  assert.equal(p.s, 201, JSON.stringify(p.b));
  assert.equal(sql(`SELECT cantidad_teorica FROM core.orden_preparacion_consumo WHERE orden_id = '${p.b.id}' AND insumo_id = '${frasco}'`), '3.000000', 'un envase por unidad');
  await pedir(prod, 'POST', `/preparaciones/${p.b.id}/iniciar`, {});
  const det = (await pedir(prod, 'GET', `/preparaciones/${p.b.id}`)).b;
  assert.equal((await pedir(prod, 'POST', `/preparaciones/${p.b.id}/consumo`, { lineas: det.consumo.map((l) => ({ consumoId: l.id, cantidadReal: l.teorica })) })).s, 200);
  const check = { aspecto: true, envase: true, rotulado: true };
  assert.equal((await pedir(sup, 'POST', `/preparaciones/${p.b.id}/verificar`, { clave: 'dermofarm', aprobado: true, checklist: check })).s, 200);
  assert.equal(Number(sql(`SELECT stock FROM core.producto WHERE id = '${productoId}'`)), stockAntes + 3);
  assert.equal(sql(`SELECT lote FROM core.lote_producto WHERE producto_id = '${productoId}' ORDER BY id DESC LIMIT 1`), p.b.codigo, 'el lote es el código de la preparación');
  // Una pendiente sí se anula.
  const otra = await pedir(prod, 'POST', '/preparaciones', { tipo: 'ANTICIPADA', formulaId: formulaV2, cantidadTotal: 30 });
  assert.equal((await pedir(prod, 'POST', `/preparaciones/${otra.b.id}/anular`, { motivo: 'Se programó dos veces' })).s, 200);
});
