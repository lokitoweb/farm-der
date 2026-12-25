// node tests/correr.mjs tests/gestion.test.mjs
// Fase 5 · Ranking e incentivos de médicos (con doble control), conciliación bancaria automática y manual,
// y WhatsApp por wa.me con consentimiento y registro en la ficha.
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
const periodo = new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 7);
const hoy = new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 10);

let adm, sup, ven, prod, medico, paciente, receta, cuenta;
before(async () => {
  [adm, sup, ven] = await Promise.all(['lbermudez', 'superadmin', 'cmedina'].map(token));
  sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`);
  sql(`UPDATE core.medio_pago SET cuenta_bancaria_id = NULL`);
  const cat = sql('SELECT id FROM core.categoria ORDER BY orden LIMIT 1');
  prod = (await pedir(adm, 'POST', '/productos', { nombre: `Serum ${suf}`, categoriaId: cat, unidad: 'UNIDAD', precioConIgv: 100, tipo: 'TERMINADO' })).b.id;
  sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,almacen_id,lote,vence_en)
    VALUES ('APERTURA','PRODUCTO','${prod}','prueba',20,40,800,20,800,40,core.almacen_principal('PRODUCTOS'),'SE-1', core.hoy_lima() + 300);
    UPDATE core.producto SET stock = 20, costo_unitario = 40 WHERE id = '${prod}';`);
  const cmp = String(randomInt(1e5, 1e6));
  medico = sql(`INSERT INTO core.medico (cmp, nombres, apellidos) VALUES ('${cmp}', 'Rosa', 'Prueba ${suf}') RETURNING id`).split('\n')[0];
  paciente = sql(`INSERT INTO core.paciente (codigo, tipo_doc, nro_doc, nombres, apellidos, whatsapp, consentimiento_whatsapp)
    VALUES ('PAC-${suf}', 'DNI', '${String(randomInt(1e7, 1e8))}', 'Lucía', 'Paciente ${suf}', '51999888777', false) RETURNING id`).split('\n')[0];
  // La venta se atribuye al médico por su receta (no por un campo libre).
  receta = sql(`INSERT INTO core.receta_medica (codigo, paciente_id, medico_id, agencia_id, fecha_receta, vigente_hasta, creado_por)
    VALUES ('RX-G${suf}', '${paciente}', '${medico}', (SELECT id FROM core.agencia WHERE principal LIMIT 1), core.hoy_lima(), core.hoy_lima() + 30,
            (SELECT id FROM core.usuario WHERE usuario = 'lbermudez')) RETURNING id`).split('\n')[0];
  assert.equal((await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0 })).s, 201);
});
after(() => { sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`); sql(`UPDATE core.medio_pago SET cuenta_bancaria_id = NULL`); });

const vender = (pagos, extra = {}) => pedir(ven, 'POST', '/pos/ventas', { comprobante: 'NOTA_PEDIDO', recetaId: receta, pacienteId: paciente,
  lineas: [{ productoId: prod, cantidad: 1 }], pagos, ...extra });

test('ranking del mes e incentivo con doble control', async () => {
  assert.equal((await vender([{ medio: 'EFECTIVO', monto: 100 }])).s, 201);
  assert.equal((await vender([{ medio: 'EFECTIVO', monto: 100 }])).s, 201);
  const rk = (await pedir(adm, 'GET', `/incentivos/ranking?periodo=${periodo}`)).b;
  const m = rk.find((x) => x.id === medico);
  assert.equal(m.ventas, 2);
  assert.equal(m.vendido, 200);
  assert.equal(m.ticket, 100);
  // Regla: 5 % de lo vendido desde S/ 150 en el mes, con tope de S/ 8.
  const reglas = (await pedir(adm, 'GET', '/incentivos/reglas')).b;
  for (const r of reglas.filter((x) => x.activo)) await pedir(adm, 'PUT', `/incentivos/reglas/${r.id}`, { ...r, activo: false });
  assert.equal((await pedir(adm, 'POST', '/incentivos/reglas', { nombre: 'Porcentaje', tipo: 'PORCENTAJE', valor: 150 })).s, 422, 'más de 100 %');
  assert.equal((await pedir(adm, 'POST', '/incentivos/reglas', { nombre: `5 % ${suf}`, tipo: 'PORCENTAJE', valor: 5, metaMinima: 150, tope: 8 })).s, 201);
  const calc = await pedir(adm, 'POST', '/incentivos/calcular', { periodo });
  assert.equal(calc.s, 200, JSON.stringify(calc.b));
  const inc = (await pedir(adm, 'GET', `/incentivos?periodo=${periodo}`)).b.find((x) => x.medico.includes(suf));
  assert.equal(inc.monto, 8, '5 % de 200 = 10, con tope de 8');
  assert.equal(inc.estado, 'PROPUESTO');
  assert.equal((await pedir(adm, 'POST', `/incentivos/${inc.id}/aprobar`)).s, 403, 'quien calcula no aprueba');
  assert.equal((await pedir(adm, 'POST', `/incentivos/${inc.id}/entregar`, { entrega: 'Vale' })).s, 409, 'sin aprobar no se entrega');
  assert.equal((await pedir(sup, 'POST', `/incentivos/${inc.id}/aprobar`)).s, 200);
  assert.equal((await pedir(sup, 'POST', `/incentivos/${inc.id}/entregar`, { entrega: '' })).s, 422);
  assert.equal((await pedir(sup, 'POST', `/incentivos/${inc.id}/entregar`, { entrega: 'Vale de consumo' })).s, 200);
  // Recalcular no toca lo ya entregado.
  await pedir(adm, 'POST', '/incentivos/calcular', { periodo });
  assert.equal(sql(`SELECT estado FROM core.incentivo WHERE id = '${inc.id}'`), 'ENTREGADO');
  assert.equal((await pedir(ven, 'POST', '/incentivos/calcular', { periodo })).s, 403);
});

test('conciliación: automática por operación y monto; ambigua queda pendiente; manual valida', async () => {
  const c = await pedir(adm, 'POST', '/conciliacion/cuentas', { banco: 'BCP', nombre: `Yape ${suf}`, numero: '191-000', medios: ['YAPE', 'PLIN'] });
  assert.equal(c.s, 201, JSON.stringify(c.b));
  cuenta = c.b.id;
  assert.equal((await pedir(adm, 'POST', '/conciliacion/cuentas', { banco: 'BCP', nombre: 'Caja', medios: ['EFECTIVO'] })).s, 422, 'el efectivo no va al banco');
  const [op1, op2, op3, op4] = [1, 2, 3, 4].map(() => String(randomInt(1e7, 1e8)));
  const v1 = await vender([{ medio: 'YAPE', monto: 100, referencia: op1 }]);
  const v2 = await vender([{ medio: 'PLIN', monto: 100, referencia: op2 }]);
  // Dos pagos más del mismo monto: un abono sin número de operación no sabe a cuál corresponde.
  const v3 = await vender([{ medio: 'YAPE', monto: 100, referencia: op3 }]);
  const v4 = await vender([{ medio: 'YAPE', monto: 100, referencia: op4 }]);
  assert.ok([v1, v2, v3, v4].every((v) => v.s === 201), JSON.stringify([v1, v2, v3, v4].map((v) => v.b)));
  const fecha = hoy.split('-').reverse().join('/');
  const imp = await pedir(adm, 'POST', `/conciliacion/cuentas/${cuenta}/extracto`, { archivo: 'extracto.csv', filas: [
    { Fecha: fecha, Descripción: 'YAPE DE CLIENTE', 'N° Operación': op1, Monto: '100.00' },
    { 'Fecha operación': fecha, Descripción: 'PLIN', 'Nro. operación': op2, Importe: 'S/ 100,00' },
    { Fecha: fecha, Descripción: 'ABONO SIN OPERACION', Monto: 100 },
    { Fecha: 'ayer', Monto: 5 },
  ] });
  assert.equal(imp.s, 201, JSON.stringify(imp.b));
  assert.equal(imp.b.nuevos, 3);
  assert.equal(imp.b.errores.length, 1, 'la fecha ilegible vuelve con su motivo');
  assert.equal(imp.b.conciliados, 2, 'las dos con número de operación calzan; la tercera tiene varios candidatos');
  const repetido = await pedir(adm, 'POST', `/conciliacion/cuentas/${cuenta}/extracto`, { filas: [{ Fecha: fecha, Descripción: 'YAPE DE CLIENTE', 'N° Operación': op1, Monto: '100.00' }] });
  assert.equal(repetido.b.repetidos, 1, 'el mismo movimiento no entra dos veces');
  const det = (await pedir(adm, 'GET', `/conciliacion/cuentas/${cuenta}`)).b;
  const pendiente = det.movimientos.find((m) => m.estado === 'PENDIENTE');
  const pagoLibre = det.pagos.find((p) => !p.conciliado && p.venta === v3.b.codigo);
  assert.ok(pagoLibre && det.pagos.some((p) => !p.conciliado && p.venta === v4.b.codigo), 'los dos candidatos siguen libres');
  const pagoUsado = det.pagos.find((p) => p.conciliado);
  assert.equal((await pedir(adm, 'POST', `/conciliacion/movimientos/${pendiente.id}/conciliar`, { ventaPagoId: pagoUsado.id })).s, 409, 'un pago no se concilia dos veces');
  assert.equal((await pedir(adm, 'POST', `/conciliacion/movimientos/${pendiente.id}/conciliar`, { ventaPagoId: pagoLibre.id })).s, 200);
  assert.equal((await pedir(adm, 'POST', `/conciliacion/movimientos/${pendiente.id}/liberar`)).s, 200);
  assert.equal(sql(`SELECT estado FROM core.extracto_movimiento WHERE id = '${pendiente.id}'`), 'PENDIENTE');
  const f17 = (await pedir(sup, 'GET', `/reportes/F-17?desde=${hoy}&hasta=${hoy}`)).b;
  assert.ok(f17.resumen.pendientes >= 1);
});

test('WhatsApp: sin consentimiento no hay aviso; con consentimiento queda en la ficha', async () => {
  const sin = await pedir(ven, 'POST', '/whatsapp/mensajes', { tipo: 'PREPARACION_LISTA', pacienteId: paciente, referencia: 'OP-1' });
  assert.equal(sin.s, 409);
  sql(`UPDATE core.paciente SET consentimiento_whatsapp = true WHERE id = '${paciente}'`);
  const ok = await pedir(ven, 'POST', '/whatsapp/mensajes', { tipo: 'PREPARACION_LISTA', pacienteId: paciente, referencia: 'OP-1' });
  assert.equal(ok.s, 201, JSON.stringify(ok.b));
  assert.match(ok.b.url, /^https:\/\/wa\.me\/51999888777\?text=/);
  assert.ok(ok.b.texto.includes('Lucía') && ok.b.texto.includes('OP-1'), ok.b.texto);
  const comp = await pedir(ven, 'POST', '/whatsapp/mensajes', { tipo: 'COMPROBANTE', telefono: '987654321', nombre: 'Ana', referencia: 'B001-1', monto: 50 });
  assert.equal(comp.s, 201);
  assert.match(comp.b.url, /wa\.me\/51987654321/, 'un celular peruano recibe el 51');
  const sinNombre = await pedir(ven, 'POST', '/whatsapp/mensajes', { tipo: 'OTRO', telefono: '987654321', texto: 'Hola {nombre}, va tu {referencia}.', referencia: 'B001-1' });
  assert.equal(sinNombre.b.texto, 'Hola, va tu B001-1.', 'sin nombre no queda un espacio antes de la coma');
  assert.equal((await pedir(ven, 'POST', '/whatsapp/mensajes', { tipo: 'OTRO', telefono: '12' })).s, 422);
  // La plantilla se administra en Configuración.
  const plantillas = { PREPARACION_LISTA: 'Listo {referencia} para {paciente} en {agencia}', COMPROBANTE: 'Comprobante {referencia}', COTIZACION: 'Cotización {referencia}', RECORDATORIO: 'Recordatorio {paciente}' };
  assert.equal((await pedir(sup, 'PUT', '/sistema/config/whatsapp', { ...plantillas, RECORDATORIO: '' })).s, 422, 'plantilla vacía');
  assert.equal((await pedir(sup, 'PUT', '/sistema/config/whatsapp', plantillas)).s, 200);
  const r2 = await pedir(ven, 'POST', '/whatsapp/mensajes', { tipo: 'PREPARACION_LISTA', pacienteId: paciente, referencia: 'OP-2' });
  assert.match(r2.b.texto, /^Listo OP-2 para Lucía en /);
  const ficha = (await pedir(adm, 'GET', `/pacientes/${paciente}/mensajes`)).b;
  assert.equal(ficha.length, 2, 'el comprobante sin paciente no entra a la ficha');
  assert.ok(ficha.every((m) => m.tipo === 'PREPARACION_LISTA'));
});
