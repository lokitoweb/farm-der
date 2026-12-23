// node tests/correr.mjs tests/receta-mostrador.test.mjs
// La receta dentro del punto de venta (conversación con el ingeniero): paciente (menor con apoderado) → receta en un solo
// registro → se cobra junto con un producto → el Q.F. firma → etiqueta con el precio en letras → al mes se replica con otro precio.
import { test, before, after } from 'node:test';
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
const suf = String(randomInt(1e6)).padStart(6, '0'), dni = () => String(randomInt(1e7, 1e8 - 1));
const check = { aspecto: true, color: true, olor: true, homogeneidad: true, envase: true, rotulado: true };
const param = (clave, valor) => sql(`UPDATE core.parametro SET valor = '${valor}' WHERE clave = '${clave}'`);
const estado = (id) => sql(`SELECT estado FROM core.orden_preparacion WHERE id = '${id}'`);
// «Aprobar recetas» es una casilla del rol: se pone y se quita como lo hace el administrador en Roles y permisos.
const venAprueba = async (si) => {
  const lista = sql("SELECT permiso_id FROM core.rol_permiso WHERE rol_id = 'VENDEDOR' AND permiso_id <> 'recetas_medicas.aprobar'").split(/\s+/);
  const r = await pedir(sup, 'PUT', '/sistema/roles/VENDEDOR/permisos', { permisos: si ? [...lista, 'recetas_medicas.aprobar'] : lista });
  assert.equal(r.s, 200, JSON.stringify(r.b));
};
let adm, ven, sup, azufre, salicilico, locion, tubo, bebe, champu, mama;
const insumo = async (nombre, tipo, extra = {}) => {
  const r = await pedir(adm, 'POST', '/insumos', { codigo: `RM${suf}${tipo.slice(0, 2)}${nombre.length}`, nombre: `${nombre} ${suf}`, tipo, unidad: tipo === 'ENVASE' ? 'UNIDAD' : 'G',
    minimo: 0, proveedor: '', activo: true, manejaStock: false, requiereLote: false, ...extra });
  assert.equal(r.s, 201, JSON.stringify(r.b));
  return r.b.id;
};
const comp = (precio, extra = {}) => ({ envaseId: tubo, sustancias: [{ insumoId: azufre, porcentaje: 2 }, { insumoId: salicilico, porcentaje: 3 }], baseId: locion, cantidad: 30, unidad: 'G', precio, ...extra });
const vender = (lineas, total, extra = {}) => pedir(ven, 'POST', '/pos/ventas', { comprobante: 'BOLETA', cliente: {}, lineas, pagos: [{ medio: 'EFECTIVO', monto: total }], ...extra });

before(async () => {
  [adm, ven, sup] = await Promise.all(['lbermudez', 'cmedina', 'superadmin'].map(token));
  sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`);
  sql(`UPDATE core.configuracion SET valor = valor || '{"proveedor":"SIMULADO"}' WHERE clave IN ('facturacion','consultas')`);
  await venAprueba(false); param('etiqueta_clave_precio', 'ABCDEFGHIJ');
  azufre = await insumo('Azufre', 'ACTIVO');
  salicilico = await insumo('Acido salicilico', 'ACTIVO');
  locion = await insumo('Locion', 'BASE', { viaAplicacion: 'USO EXTERNO' });
  tubo = await insumo('Tubo de Aluminio', 'ENVASE');
  mama = dni();
  const p = await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'DNI', nroDoc: dni(), nombres: 'Lucía', apellidos: `Loyola ${suf}`, fechaNac: '2024-05-10', apoderadoNombre: `Rosa Quispe ${suf}`, apoderadoDoc: mama, consentimientoDatos: true });
  assert.equal(p.s, 201, JSON.stringify(p.b));
  bebe = p.b.id;
  // Un champú de stock para la venta mixta.
  champu = sql(`SELECT p.id FROM core.producto p JOIN core.lote_producto l ON l.producto_id = p.id JOIN core.almacen a ON a.id = l.almacen_id AND a.tipo = 'PRODUCTOS'
    JOIN core.agencia g ON g.id = a.agencia_id AND g.principal WHERE p.estado = 'ACTIVO' AND NOT p.requiere_receta AND p.insumo_id IS NULL AND l.saldo >= 2 AND (l.vence_en IS NULL OR l.vence_en > core.hoy_lima()) LIMIT 1`);
  assert.equal((await pedir(ven, 'POST', '/caja/turno/abrir', { montoInicial: 0 })).s, 201);
});
after(async () => { await venAprueba(true); sql(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now() WHERE estado = 'ABIERTO'`); param('etiqueta_clave_precio', 'ABCDEFGHIJ'); });

