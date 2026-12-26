// node tests/correr.mjs tests/revision-seguridad.test.mjs
// Fase 6 · Cada hallazgo de la revisión de seguridad de ventas y gestión, con su prueba: médico solo desde la
// receta, producto con receta según lo recetado, precio libre no bajo el costo, comprobantes y reportes por
// agencia, envío a SUNAT con candado, doble control de incentivos y consentimiento de WhatsApp.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { sql, sqlScript } from './_sql.mjs';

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
const uno = (consulta) => sql(consulta).split('\n')[0];
let ven, adm, sup, ger, principal, otra, paciente, medico, rxProd, prod;

before(async () => {
  [ven, adm, sup, ger] = await Promise.all(['cmedina', 'lbermudez', 'superadmin', 'osquilcate'].map(token));
  sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`);
  sql(`UPDATE core.configuracion SET valor = valor || '{"proveedor":"SIMULADO"}' WHERE clave IN ('facturacion','consultas')`);
  principal = uno('SELECT id FROM core.agencia WHERE principal LIMIT 1');
  otra = uno(`INSERT INTO core.agencia (codigo, nombre) VALUES ('S${suf.slice(0, 5)}', 'Sede prueba ${suf}') RETURNING id`);
  const cat = uno('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  const crear = async (nombre, extra = {}) => {
    const id = (await pedir(adm, 'POST', '/productos', { nombre: `${nombre} ${suf}`, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 30, tipo: 'TERMINADO', ...extra })).b.id;
    sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
      VALUES ('APERTURA','PRODUCTO','${id}','prueba',20,10,200,20,200,10,core.almacen_principal('PRODUCTOS'),'L-${suf}', core.hoy_lima() + 300);
      UPDATE core.producto SET stock = 20, costo_unitario = 10 WHERE id = '${id}';`);
    return id;
  };
  prod = await crear('Crema libre');
  rxProd = await crear('Tretinoína', { requiereReceta: true });
  medico = uno(`INSERT INTO core.medico (cmp, nombres, apellidos) VALUES ('${randomInt(1e5, 1e6)}', 'Ana', 'Seguridad ${suf}') RETURNING id`);
  paciente = uno(`INSERT INTO core.paciente (codigo, tipo_doc, nro_doc, nombres, apellidos, whatsapp) VALUES ('PS-${suf}', 'DNI', '${randomInt(1e7, 1e8)}', 'Luis', 'Seguro ${suf}', '51911222333') RETURNING id`);
  assert.equal((await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0 })).s, 201);
});
after(() => { sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`); });

const receta = (items = []) => {
  const id = uno(`INSERT INTO core.receta_medica (codigo, paciente_id, medico_id, agencia_id, fecha_receta, vigente_hasta, creado_por)
    VALUES ('RX-S${suf}-${randomInt(1e6)}', '${paciente}', '${medico}', '${principal}', core.hoy_lima(), core.hoy_lima() + 30, (SELECT id FROM core.usuario WHERE usuario = 'lbermudez')) RETURNING id`);
  for (const [p, cant] of items) sql(`INSERT INTO core.receta_medica_item (receta_id, tipo, producto_id, cantidad, requiere_preparacion) VALUES ('${id}', 'PRODUCTO', '${p}', ${cant}, false)`);
  return id;
};
const venta = (lineas, monto, extra = {}) => pedir(ven, 'POST', '/pos/ventas', { comprobante: 'NOTA_PEDIDO', lineas, pagos: [{ medio: 'EFECTIVO', monto }], ...extra });

test('el médico de la venta sale de la receta: no se atribuye a mano', async () => {
  const libre = await venta([{ productoId: prod, cantidad: 1 }], 30, { medicoId: medico });
  assert.equal(libre.s, 422);
  assert.equal(libre.b.codigo, 'MEDICO_SIN_RECETA');
  const conRx = await venta([{ productoId: prod, cantidad: 1 }], 30, { recetaId: receta() });
  assert.equal(conRx.s, 201, JSON.stringify(conRx.b));
  assert.equal(sql(`SELECT medico_id FROM core.venta WHERE id = '${conRx.b.id}'`), medico);
});

test('producto con receta: debe estar en esa receta y no pasar lo recetado', async () => {
  const otraReceta = await venta([{ productoId: rxProd, cantidad: 1 }], 30, { recetaId: receta([[prod, 1]]) });
  assert.equal(otraReceta.b.codigo, 'PRODUCTO_NO_RECETADO');
  const rx = receta([[rxProd, 2]]);
  assert.equal((await venta([{ productoId: rxProd, cantidad: 2 }], 60, { recetaId: rx })).s, 201);
  const mas = await venta([{ productoId: rxProd, cantidad: 1 }], 30, { recetaId: rx });
  assert.equal(mas.s, 409);
  assert.equal(mas.b.codigo, 'RECETA_AGOTADA');
});

test('preparación a precio libre: bajo su costo pide aprobación', async () => {
  const formula = uno(`INSERT INTO core.formula_maestra (codigo, nombre, forma_farmaceutica, unidad_total, creado_por)
    VALUES ('FS${suf}', 'Fórmula seguridad ${suf}', 'CREMA', 'G', (SELECT id FROM core.usuario WHERE usuario = 'lbermudez')) RETURNING id`);
  const rx = receta();
  const prep = (n) => {
    const item = uno(`INSERT INTO core.receta_medica_item (receta_id, tipo, descripcion, cantidad, unidad, requiere_preparacion) VALUES ('${rx}', 'FORMULA', 'Crema', 30, 'G', true) RETURNING id`);
    return uno(`INSERT INTO core.orden_preparacion (codigo, numero, tipo, receta_item_id, formula_id, agencia_id, almacen_insumos_id, cantidad_total, unidad, estado, paciente_id, costo_total, qf_id, verificado_en, creado_por)
      VALUES ('OPS-${suf}-${n}', ${randomInt(1e8)}, 'DEMANDA', ${item}, '${formula}', '${principal}', core.almacen_principal('INSUMOS'), 30, 'G', 'VERIFICADA', '${paciente}', 50,
              (SELECT id FROM core.usuario WHERE usuario = 'lbermudez'), now(), (SELECT id FROM core.usuario WHERE usuario = 'lbermudez')) RETURNING id`);
  };
  const barata = await venta([{ preparacionId: prep(1), cantidad: 1, precio: 10 }], 10, { pacienteId: paciente });
  assert.equal(barata.s, 403);
  assert.equal(barata.b.codigo, 'PRECIO_BAJO_COSTO');
  assert.equal((await venta([{ preparacionId: prep(2), cantidad: 1, precio: 60 }], 60, { pacienteId: paciente })).s, 201);
});

test('comprobantes y reportes: sin consolidado solo la propia agencia', async () => {
  const v = await venta([{ productoId: prod, cantidad: 1 }], 30);
  const comp = v.b.comprobanteId;
  assert.equal((await pedir(ven, 'GET', `/facturacion/comprobantes/${comp}`)).s, 200);
  sql(`UPDATE core.comprobante SET agencia_id = '${otra}' WHERE id = '${comp}'`);
  assert.equal((await pedir(ven, 'GET', `/facturacion/comprobantes/${comp}`)).s, 404, 'detalle de otra agencia');
  // Un cajero con permiso de reenvío pero sin consolidado tampoco reenvía comprobantes de otra sede.
  sql("INSERT INTO core.rol_permiso (rol_id, permiso_id) VALUES ('VENDEDOR', 'comprobantes.reenviar') ON CONFLICT DO NOTHING");
  try {
    const ven2 = await token('cmedina');
    assert.equal((await pedir(ven2, 'POST', `/facturacion/comprobantes/${comp}/reenviar`, {})).s, 404, 'reenvío de otra agencia');
  } finally { sql("DELETE FROM core.rol_permiso WHERE rol_id = 'VENDEDOR' AND permiso_id = 'comprobantes.reenviar'"); }
  assert.equal((await pedir(adm, 'GET', `/facturacion/comprobantes/${comp}`)).s, 200, 'con consolidado sí');
  // Reporte de cotizaciones: pedir otra agencia devuelve lo mismo que la propia.
  const cot = (await pedir(ven, 'POST', '/cotizaciones', { lineas: [{ productoId: prod, cantidad: 1 }] })).b.id;
  sql(`UPDATE core.cotizacion SET agencia_id = '${otra}' WHERE id = '${cot}'`);
  const propia = (await pedir(ven, 'GET', '/reportes/F-22')).b, ajena = (await pedir(ven, 'GET', `/reportes/F-22?agencia=${otra}`)).b;
  assert.deepEqual(ajena.filas, propia.filas);
  const todas = (await pedir(adm, 'GET', `/reportes/F-22?agencia=${otra}`)).b;
  assert.ok(todas.filas.some((f) => f.cantidad >= 1), 'el consolidado sí ve la otra agencia');
});

test('SUNAT: un comprobante en envío no se manda dos veces', async () => {
  assert.equal((await pedir(sup, 'PUT', '/sistema/config/facturacion', { proveedor: 'SIMULADO', url: '', ambiente: 'PRUEBAS', envioBoletas: 'INMEDIATO' })).s, 200);
  const v = await pedir(ven, 'POST', '/pos/ventas', { comprobante: 'BOLETA', lineas: [{ productoId: prod, cantidad: 1 }], pagos: [{ medio: 'EFECTIVO', monto: 30 }] });
  assert.equal(v.s, 201, JSON.stringify(v.b));
  sql(`UPDATE core.comprobante SET estado_sunat = 'PENDIENTE', enviando_hasta = now() + interval '1 minute' WHERE id = '${v.b.comprobanteId}'`);
  const r = await pedir(adm, 'POST', `/facturacion/comprobantes/${v.b.comprobanteId}/reenviar`, {});
  assert.equal(r.b.codigo, 'EN_CURSO');
  assert.equal(sql(`SELECT intentos FROM core.comprobante WHERE id = '${v.b.comprobanteId}'`), '1', 'no hubo segundo envío');
});

test('incentivos: quien escribe la regla no aprueba; el Gerente puede anular con su turno', async () => {
  for (const r of (await pedir(adm, 'GET', '/incentivos/reglas')).b.filter((x) => x.activo)) await pedir(adm, 'PUT', `/incentivos/reglas/${r.id}`, { ...r, activo: false });
  assert.equal((await pedir(sup, 'POST', '/incentivos/reglas', { nombre: `Fijo ${suf}`, tipo: 'MONTO_FIJO', valor: 5 })).s, 201);
  const periodo = new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 7);
  assert.equal((await pedir(adm, 'POST', '/incentivos/calcular', { periodo })).s, 200);
  const inc = (await pedir(sup, 'GET', `/incentivos?periodo=${periodo}`)).b.find((x) => x.medico.includes(suf));
  assert.ok(inc, 'el médico de las ventas con receta tiene incentivo');
  assert.equal((await pedir(sup, 'POST', `/incentivos/${inc.id}/aprobar`)).s, 403, 'escribió la regla');
  assert.equal((await pedir(ger, 'POST', `/incentivos/${inc.id}/aprobar`)).s, 200);
  assert.equal((await pedir(ger, 'POST', `/incentivos/${inc.id}/aprobar`)).s, 409, 'no se aprueba dos veces');
  assert.equal(sql(`SELECT count(*) FROM core.rol_permiso WHERE rol_id = 'GERENTE' AND permiso_id = 'caja.turno'`), '1');
});

test('WhatsApp: todo mensaje a un paciente exige su consentimiento', async () => {
  const r = await pedir(ven, 'POST', '/whatsapp/mensajes', { tipo: 'OTRO', pacienteId: paciente, texto: 'Hola' });
  assert.equal(r.s, 409);
  assert.equal(r.b.codigo, 'SIN_CONSENTIMIENTO');
});
