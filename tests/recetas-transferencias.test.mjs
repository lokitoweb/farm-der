// node tests/correr.mjs tests/recetas-transferencias.test.mjs
// Fase 2 · Recetas médicas (consentimiento, preparación decidida por el servidor, diagnóstico cifrado, archivos
// privados, repetir, anular) y transferencias entre agencias (FEFO por almacén, tránsito, recepción con diferencias).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { sql, sqlScript } from './_sql.mjs';

const B = process.env.API ?? 'http://127.0.0.1:3021/api/v1';
const pedir = (t, m, ruta, body) => fetch(B + ruta, {
  method: m, headers: { ...(t ? { Authorization: 'Bearer ' + t } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}).then(async (r) => ({ s: r.status, h: r.headers, b: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.arrayBuffer() }));
async function entrar(u, extra = {}) {
  for (let i = 0; i < 10; i++) {
    const r = await pedir(null, 'POST', '/auth/login', { usuario: u, clave: 'dermofarm', ...extra });
    if (r.s !== 429) return r.b;
    await new Promise((ok) => setTimeout(ok, 7000));
  }
  throw new Error('login bloqueado');
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAABJRU5ErkJggg==';
const hoy = () => sql('SELECT core.hoy_lima()::text');
const suf = String(randomInt(1e6));

let adm, ven, pacienteId, medicoId, terminadoId, elaboradoId;
before(async () => {
  adm = (await entrar('lbermudez')).accessToken;
  ven = (await entrar('cmedina')).accessToken;
  const p = await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'DNI', nroDoc: String(randomInt(1e7, 1e8 - 1)), nombres: 'Paciente', apellidos: 'Receta ' + suf, consentimientoDatos: true });
  pacienteId = p.b.id;
  medicoId = (await pedir(ven, 'POST', '/medicos', { cmp: String(randomInt(1e5, 1e6 - 1)), nombres: 'Médico', apellidos: 'Receta ' + suf })).b.id;
  const cat = sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  terminadoId = (await pedir(adm, 'POST', '/productos', { nombre: 'Crema terminada ' + suf, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 30, tipo: 'TERMINADO' })).b.id;
  elaboradoId = (await pedir(adm, 'POST', '/productos', { nombre: 'Loción elaborada ' + suf, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 45, tipo: 'ELABORADO' })).b.id;
});

const recetaBase = () => ({
  pacienteId, medicoId, fechaReceta: hoy(), diagnostico: 'Acné vulgar', observaciones: 'Control en 30 días',
  items: [
    { tipo: 'PRODUCTO', productoId: terminadoId, cantidad: 1, indicaciones: 'Noche' },
    { tipo: 'PRODUCTO', productoId: elaboradoId, cantidad: 2 },
    { tipo: 'FORMULA', descripcion: 'Azufre 2% + ácido salicílico 3% loción csp 30 g', cantidad: 30, unidad: 'G', indicaciones: 'Aplicar dos veces al día' },
  ],
});

test('receta: sin consentimiento del paciente no se registra', async () => {
  const sinCons = (await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'SIN_DOC', nombres: 'Sin consentimiento ' + suf })).b.id;
  const r = await pedir(ven, 'POST', '/recetas-medicas', { ...recetaBase(), pacienteId: sinCons });
  assert.equal(r.s, 409);
  assert.equal(r.b.codigo, 'SIN_CONSENTIMIENTO');
});

test('receta: el servidor decide qué requiere preparación, cifra el diagnóstico y calcula la vigencia', async () => {
  const r = await pedir(ven, 'POST', '/recetas-medicas', recetaBase());
  assert.equal(r.s, 201, JSON.stringify(r.b));
  assert.match(r.b.codigo, /^RM-\d{6}$/);
  const flags = sql(`SELECT string_agg(requiere_preparacion::text, ',' ORDER BY orden) FROM core.receta_medica_item WHERE receta_id = '${r.b.id}'`);
  assert.equal(flags, 'false,true,true', 'terminado no, elaborado sí, fórmula sí');
  const diag = sql(`SELECT diagnostico_cif FROM core.receta_medica WHERE id = '${r.b.id}'`);
  assert.ok(diag.startsWith('enc:v1:') && !diag.includes('Acné'));
  assert.equal(sql(`SELECT vigente_hasta - fecha_receta FROM core.receta_medica WHERE id = '${r.b.id}'`), '30');
  const det = await pedir(ven, 'GET', `/recetas-medicas/${r.b.id}`);
  assert.equal(det.b.diagnostico, 'Acné vulgar');
  assert.equal(det.b.items.length, 3);
  assert.equal(sql(`SELECT count(*) FROM core.paciente_acceso WHERE paciente_id = '${pacienteId}' AND accion IN ('REGISTRAR_RECETA','VER_RECETA')`), '2');
});