let primera;
test('un menor se encuentra por su apoderado y no hay historial todavía', async () => {
  assert.deepEqual((await pedir(ven, 'GET', `/pacientes?q=${mama}`)).b.map((p) => p.id), [bebe], 'por el DNI de la mamá');
  assert.ok((await pedir(ven, 'GET', `/pacientes?q=${encodeURIComponent('rosa quispe ' + suf)}`)).b.some((p) => p.id === bebe), 'por su nombre');
  assert.deepEqual((await pedir(ven, 'GET', `/pos/pacientes/${bebe}/historial`)).b, []);
});

test('el vendedor registra la receta en un paso; sin precio o con error no queda nada a medias', async () => {
  assert.equal((await pedir(ven, 'POST', '/pos/recetas', { pacienteId: bebe, composicion: comp(null) })).s, 422, 'el precio es obligatorio');
  const antes = sql('SELECT count(*) FROM core.receta_medica');
  assert.equal((await pedir(ven, 'POST', '/pos/recetas', { pacienteId: bebe, composicion: comp(20, { baseId: azufre }) })).b.codigo, 'NO_ES_BASE');
  assert.equal(sql('SELECT count(*) FROM core.receta_medica'), antes, 'una composición inválida no deja una receta huérfana');
  const r = await pedir(ven, 'POST', '/pos/recetas', { pacienteId: bebe, composicion: comp(20), indicaciones: 'Aplicar dos veces al día' });
  assert.equal(r.s, 201, JSON.stringify(r.b));
  assert.equal(r.b.estado, 'PREPARADA', 'espera la firma del Q.F.');
  primera = r.b;
  const lista = (await pedir(ven, 'GET', '/pos/preparaciones')).b.find((x) => x.id === primera.preparacionId);
  assert.equal(Number(lista.precioOrden), 20);
});

test('venta mixta a clientes varios: receta de la bebé + producto; la entrega y la etiqueta esperan la firma', async () => {
  const precio = Number(sql(`SELECT precio_con_igv FROM core.producto WHERE id = '${champu}'`));
  const v = await vender([{ preparacionId: primera.preparacionId, cantidad: 1, precio: 20 }, { productoId: champu, cantidad: 1 }], 20 + Math.ceil(precio), { pacienteId: bebe });
  assert.equal(v.s, 201, JSON.stringify(v.b));
  assert.equal(sql(`SELECT cliente_nombre FROM core.comprobante WHERE id = '${v.b.comprobanteId}'`), 'CLIENTES VARIOS', 'el paciente no se vuelve cliente');
  assert.equal(sql(`SELECT paciente_id FROM core.venta WHERE id = '${v.b.id}'`), bebe);
  assert.equal(estado(primera.preparacionId), 'PREPARADA', 'cobrada, sin entregar');
  assert.equal((await pedir(ven, 'GET', `/preparaciones/${primera.preparacionId}/etiqueta`)).b.porAprobar, true, 'el vendedor la ve');
  assert.equal((await pedir(ven, 'POST', `/preparaciones/${primera.preparacionId}/aprobar`, {})).s, 403, 'sin la casilla no aprueba');
  assert.equal((await pedir(ven, 'POST', `/preparaciones/${primera.preparacionId}/etiqueta/impresiones`, { copias: 1 })).s, 409, 'pero no se imprime sin firma');
  assert.equal((await vender([{ preparacionId: primera.preparacionId, cantidad: 1, precio: 20 }], 20, { pacienteId: bebe })).b.codigo, 'YA_VENDIDA');
  assert.ok(!(await pedir(ven, 'GET', '/pos/preparaciones')).b.some((x) => x.id === primera.preparacionId), 'sale de «por cobrar»');
  assert.equal((await pedir(ven, 'POST', `/pos/recetas/${primera.preparacionId}/descartar`, { motivo: 'ya cobrada' })).s, 409);

  assert.equal((await pedir(sup, 'POST', `/preparaciones/${primera.preparacionId}/verificar`, { clave: 'dermofarm', aprobado: true, checklist: check })).s, 200);
  assert.equal(estado(primera.preparacionId), 'ENTREGADA', 'al firmar una receta ya cobrada queda entregada');
  const e = (await pedir(ven, 'GET', `/preparaciones/${primera.preparacionId}/etiqueta`)).b;
  assert.equal(e.porAprobar, false);
  assert.equal(e.precioLetras, 'BJ', 'S/ 20 en letras');
  assert.equal(e.composicion, `AZUFRE ${suf} 2% + ACIDO SALICILICO ${suf} 3%`);
});