test('receta: validaciones de fecha, médico e ítems', async () => {
  const manana = sql("SELECT (core.hoy_lima() + 2)::text");
  assert.equal((await pedir(ven, 'POST', '/recetas-medicas', { ...recetaBase(), fechaReceta: manana })).s, 422, 'fecha futura');
  assert.equal((await pedir(ven, 'POST', '/recetas-medicas', { ...recetaBase(), medicoId: null })).s, 422, 'diagnóstico sin médico');
  assert.equal((await pedir(ven, 'POST', '/recetas-medicas', { ...recetaBase(), items: [] })).s, 422, 'sin ítems');
  assert.equal((await pedir(ven, 'POST', '/recetas-medicas', { ...recetaBase(), items: [{ tipo: 'FORMULA', descripcion: '', cantidad: 1 }] })).s, 422, 'fórmula sin descripción');
  const jr = (await entrar('jramos')).accessToken;
  assert.equal((await pedir(jr, 'GET', '/recetas-medicas')).s, 403, 'Almacén no ve recetas');
});

test('historial y repetir receta: la nueva copia los ítems y recuerda su origen', async () => {
  const h = await pedir(ven, 'GET', `/pacientes/${pacienteId}/recetas`);
  assert.equal(h.s, 200);
  assert.ok(h.b.length >= 1);
  const ultima = h.b[0];
  const rep = await pedir(ven, 'GET', `/recetas-medicas/${ultima.id}/repetir`);
  assert.equal(rep.s, 200);
  assert.equal(rep.b.fechaReceta, hoy());
  assert.equal(rep.b.items.length, 3);
  const nueva = await pedir(ven, 'POST', '/recetas-medicas', {
    pacienteId: rep.b.pacienteId, medicoId: rep.b.medicoId, fechaReceta: rep.b.fechaReceta, diagnostico: rep.b.diagnostico,
    recetaOrigenId: rep.b.recetaOrigenId, items: rep.b.items.map(({ requierePreparacion: _r, producto: _p, ...i }) => i),
  });
  assert.equal(nueva.s, 201, JSON.stringify(nueva.b));
  assert.equal((await pedir(ven, 'GET', `/recetas-medicas/${nueva.b.id}`)).b.repiteDe, ultima.codigo);
  assert.equal((await pedir(ven, 'GET', `/pacientes/${pacienteId}/recetas`)).b[0].id, nueva.b.id, 'la más reciente primero');
});

test('archivos de la receta: privados, validados por contenido y su lectura queda registrada', async () => {
  const r = await pedir(ven, 'POST', '/recetas-medicas', recetaBase());
  const sub = await pedir(ven, 'POST', `/recetas-medicas/${r.b.id}/archivos`, { archivo: PNG, nombre: 'receta.png' });
  assert.equal(sub.s, 201, JSON.stringify(sub.b));
  assert.equal((await pedir(ven, 'POST', `/recetas-medicas/${r.b.id}/archivos`, { archivo: 'data:text/plain;base64,' + Buffer.from('hola mundo, no soy imagen').toString('base64') })).s, 415);
  const baj = await pedir(ven, 'GET', `/recetas-medicas/${r.b.id}/archivos/${sub.b.id}`);
  assert.equal(baj.s, 200);
  assert.equal(baj.h.get('content-type'), 'image/png');
  assert.match(baj.h.get('cache-control'), /no-store/);
  assert.equal((await pedir(null, 'GET', `/archivos/${sub.b.id}`)).s, 404, 'no se sirve por la ruta pública');
  assert.ok(Number(sql(`SELECT count(*) FROM core.paciente_acceso WHERE paciente_id = '${pacienteId}' AND accion = 'VER_ARCHIVO'`)) >= 1);
});

test('anular receta: con permiso y motivo, una sola vez', async () => {
  const r = await pedir(ven, 'POST', '/recetas-medicas', recetaBase());
  assert.equal((await pedir(ven, 'POST', `/recetas-medicas/${r.b.id}/anular`, { motivo: 'Error de registro' })).s, 403, 'el Cajero no anula');
  assert.equal((await pedir(adm, 'POST', `/recetas-medicas/${r.b.id}/anular`, { motivo: 'x' })).s, 422);
  assert.equal((await pedir(adm, 'POST', `/recetas-medicas/${r.b.id}/anular`, { motivo: 'Paciente trajo otra receta' })).s, 200);
  assert.equal((await pedir(adm, 'POST', `/recetas-medicas/${r.b.id}/anular`, { motivo: 'Paciente trajo otra receta' })).s, 409);
});

/* ---------------------------------------------------------------- transferencias */
let agencia2, almOrigen, almDestino, insumoId;
const jramosId = () => sql("SELECT id FROM core.usuario WHERE usuario = 'jramos'");
const lote = (alm, l) => Number(sql(`SELECT coalesce(sum(saldo),0) FROM core.lote_insumo WHERE insumo_id = '${insumoId}' AND almacen_id = '${alm}' AND lote = '${l}'`));
const stockAlm = (alm) => Number(sql(`SELECT coalesce(sum(cantidad),0) FROM core.v_stock_almacen WHERE item_id = '${insumoId}' AND almacen_id = '${alm}'`));
const stockGlobal = () => Number(sql(`SELECT stock FROM core.insumo WHERE id = '${insumoId}'`));

after(() => {
  if (!agencia2) return;
  const principal = sql('SELECT id FROM core.agencia WHERE principal');
  sqlScript(`DELETE FROM core.usuario_agencia WHERE agencia_id = '${agencia2}';
    UPDATE core.usuario_agencia SET principal = true WHERE usuario_id = '${jramosId()}' AND agencia_id = '${principal}';
    UPDATE core.agencia SET estado = 'INACTIVA' WHERE id = '${agencia2}';`);
});

test('transferencia: el envío toma lotes FEFO del origen, nunca vencidos, y deja la mercadería en tránsito', async () => {
  const codigo = 'T' + suf.slice(-5);
  agencia2 = (await pedir(adm, 'POST', '/agencias', { codigo, nombre: 'Agencia transferencias ' + suf, codigoSunat: '0003' })).b.id;
  almOrigen = sql("SELECT core.almacen_principal('INSUMOS')");
  almDestino = sql(`SELECT id FROM core.almacen WHERE agencia_id = '${agencia2}' AND tipo = 'INSUMOS'`);
  insumoId = sql(`WITH x AS (INSERT INTO core.insumo (codigo, nombre, unidad, unidad_inventario, cpp, stock) VALUES ('TRF-${suf}', 'Insumo transferencia ${suf}', 'G', 'G', 2, 0) RETURNING id) SELECT id FROM x`);
  // Tres lotes en el origen: uno vence pronto, otro después y otro ya vencido.
  sqlScript(`
    INSERT INTO core.movimiento_inventario (tipo,item_tipo,insumo_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
    VALUES ('APERTURA','INSUMO','${insumoId}','prueba',10,2,20,10,20,2,'${almOrigen}','L-LEJOS', core.hoy_lima() + 200),
           ('APERTURA','INSUMO','${insumoId}','prueba',5,2,10,15,30,2,'${almOrigen}','L-CERCA', core.hoy_lima() + 20),
           ('APERTURA','INSUMO','${insumoId}','prueba',100,2,200,115,230,2,'${almOrigen}','L-VENCIDO', core.hoy_lima() - 1);
    UPDATE core.insumo SET stock = 115 WHERE id = '${insumoId}';`);

  const excede = await pedir(adm, 'POST', '/transferencias', { origenAlmacenId: almOrigen, destinoAlmacenId: almDestino, items: [{ itemId: insumoId, cantidad: 16 }] });
  assert.equal(excede.s, 409, 'el lote vencido no cuenta como disponible');

  const env = await pedir(adm, 'POST', '/transferencias', { origenAlmacenId: almOrigen, destinoAlmacenId: almDestino, guia: 'GI-001', items: [{ itemId: insumoId, cantidad: 8 }] });
  assert.equal(env.s, 201, JSON.stringify(env.b));
  assert.match(env.b.codigo, /^TRF-\d{6}$/);
  assert.equal(lote(almOrigen, 'L-CERCA'), 0, 'primero sale el que vence antes');
  assert.equal(lote(almOrigen, 'L-LEJOS'), 7);
  assert.equal(lote(almOrigen, 'L-VENCIDO'), 100, 'el vencido no viaja');
  assert.equal(stockGlobal(), 107, 'en tránsito no está disponible en ninguna agencia');
  const det = await pedir(adm, 'GET', `/transferencias/${env.b.id}`);
  assert.deepEqual(det.b.lineas.map((l) => [l.lote, l.enviada]), [['L-CERCA', 5], ['L-LEJOS', 3]]);
  globalThis.trfId = env.b.id;
});