test('historial y réplica: trae composición y precio, y se registra con el precio nuevo', async () => {
  const [h] = (await pedir(ven, 'GET', `/pos/pacientes/${bebe}/historial`)).b;
  assert.equal(h.precio, 20);
  assert.equal(h.vendida, true);
  assert.ok(h.tambienLlevo, 'recuerda lo que llevó junto con la receta');
  assert.deepEqual(h.composicion, { envaseId: tubo, sustancias: [{ insumoId: azufre, porcentaje: 2 }, { insumoId: salicilico, porcentaje: 3 }], baseId: locion, cantidad: 30, unidad: 'G' });
  const r = await pedir(ven, 'POST', '/pos/recetas', { pacienteId: bebe, composicion: { ...h.composicion, precio: 30 }, repiteDe: h.id });
  assert.equal(r.s, 201, JSON.stringify(r.b));
  assert.equal(sql(`SELECT receta_origen_id FROM core.receta_medica WHERE id = '${r.b.recetaId}'`), primera.recetaId, 'queda enlazada a la original');
  assert.deepEqual((await pedir(ven, 'GET', `/pos/pacientes/${bebe}/historial`)).b.map((x) => x.precio), [30, 20]);
  const otro = (await pedir(ven, 'POST', '/pacientes', { tipoDoc: 'DNI', nroDoc: dni(), nombres: 'Otro', apellidos: suf, consentimientoDatos: true })).b.id;
  assert.equal((await pedir(ven, 'POST', '/pos/recetas', { pacienteId: otro, composicion: comp(30), repiteDe: h.id })).b.codigo, 'RECETA_DE_OTRO');
  assert.equal((await vender([{ preparacionId: r.b.preparacionId, cantidad: 1 }], 30, { pacienteId: otro })).b.codigo, 'PREPARACION_DE_OTRO');
});

test('envase con stock: se descuenta al registrar y vuelve si se descarta', async () => {
  const frasco = await insumo('Frasco', 'ENVASE', { manejaStock: true, requiereLote: true });
  const saldo = () => Number(sql(`SELECT stock FROM core.insumo WHERE id = '${frasco}'`));
  assert.equal((await pedir(ven, 'POST', '/pos/recetas', { pacienteId: bebe, composicion: comp(25, { envaseId: frasco }) })).b.codigo, 'STOCK_INSUFICIENTE', 'sin envase no se prepara');
  sqlScript(`INSERT INTO core.movimiento_inventario (tipo,item_tipo,insumo_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,registrado_por,almacen_id,lote,vence_en)
    SELECT 'APERTURA','INSUMO','${frasco}','T-${suf}',5,1,5,5,5,1,(SELECT id FROM core.usuario WHERE usuario = 'lbermudez'),a.id,'FR-1',core.hoy_lima() + 400
      FROM core.almacen a JOIN core.agencia g ON g.id = a.agencia_id AND g.principal WHERE a.tipo = 'INSUMOS' ORDER BY a.principal DESC LIMIT 1;
    UPDATE core.insumo SET stock = 5, cpp = 1 WHERE id = '${frasco}'`);
  const r = await pedir(ven, 'POST', '/pos/recetas', { pacienteId: bebe, composicion: comp(25, { envaseId: frasco }) });
  assert.equal(r.s, 201, JSON.stringify(r.b));
  assert.equal(saldo(), 4);
  const d = await pedir(ven, 'POST', `/pos/recetas/${r.b.preparacionId}/descartar`, { motivo: 'porcentaje mal escrito' });
  assert.equal(d.s, 200, JSON.stringify(d.b));
  assert.equal(saldo(), 5);
  assert.equal(sql(`SELECT sum(saldo) FROM core.lote_insumo WHERE insumo_id = '${frasco}'`), '5.000000', 'el lote también');
  assert.equal(estado(r.b.preparacionId), 'ANULADA');
  assert.equal(sql(`SELECT estado FROM core.receta_medica WHERE id = '${r.b.recetaId}'`), 'ANULADA');
});