test('transferencia: solo recibe la agencia de destino; las diferencias exigen observación', async () => {
  const id = globalThis.trfId;
  const enPrincipal = (await entrar('jramos')).accessToken;
  const det = (await pedir(adm, 'GET', `/transferencias/${id}`)).b;
  const lineas = det.lineas.map((l) => ({ detalleId: l.id, cantidadRecibida: l.enviada }));
  assert.equal((await pedir(enPrincipal, 'POST', `/transferencias/${id}/recibir`, { lineas })).s, 403, 'desde otra agencia no se recibe');

  const principal = sql('SELECT id FROM core.agencia WHERE principal');
  assert.equal((await pedir(adm, 'PUT', `/usuarios/${jramosId()}/agencias`, { asignaciones: [
    { agenciaId: principal, rolId: 'ALMACEN', principal: true }, { agenciaId: agencia2, rolId: 'ALMACEN' }] })).s, 200);
  const enDestino = (await entrar('jramos', { agencia: agencia2 })).accessToken;
  const conFalta = det.lineas.map((l) => ({ detalleId: l.id, cantidadRecibida: l.lote === 'L-LEJOS' ? 2 : l.enviada }));
  assert.equal((await pedir(enDestino, 'POST', `/transferencias/${id}/recibir`, { lineas: conFalta })).s, 422, 'sin observación');
  const ok = await pedir(enDestino, 'POST', `/transferencias/${id}/recibir`, { lineas: conFalta, observacion: 'Llegó un frasco roto' });
  assert.equal(ok.s, 200, JSON.stringify(ok.b));
  assert.equal(ok.b.conDiferencias, true);
  assert.equal(stockAlm(almDestino), 7, 'en el destino entra lo recibido');
  assert.equal(lote(almDestino, 'L-CERCA'), 5, 'con el mismo lote');
  assert.equal(sql(`SELECT vence_en - core.hoy_lima() FROM core.lote_insumo WHERE insumo_id = '${insumoId}' AND almacen_id = '${almDestino}' AND lote = 'L-CERCA'`), '20', 'y el mismo vencimiento');
  assert.equal(stockGlobal(), 114);
  assert.equal((await pedir(enDestino, 'POST', `/transferencias/${id}/recibir`, { lineas: conFalta, observacion: 'otra vez' })).s, 409, 'no se recibe dos veces');
  const kardex = sql(`SELECT string_agg(DISTINCT tipo, ',') FROM core.movimiento_inventario WHERE insumo_id = '${insumoId}' AND tipo LIKE 'TRANSFERENCIA%'`);
  assert.equal(kardex, 'TRANSFERENCIA_INGRESO,TRANSFERENCIA_SALIDA');
});

test('transferencia: anular un envío en tránsito devuelve los lotes al origen', async () => {
  const antes = lote(almOrigen, 'L-LEJOS');
  const env = await pedir(adm, 'POST', '/transferencias', { origenAlmacenId: almOrigen, destinoAlmacenId: almDestino, items: [{ itemId: insumoId, cantidad: 4 }] });
  assert.equal(env.s, 201);
  assert.equal(lote(almOrigen, 'L-LEJOS'), antes - 4);
  assert.equal((await pedir(adm, 'POST', `/transferencias/${env.b.id}/anular`, { motivo: 'Se envió por error' })).s, 200);
  assert.equal(lote(almOrigen, 'L-LEJOS'), antes, 'vuelve el mismo lote');
  assert.equal((await pedir(adm, 'POST', `/transferencias/${globalThis.trfId}/anular`, { motivo: 'ya fue recibida' })).s, 409);
  const ven2 = (await entrar('cmedina')).accessToken;
  assert.equal((await pedir(ven2, 'POST', '/transferencias', { origenAlmacenId: almOrigen, destinoAlmacenId: almDestino, items: [{ itemId: insumoId, cantidad: 1 }] })).s, 403);
});