test('por aprobar: alguien con el permiso la aprueba sin firma, una sola vez, y si ya se cobró queda entregada', async () => {
  const r = (await pedir(ven, 'POST', '/pos/recetas', { pacienteId: bebe, composicion: comp(20) })).b;
  assert.equal(r.estado, 'PREPARADA');
  assert.equal((await vender([{ preparacionId: r.preparacionId, cantidad: 1, precio: 20 }], 20, { pacienteId: bebe })).s, 201);
  const ruta = `/preparaciones/${r.preparacionId}`;
  assert.equal((await pedir(adm, 'POST', ruta + '/aprobar', {})).b.estado, 'ENTREGADA');
  assert.equal((await pedir(adm, 'POST', ruta + '/aprobar', {})).s, 409);
  const d = (await pedir(adm, 'GET', ruta)).b;
  assert.ok(d.aprobadaPor, 'queda anotado quién aprobó'); assert.equal(d.qf, null, 'y no figura como firma de un químico');
});

test('un vendedor con la casilla de firmar firma con su clave y la etiqueta sale con el químico responsable', async () => {
  const r = (await pedir(ven, 'POST', '/pos/recetas', { pacienteId: bebe, composicion: comp(20) })).b;
  const ruta = `/preparaciones/${r.preparacionId}`, firma = { clave: 'dermofarm', aprobado: true, checklist: { olor: true } };
  assert.equal((await pedir(ven, 'POST', ruta + '/verificar', firma)).s, 403, 'sin la casilla no firma');
  const permisos = sql("SELECT permiso_id FROM core.rol_permiso WHERE rol_id = 'VENDEDOR'").split(/\s+/), poner = (p) => pedir(sup, 'PUT', '/sistema/roles/VENDEDOR/permisos', { permisos: p });
  param('etiqueta_qf_responsable', 'Fredy Mendocilla Z.');
  try {
    assert.equal((await poner([...permisos, 'produccion.verificar'])).s, 200);
    assert.equal((await pedir(ven, 'POST', ruta + '/verificar', firma)).s, 200);
    assert.equal((await pedir(ven, 'GET', ruta + '/etiqueta')).b.qf, 'Q.F. Fredy Mendocilla Z.');
    assert.notEqual((await pedir(ven, 'GET', ruta)).b.qf, 'Fredy Mendocilla Z.', 'por dentro queda quién firmó de verdad');
  } finally { param('etiqueta_qf_responsable', ''); await poner(permisos); }
});

test('con la casilla «Aprobar recetas» el vendedor registra e imprime en el momento; sin clave no se imprime el precio', async () => {
  await venAprueba(true); param('etiqueta_clave_precio', ''); param('etiqueta_qf_responsable', 'Fredy Mendocilla Z.');
  try {
    const r = await pedir(ven, 'POST', '/pos/recetas', { pacienteId: bebe, composicion: comp(56.5) });
    assert.equal(r.b.estado, 'VERIFICADA', JSON.stringify(r.b));
    const ruta = `/preparaciones/${r.b.preparacionId}/etiqueta`;
    const e = (await pedir(ven, 'GET', ruta)).b;
    assert.equal(e.porAprobar, false);
    assert.equal((await pedir(ven, 'POST', ruta + '/impresiones', { copias: 1 })).s, 201, 'imprime sin esperar a nadie');
    assert.deepEqual((await pedir(ven, 'POST', ruta + '/impresiones', { copias: 1 })).b, { ok: true, reimpresion: true }, 'y reimprime sin tener que escribir un motivo');
    assert.equal(e.precioLetras, '');
    assert.equal(e.qf, 'Q.F. Fredy Mendocilla Z.');
    param('etiqueta_clave_precio', 'ABCDEFGHIJ');
    assert.equal((await pedir(ven, 'GET', ruta)).b.precioLetras, 'EF.EJ', 'los céntimos van tras un punto');
    assert.equal((await vender([{ preparacionId: r.b.preparacionId, cantidad: 1, precio: 60 }], 60, { pacienteId: bebe })).s, 201);
    assert.equal(estado(r.b.preparacionId), 'ENTREGADA');
    assert.equal((await pedir(ven, 'GET', `/pos/pacientes/${bebe}/historial`)).b[0].precio, 60, 'el historial guarda lo que se cobró');
  } finally { param('etiqueta_qf_responsable', ''); }
});
