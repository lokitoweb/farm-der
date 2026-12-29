import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import QRCode from 'qrcode';
import { q, uno, tx, num, type Cliente } from '../db.js';
import { autenticar, exigir, error, verificarClave, proyectarCostos } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { invalidar } from '../cache.js';
import { calcularFormula, composicionEtiqueta, precioEnLetras, ErrorFormula, type Unidad, type ComponenteCalc } from '../formulas.js';

/**
 * Fase 3 · Fórmulas maestras (RF-16), preparaciones a demanda y anticipadas (RF-17/18), consumo y costo
 * (RF-19), verificación del Q.F. con su clave (RF-22) y etiqueta 80 × 45 mm con QR de WhatsApp (RF-20/21).
 *
 * Estados: PENDIENTE → EN_PREPARACION → PREPARADA (consumo registrado) → VERIFICADA (firma del Q.F.)
 * → ENTREGADA (fase 4). RECHAZADA y ANULADA son finales. Sin VERIFICADA no hay impresión ni entrega.
 * Una receta (DEMANDA) también llega a VERIFICADA sin firma si la aprueba un rol con «recetas_medicas.aprobar».
 */

const Componente = z.object({
  insumoId: z.string().uuid('Elige el insumo de cada componente'),
  modo: z.enum(['PORCENTAJE', 'CANTIDAD', 'FIJO', 'CSP']),
  valor: z.number().min(0).max(1_000_000).default(0),
  unidad: z.string().trim().toUpperCase().max(20).default('G'),
  esActivo: z.boolean().default(false),
});
const Formula = z.object({
  nombre: z.string().trim().min(3).max(160),
  formaFarmaceutica: z.string().trim().toUpperCase().min(2).max(40),
  viaAplicacion: z.string().trim().toUpperCase().min(2).max(40).default('USO EXTERNO'),
  unidadTotal: z.enum(['G', 'ML', 'UNIDAD']),
  cantidadBase: z.number().positive().max(1_000_000).default(100),
  vigenciaMeses: z.number().int().min(1).max(60).default(6),
  paoMeses: z.number().int().min(1).max(60).nullable().default(null),
  conservacion: z.string().trim().max(160).default('CONSERVAR A MENOS DE 25 °C'),
  advertencias: z.string().trim().max(300).default('MANTENER ALEJADO DE LOS NIÑOS / SUSPENDER SU USO SI PRESENTA IRRITACIÓN / USAR SEGÚN INDICACIÓN DEL MÉDICO'),
  instrucciones: z.string().trim().max(3000).default(''),
  productoId: z.string().uuid().nullable().default(null),
  componentes: z.array(Componente).min(1, 'Agrega al menos un componente').max(40),
}).refine((f) => f.componentes.filter((c) => c.modo === 'CSP').length <= 1, { message: 'Solo un componente puede ser c.s.p.', path: ['componentes'] })
  .refine((f) => f.componentes.some((c) => c.esActivo), { message: 'Marca al menos un principio activo (sale en la etiqueta)', path: ['componentes'] });

/** Preparación al paso (como la arma el Q.F.): envase + 1 a 4 sustancias con su % + base c.s.p. con cantidad y precio. */
export const Composicion = z.object({
  envaseId: z.string().uuid('Elige un envase válido').nullable().default(null),
  sustancias: z.array(z.object({
    insumoId: z.string().uuid('Elige cada sustancia de la lista'),
    porcentaje: z.number().positive('Cada sustancia lleva su porcentaje').max(99.99, 'Un porcentaje no puede llegar a 100 %'),
  })).min(1, 'Agrega al menos una sustancia').max(4, 'Una preparación lleva hasta 4 sustancias'),
  baseId: z.string().uuid('Elige la base'),
  cantidad: z.number().positive('Indica la cantidad de la base').max(100_000),
  unidad: z.enum(['G', 'ML', 'UNIDAD']),
  precio: z.number().min(0).max(100_000).nullable().default(null),
}).refine((c) => new Set(c.sustancias.map((x) => x.insumoId)).size === c.sustancias.length, { message: 'Una sustancia está repetida', path: ['sustancias'] });

const NuevaPreparacion = z.object({
  tipo: z.enum(['DEMANDA', 'ANTICIPADA']),
  recetaItemId: z.number().int().positive().optional(),
  formulaId: z.string().uuid().optional(),
  composicion: Composicion.optional(),
  cantidadTotal: z.number().positive('La cantidad debe ser mayor que cero').max(100_000).optional(),
  unidades: z.number().int().min(1).max(100_000).default(1),
}).refine((d) => d.tipo !== 'DEMANDA' || d.recetaItemId, { message: 'Indica el ítem de la receta', path: ['recetaItemId'] })
  .refine((d) => d.tipo !== 'ANTICIPADA' || d.formulaId, { message: 'Elige la fórmula', path: ['formulaId'] })
  .refine((d) => !(d.formulaId && d.composicion), { message: 'Usa una fórmula maestra o arma la composición, no ambas', path: ['composicion'] })
  .refine((d) => d.composicion || d.cantidadTotal, { message: 'Indica la cantidad a preparar', path: ['cantidadTotal'] });

/** «LOCION CSP» / «Crema csp» → «LOCIÓN» / «CREMA»: la forma que encabeza la etiqueta. */
const formaDeBase = (nombre: string) => nombre.replace(/\s+c\.?\s?s\.?\s?p\.?\s*$/i, '').trim().toUpperCase() || nombre.toUpperCase();

/** Guarda la composición al paso como versión magistral (oculta en Fórmulas maestras) y devuelve su id y precio sugerido. */
async function formulaMagistral(c: Cliente, d: z.infer<typeof Composicion>, usuarioId: string): Promise<{ id: string; precio: number | null }> {
  const ids = [d.baseId, ...(d.envaseId ? [d.envaseId] : []), ...d.sustancias.map((x) => x.insumoId)];
  const ins = new Map((await c.query<{ id: string; nombre: string; tipo: string; unidad_inventario: string; precio_venta: string | null; via_aplicacion: string | null }>(
    'SELECT id, nombre, tipo, unidad_inventario, precio_venta, via_aplicacion FROM core.insumo WHERE id = ANY($1::uuid[]) AND activo', [ids])).rows.map((x) => [x.id, x]));
  const base = ins.get(d.baseId), envase = d.envaseId ? ins.get(d.envaseId) : null;
  if (!base) throw fallo(422, 'BASE_INEXISTENTE', 'La base no existe o está inactiva.');
  if (base.tipo !== 'BASE') throw fallo(422, 'NO_ES_BASE', `${base.nombre} no es una base (tipo «Base / vehículo» en Insumos).`);
  if (d.envaseId && (!envase || envase.tipo !== 'ENVASE')) throw fallo(422, 'NO_ES_ENVASE', 'El envase no existe, está inactivo o no es de tipo «Envase».');
  for (const x of d.sustancias) {
    const s = ins.get(x.insumoId);
    if (!s) throw fallo(422, 'SUSTANCIA_INEXISTENTE', 'Una sustancia no existe o está inactiva.');
    if (s.tipo === 'BASE' || s.tipo === 'ENVASE') throw fallo(422, 'NO_ES_SUSTANCIA', `${s.nombre} es ${s.tipo === 'BASE' ? 'una base' : 'un envase'}, no una sustancia.`);
  }
  const forma = formaDeBase(base.nombre);
  const componentes = [
    ...(envase ? [{ insumoId: envase.id, modo: 'FIJO' as const, valor: 1, unidad: envase.unidad_inventario, esActivo: false }] : []),
    ...d.sustancias.map((x) => ({ insumoId: x.insumoId, modo: 'PORCENTAJE' as const, valor: x.porcentaje, unidad: d.unidad, esActivo: true })),
    { insumoId: base.id, modo: 'CSP' as const, valor: 0, unidad: d.unidad, esActivo: false },
  ];
  const composicion = composicionEtiqueta(d.sustancias.map((x) => ({ nombre: ins.get(x.insumoId)!.nombre, modo: 'PORCENTAJE', valor: x.porcentaje, unidad: d.unidad, esActivo: true })),
    { unidadTotal: d.unidad, cantidadBase: d.cantidad });
  const u = d.unidad === 'UNIDAD' ? ' unid.' : d.unidad.toLowerCase();
  const n = (await c.query<{ n: string }>("SELECT nextval('core.formula_correlativo_seq') n")).rows[0].n;
  const id = await guardarVersion(c, {
    nombre: `${forma} csp ${d.cantidad}${u} · ${composicion}`, formaFarmaceutica: forma, viaAplicacion: base.via_aplicacion ?? 'USO EXTERNO',
    unidadTotal: d.unidad, cantidadBase: d.cantidad, vigenciaMeses: 6, paoMeses: 6,
    conservacion: 'CONSERVAR A MENOS DE 25 °C', advertencias: 'MANTENER ALEJADO DE LOS NIÑOS / SUSPENDER SU USO SI PRESENTA IRRITACIÓN / USAR SEGÚN INDICACIÓN DEL MÉDICO',
    instrucciones: '', productoId: null, componentes,
  }, `MG-${String(n).padStart(4, '0')}`, 1, usuarioId, true);
  return { id, precio: d.precio ?? (base.precio_venta === null || num(base.precio_venta) <= 0 ? null : num(base.precio_venta)) };
}

export const fallo = (status: number, codigo: string, mensaje: string) => Object.assign(new Error(mensaje), { status, codigo });
export async function responder<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try { return await fn(); } catch (e) {
    const x = e as { status?: number; codigo?: string; message: string; code?: string };
    if (e instanceof ErrorFormula) return reply.code(422).send(error(422, 'FORMULA_INVALIDA', x.message));
    if (x.code === '23514') return reply.code(409).send(error(409, 'STOCK_INSUFICIENTE', 'Un lote ya no tiene saldo suficiente. Vuelve a cargar la preparación.'));
    if (x.code === '23505') return reply.code(409).send(error(409, 'DUPLICADO', 'Ese ítem de la receta ya tiene una preparación activa.'));
    if (!x.status) throw e;
    return reply.code(x.status).send(error(x.status, x.codigo ?? 'PREPARACION_INVALIDA', x.message));
  }
}
const actor = (req: FastifyRequest) => ({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol });
const uuidOk = (v: string) => z.string().uuid().safeParse(v).success;
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

async function unidades(c?: Cliente): Promise<Record<string, Unidad>> {
  const sql = 'SELECT codigo, familia, factor_a_patron FROM core.unidad_medida';
  const filas = c ? (await c.query<{ codigo: string; familia: string; factor_a_patron: string }>(sql)).rows : await q<{ codigo: string; familia: string; factor_a_patron: string }>(sql);
  return Object.fromEntries(filas.map((u) => [u.codigo, { familia: u.familia, factor: num(u.factor_a_patron) }]));
}

/** Componentes de una versión con los datos del insumo que necesita el cálculo. */
async function componentesDe(formulaId: string, c?: Cliente) {
  const sql = `SELECT fc.insumo_id, fc.modo, fc.valor, fc.unidad, fc.es_activo, i.nombre, i.unidad_inventario, i.densidad, i.cpp, i.activo, i.maneja_stock
                 FROM core.formula_componente fc JOIN core.insumo i ON i.id = fc.insumo_id WHERE fc.formula_id = $1 ORDER BY fc.orden, fc.id`;
  type F = { insumo_id: string; modo: ComponenteCalc['modo']; valor: string; unidad: string; es_activo: boolean; nombre: string; unidad_inventario: string; densidad: string | null; cpp: string; activo: boolean; maneja_stock: boolean };
  return c ? (await c.query<F>(sql, [formulaId])).rows : await q<F>(sql, [formulaId]);
}
const aCalc = (filas: Awaited<ReturnType<typeof componentesDe>>): ComponenteCalc[] => filas.map((f) => ({
  insumo: { id: f.insumo_id, nombre: f.nombre, unidadInventario: f.unidad_inventario, densidad: f.densidad === null ? null : num(f.densidad), manejaStock: f.maneja_stock },
  modo: f.modo, valor: num(f.valor), unidad: f.unidad, esActivo: f.es_activo,
}));

/** Almacén de un tipo en la agencia (el principal de la agencia primero). */
async function almacenDeAgencia(c: Cliente, agenciaId: string, tipo: 'INSUMOS' | 'PRODUCTOS'): Promise<string> {
  const a = (await c.query<{ id: string }>(`SELECT id FROM core.almacen WHERE agencia_id = $1 AND tipo = $2 AND estado = 'ACTIVO' ORDER BY principal DESC, creado_en LIMIT 1`, [agenciaId, tipo])).rows[0];
  if (!a) throw fallo(409, 'SIN_ALMACEN', `Tu agencia no tiene un almacén de ${tipo.toLowerCase()} activo.`);
  return a.id;
}

/** Valida y guarda una versión de fórmula (componentes incluidos). */
async function guardarVersion(c: Cliente, d: z.infer<typeof Formula>, codigo: string, version: number, usuarioId: string, magistral = false): Promise<string> {
  const ids = [...new Set(d.componentes.map((x) => x.insumoId))];
  const insumos = (await c.query<{ id: string; nombre: string; unidad_inventario: string; densidad: string | null; activo: boolean; maneja_stock: boolean }>(
    'SELECT id, nombre, unidad_inventario, densidad, activo, maneja_stock FROM core.insumo WHERE id = ANY($1::uuid[])', [ids])).rows;
  if (insumos.length !== ids.length) throw fallo(422, 'INSUMO_INEXISTENTE', 'Un componente usa un insumo que no existe.');
  const inactivo = insumos.find((i) => !i.activo);
  if (inactivo) throw fallo(422, 'INSUMO_INACTIVO', `${inactivo.nombre} está inactivo.`);
  const u = await unidades(c);
  for (const x of d.componentes) if (!u[x.unidad]) throw fallo(422, 'UNIDAD_INVALIDA', `Unidad desconocida: ${x.unidad}.`);
  if (d.productoId) {
    const p = (await c.query<{ tipo: string; nombre: string }>('SELECT tipo, nombre FROM core.producto WHERE id = $1', [d.productoId])).rows[0];
    if (!p) throw fallo(422, 'PRODUCTO_INEXISTENTE', 'El producto no existe.');
    if (p.tipo !== 'ELABORADO') throw fallo(422, 'PRODUCTO_NO_ELABORADO', `${p.nombre} es un producto terminado: márcalo como elaborado para asociarle una fórmula.`);
  }
  // La fórmula se prueba con su cantidad base: un error de unidades o de c.s.p. no llega a guardarse.
  const comps: ComponenteCalc[] = d.componentes.map((x) => {
    const i = insumos.find((y) => y.id === x.insumoId)!;
    return { insumo: { id: i.id, nombre: i.nombre, unidadInventario: i.unidad_inventario, densidad: i.densidad === null ? null : num(i.densidad), manejaStock: i.maneja_stock },
      modo: x.modo, valor: x.valor, unidad: ['PORCENTAJE', 'CSP'].includes(x.modo) ? d.unidadTotal : x.unidad, esActivo: x.esActivo };
  });
  calcularFormula({ unidadTotal: d.unidadTotal, cantidadBase: d.cantidadBase }, comps, d.cantidadBase, u);

  const f = (await c.query<{ id: string }>(
    `INSERT INTO core.formula_maestra (codigo, version, nombre, forma_farmaceutica, via_aplicacion, unidad_total, cantidad_base, vigencia_meses, pao_meses,
       conservacion, advertencias, instrucciones, producto_id, creado_por, magistral)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
    [codigo, version, d.nombre, d.formaFarmaceutica, d.viaAplicacion, d.unidadTotal, d.cantidadBase, d.vigenciaMeses, d.paoMeses,
      d.conservacion, d.advertencias, d.instrucciones, d.productoId, usuarioId, magistral])).rows[0];
  for (const [orden, x] of comps.entries()) {
    await c.query('INSERT INTO core.formula_componente (formula_id, orden, insumo_id, modo, valor, unidad, es_activo) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [f.id, orden, x.insumo.id, x.modo, x.valor, x.unidad, x.esActivo]);
  }
  return f.id;
}

async function leerFormula(id: string) {
  const f = await uno<Record<string, unknown> & { codigo: string }>(
    `SELECT f.id, f.codigo, f.version, f.nombre, f.forma_farmaceutica AS "formaFarmaceutica", f.via_aplicacion AS "viaAplicacion",
            f.unidad_total AS "unidadTotal", f.cantidad_base AS "cantidadBase", f.vigencia_meses AS "vigenciaMeses", f.pao_meses AS "paoMeses",
            f.conservacion, f.advertencias, f.instrucciones, f.producto_id AS "productoId", p.nombre AS producto, f.estado,
            f.creado_en AS "creadoEn", u.nombre AS "creadoPor"
       FROM core.formula_maestra f LEFT JOIN core.producto p ON p.id = f.producto_id JOIN core.usuario u ON u.id = f.creado_por WHERE f.id = $1`, [id]);
  if (!f) return null;
  const comps = await componentesDe(id);
  return { ...f, cantidadBase: num(f.cantidadBase as string),
    componentes: comps.map((c) => ({ insumoId: c.insumo_id, insumo: c.nombre, modo: c.modo, valor: num(c.valor), unidad: c.unidad, esActivo: c.es_activo, unidadInventario: c.unidad_inventario })) };
}

type Actor = { id: string; agenciaId: string; permisos: Set<string> };
const esDeSuAgencia = (u: Actor, agenciaId: string) => agenciaId === u.agenciaId || u.permisos.has('agencias.consolidado');

/** Crea la orden (PENDIENTE) con su consumo teórico: a demanda (ítem de una receta) o anticipada (lote para stock). */
export async function crearOrden(c: Cliente, u: Actor, d: z.infer<typeof NuevaPreparacion>): Promise<{ id: string; codigo: string }> {
  let formulaId = d.formulaId ?? null, pacienteId: string | null = null, indicaciones = '', precio: number | null = null;
  if (d.composicion) ({ id: formulaId, precio } = await formulaMagistral(c, d.composicion, u.id));
  const cantidadTotal = d.composicion?.cantidad ?? d.cantidadTotal!;
  if (d.tipo === 'DEMANDA') {
    const it = (await c.query<{ receta_id: string; estado: string; vencida: boolean; agencia_id: string; paciente_id: string; requiere_preparacion: boolean; producto_id: string | null; indicaciones: string; tipo: string }>(
      `SELECT i.receta_id, r.estado, r.vigente_hasta < core.hoy_lima() AS vencida, r.agencia_id, r.paciente_id, i.requiere_preparacion, i.producto_id, i.indicaciones, i.tipo
         FROM core.receta_medica_item i JOIN core.receta_medica r ON r.id = i.receta_id WHERE i.id = $1`, [d.recetaItemId])).rows[0];
    if (!it) throw fallo(422, 'ITEM_INEXISTENTE', 'El ítem de la receta no existe.');
    if (!it.requiere_preparacion) throw fallo(422, 'NO_REQUIERE_PREPARACION', 'Ese ítem es un producto terminado: no se prepara.');
    if (it.estado !== 'REGISTRADA') throw fallo(409, 'RECETA_NO_VIGENTE', `La receta está ${it.estado.toLowerCase()}.`);
    if (it.vencida) throw fallo(409, 'RECETA_VENCIDA', 'La receta ya venció: pide una receta nueva al paciente.');
    if (it.agencia_id !== u.agenciaId && !u.permisos.has('agencias.consolidado')) throw fallo(403, 'SIN_ACCESO_AGENCIA', 'La receta es de otra agencia.');
    // Producto elaborado: su fórmula vigente, salvo que se indique otra.
    if (!formulaId && it.producto_id) formulaId = (await c.query<{ id: string }>("SELECT id FROM core.formula_maestra WHERE producto_id = $1 AND estado = 'VIGENTE'", [it.producto_id])).rows[0]?.id ?? null;
    if (!formulaId) throw fallo(422, 'SIN_FORMULA', 'Elige la fórmula maestra o arma la composición (envase, sustancias y base).');
    pacienteId = it.paciente_id; indicaciones = it.indicaciones;
  }
  const f = (await c.query<{ id: string; estado: string; unidad_total: string; cantidad_base: string; producto_id: string | null; nombre: string }>(
    'SELECT id, estado, unidad_total, cantidad_base, producto_id, nombre FROM core.formula_maestra WHERE id = $1', [formulaId])).rows[0];
  if (!f) throw fallo(422, 'FORMULA_INEXISTENTE', 'La fórmula no existe.');
  if (f.estado !== 'VIGENTE') throw fallo(409, 'FORMULA_ARCHIVADA', `${f.nombre}: usa la versión vigente de la fórmula.`);
  if (d.tipo === 'ANTICIPADA' && !f.producto_id) throw fallo(422, 'SIN_PRODUCTO', 'Una producción anticipada necesita que la fórmula tenga su producto de venta (para el stock).');
  // El consumo teórico se calcula y se guarda ahora: la orden no cambia si después editan la fórmula.
  const lineas = calcularFormula({ unidadTotal: f.unidad_total, cantidadBase: num(f.cantidad_base) }, aCalc(await componentesDe(f.id, c)), cantidadTotal, await unidades(c))
    .map((l) => ({ ...l, cantidad: l.modo === 'FIJO' ? r6(l.cantidad * d.unidades) : l.cantidad }));
  const almacen = await almacenDeAgencia(c, u.agenciaId, 'INSUMOS');
  const n = (await c.query<{ n: string }>("SELECT nextval('core.preparacion_correlativo_seq') n")).rows[0].n;
  const o = (await c.query<{ id: string; codigo: string }>(
    `INSERT INTO core.orden_preparacion (codigo, numero, tipo, receta_item_id, paciente_id, formula_id, agencia_id, almacen_insumos_id, cantidad_total, unidad, unidades, indicaciones, creado_por, precio)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, codigo`,
    [`PRE-${String(n).padStart(6, '0')}`, n, d.tipo, d.recetaItemId ?? null, pacienteId, f.id, u.agenciaId, almacen, cantidadTotal, f.unidad_total, d.unidades, indicaciones, u.id, precio])).rows[0];
  for (const l of lineas) {
    await c.query(`INSERT INTO core.orden_preparacion_consumo (orden_id, insumo_id, modo, es_activo, cantidad_teorica, unidad) VALUES ($1,$2,$3,$4,$5,$6)`,
      [o.id, l.insumoId, l.modo, l.esActivo, l.cantidad.toFixed(6), l.unidad]);
  }
  return o;
}

/**
 * Aprueba una receta preparada sin la firma del Q.F. (permiso «recetas_medicas.aprobar»); queda anotado quién lo hizo.
 * Si ya se cobró, solo esperaba esto: se entrega. La producción anticipada sí exige la firma.
 */
export async function aprobarReceta(c: Cliente, u: { nombre: string }, id: string): Promise<{ codigo: string; estado: string } | undefined> {
  return (await c.query<{ codigo: string; estado: string }>(
    `UPDATE core.orden_preparacion o SET verificado_en = now(), actualizado_en = now(), checklist = checklist || jsonb_build_object('sinFirma', true, 'aprobadaPor', $2::text),
            estado = CASE WHEN EXISTS (SELECT 1 FROM core.venta_detalle d JOIN core.venta v ON v.id = d.venta_id WHERE d.orden_preparacion_id = o.id AND v.estado = 'CONFIRMADA')
                          THEN 'ENTREGADA' ELSE 'VERIFICADA' END
      WHERE o.id = $1 AND o.estado = 'PREPARADA' AND o.tipo = 'DEMANDA' RETURNING o.codigo, o.estado`, [id, u.nombre])).rows[0];
}

/** Descuenta insumos y envases (lotes FEFO vigentes), costea y fija FF/FV: EN_PREPARACION → PREPARADA. */
export async function registrarConsumo(c: Cliente, u: Actor, id: string, lineasReales: Array<{ consumoId: number; cantidadReal: number }> | null, justificacion: string) {
  const o = (await c.query<{ codigo: string; estado: string; agencia_id: string; almacen_insumos_id: string; vigencia: number; unidades: number }>(
    `SELECT o.codigo, o.estado, o.agencia_id, o.almacen_insumos_id, f.vigencia_meses AS vigencia, o.unidades
       FROM core.orden_preparacion o JOIN core.formula_maestra f ON f.id = o.formula_id WHERE o.id = $1 FOR UPDATE OF o`, [id])).rows[0];
  if (!o) throw fallo(404, 'NO_ENCONTRADO', 'La preparación no existe.');
  if (!esDeSuAgencia(u, o.agencia_id)) throw fallo(403, 'SIN_ACCESO_AGENCIA', 'La preparación es de otra agencia.');
  if (o.estado !== 'EN_PREPARACION') throw fallo(409, 'ESTADO_INVALIDO', 'Primero inicia la preparación (y solo se registra el consumo una vez).');
  const lineas = (await c.query<{ id: string; insumo_id: string; cantidad_teorica: string }>('SELECT id, insumo_id, cantidad_teorica FROM core.orden_preparacion_consumo WHERE orden_id = $1 ORDER BY id', [id])).rows;
  // Sin líneas (receta registrada en el mostrador) se toma el consumo teórico de la composición.
  const reales = lineasReales ?? lineas.map((l) => ({ consumoId: Number(l.id), cantidadReal: num(l.cantidad_teorica) }));
  if (reales.length !== lineas.length || !lineas.every((l) => reales.some((x) => x.consumoId === Number(l.id)))) {
    throw fallo(422, 'LINEAS_INCOMPLETAS', 'Indica el consumo real de cada insumo de la preparación.');
  }
  const tol = num((await c.query<{ v: string }>("SELECT valor v FROM core.parametro WHERE clave = 'preparacion_tolerancia_consumo'")).rows[0]?.v ?? '0.10');
  const fueraDeTolerancia = lineas.some((l) => {
    const teo = num(l.cantidad_teorica), real = reales.find((x) => x.consumoId === Number(l.id))!.cantidadReal;
    return teo > 0 ? Math.abs(real - teo) / teo > tol + 1e-9 : real > 0;
  });
  if (fueraDeTolerancia && justificacion.length < 5) {
    throw fallo(422, 'JUSTIFICACION_REQUERIDA', `El consumo real difiere más de ${Math.round(tol * 100)} % del teórico: justifica la diferencia.`);
  }
  const hoy = (await c.query<{ h: string }>('SELECT core.hoy_lima()::text h')).rows[0].h;
  let costoInsumos = 0, vencLotes: string | null = null;
  for (const l of lineas) {
    const real = r6(reales.find((x) => x.consumoId === Number(l.id))!.cantidadReal);
    const ins = (await c.query<{ nombre: string; stock: string; cpp: string; maneja_stock: boolean }>('SELECT nombre, stock, cpp, maneja_stock FROM core.insumo WHERE id = $1 FOR UPDATE', [l.insumo_id])).rows[0];
    const usados: Array<{ lote: string; venceEn: string | null; cantidad: number }> = [];
    // Sin «maneja stock» (sustancias, bases, envases por ahora): se registra lo usado, sin lotes ni kárdex.
    if (real > 0 && ins.maneja_stock) {
      const lotes = (await c.query<{ lote: string; vence_en: string | null; saldo: string }>(
        `SELECT lote, vence_en::text, sum(saldo) saldo FROM core.lote_insumo WHERE insumo_id = $1 AND almacen_id = $2 AND saldo > 0
           AND (vence_en IS NULL OR vence_en >= core.hoy_lima()) GROUP BY lote, vence_en ORDER BY vence_en NULLS LAST, lote`, [l.insumo_id, o.almacen_insumos_id])).rows;
      const disp = lotes.reduce((s, x) => s + num(x.saldo), 0);
      if (disp + 1e-6 < real) throw fallo(409, 'STOCK_INSUFICIENTE', `${ins.nombre}: hay ${r6(disp)} vigente(s) en el almacén de la agencia y se necesitan ${real}.`);
      let resto = real, stock = num(ins.stock);
      const cpp = num(ins.cpp);
      for (const x of lotes) {
        if (resto <= 1e-6) break;
        const toma = r6(Math.min(num(x.saldo), resto));
        stock = r6(stock - toma);
        await c.query(`INSERT INTO core.movimiento_inventario
            (tipo,item_tipo,insumo_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,registrado_por,almacen_id,lote,vence_en,motivo_tipo)
          VALUES ('CONSUMO_PREPARACION','INSUMO',$1,$2,$3,$4,$5,$6,$7,$4,$8,$9,$10,$11,'CONSUMO')`,
          [l.insumo_id, o.codigo, (-toma).toFixed(6), cpp.toFixed(6), (-toma * cpp).toFixed(4), stock.toFixed(6), (stock * cpp).toFixed(4), u.id, o.almacen_insumos_id, x.lote, x.vence_en]);
        usados.push({ lote: x.lote, venceEn: x.vence_en, cantidad: toma });
        if (x.vence_en && (!vencLotes || x.vence_en < vencLotes)) vencLotes = x.vence_en;
        resto = r6(resto - toma);
      }
      await c.query('UPDATE core.insumo SET stock = $1, actualizado_en = now() WHERE id = $2', [stock.toFixed(6), l.insumo_id]);
      costoInsumos += real * cpp;
    }
    await c.query('UPDATE core.orden_preparacion_consumo SET cantidad_real = $2, costo_unitario = $3, lotes = $4 WHERE id = $1',
      [l.id, real.toFixed(6), num(ins.cpp).toFixed(6), JSON.stringify(usados)]);
  }
  const mo = num((await c.query<{ v: string }>("SELECT valor v FROM core.parametro WHERE clave = 'preparacion_mano_obra'")).rows[0]?.v ?? '0');
  // FV: FF + vigencia, pero nunca después del primer lote de insumo que vence.
  const porVigencia = (await c.query<{ d: string }>("SELECT ($1::date + make_interval(months => $2))::date::text d", [hoy, o.vigencia])).rows[0].d;
  const fv = vencLotes && vencLotes < porVigencia ? vencLotes : porVigencia;
  await c.query(`UPDATE core.orden_preparacion SET estado = 'PREPARADA', fecha_elaboracion = $2, fecha_vencimiento = $3, lote = codigo,
                   costo_insumos = $4::numeric, costo_mano_obra = $5::numeric, costo_total = $4::numeric + $5::numeric,
                   checklist = checklist || jsonb_build_object('justificacionConsumo', $6::text), actualizado_en = now() WHERE id = $1`,
    [id, hoy, fv, r4(costoInsumos).toFixed(4), r4(mo).toFixed(4), justificacion]);
  return { codigo: o.codigo, fv, limitadoPorLote: fv !== porVigencia };
}

export async function rutasPreparaciones(app: FastifyInstance) {
  /** Ver la preparación y su etiqueta: Producción, o quien atiende la receta en el mostrador (la imprime al entregar). */
  const puedeVer = (req: FastifyRequest, reply: FastifyReply) => req.usuario!.permisos.has('recetas_medicas.ver') || exigir(req, reply, 'produccion.ver');
  const deMiAgencia = (req: FastifyRequest, agenciaId: string) => esDeSuAgencia(req.usuario!, agenciaId);
  /* ---------------------------------------------------------------- fórmulas */
  app.get('/formulas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas.ver')) return;
    const { todas } = req.query as { todas?: string };
    return q(`SELECT f.id, f.codigo, f.version, f.nombre, f.forma_farmaceutica AS "formaFarmaceutica", f.via_aplicacion AS "viaAplicacion",
                     f.unidad_total AS "unidadTotal", f.cantidad_base AS "cantidadBase", f.vigencia_meses AS "vigenciaMeses", f.estado,
                     f.producto_id AS "productoId", p.nombre AS producto,
                     (SELECT count(*)::int FROM core.formula_componente c WHERE c.formula_id = f.id) AS componentes,
                     (SELECT string_agg(i.nombre, ' + ' ORDER BY c.orden) FROM core.formula_componente c JOIN core.insumo i ON i.id = c.insumo_id
                       WHERE c.formula_id = f.id AND c.es_activo) AS activos
                FROM core.formula_maestra f LEFT JOIN core.producto p ON p.id = f.producto_id
               WHERE ($1 OR f.estado = 'VIGENTE') AND NOT f.magistral ORDER BY f.nombre, f.version DESC`, [todas === '1']);
  });

  app.get('/formulas/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas.ver')) return;
    const { id } = req.params as { id: string };
    const f = uuidOk(id) ? await leerFormula(id) : null;
    if (!f) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La fórmula no existe.'));
    const versiones = await q(`SELECT id, version, estado, creado_en AS "creadoEn" FROM core.formula_maestra WHERE codigo = $1 ORDER BY version DESC`, [f.codigo]);
    return { ...f, versiones };
  });

  app.post('/formulas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas.editar')) return;
    const p = Formula.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    return responder(reply, async () => {
      const r = await tx(async (c) => {
        const codigo = 'FM-' + String((await c.query<{ n: string }>("SELECT nextval('core.formula_correlativo_seq') n")).rows[0].n).padStart(4, '0');
        return { id: await guardarVersion(c, p.data, codigo, 1, req.usuario!.id), codigo };
      });
      await auditar({ ...actor(req), accion: 'FORMULA_CREADA', entidad: 'formula', entidadId: r.id, detalle: { codigo: r.codigo, nombre: p.data.nombre, componentes: p.data.componentes.length }, ip: req.ip });
      return reply.code(201).send({ id: r.id, codigo: r.codigo, version: 1 });
    });
  });

  // Editar = versión nueva. La anterior queda archivada; las preparaciones ya creadas conservan la suya.
  app.put('/formulas/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas.editar')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La fórmula no existe.'));
    const p = Formula.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    return responder(reply, async () => {
      const r = await tx(async (c) => {
        const actual = (await c.query<{ codigo: string; version: number; estado: string }>('SELECT codigo, version, estado FROM core.formula_maestra WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!actual) throw fallo(404, 'NO_ENCONTRADO', 'La fórmula no existe.');
        if (actual.estado !== 'VIGENTE') throw fallo(409, 'VERSION_ARCHIVADA', 'Solo se edita la versión vigente.');
        await c.query("UPDATE core.formula_maestra SET estado = 'ARCHIVADA' WHERE id = $1", [id]);
        const version = actual.version + 1;
        return { id: await guardarVersion(c, p.data, actual.codigo, version, req.usuario!.id), codigo: actual.codigo, version };
      });
      await auditar({ ...actor(req), accion: 'FORMULA_VERSIONADA', entidad: 'formula', entidadId: r.id, detalle: { codigo: r.codigo, version: r.version, anterior: id }, ip: req.ip });
      return r;
    });
  });

  app.post('/formulas/:id/calcular', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas.ver')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ cantidad: z.number().positive().max(100_000) }).safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Indica la cantidad a preparar.'));
    const f = await uno<{ unidad_total: string; cantidad_base: string }>('SELECT unidad_total, cantidad_base FROM core.formula_maestra WHERE id = $1', [id]);
    if (!f) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La fórmula no existe.'));
    return responder(reply, async () => calcularFormula({ unidadTotal: f.unidad_total, cantidadBase: num(f.cantidad_base) }, aCalc(await componentesDe(id)), p.data.cantidad, await unidades()));
  });

  /* ----------------------------------------------------------- preparaciones */
  app.get('/preparaciones', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'produccion.ver')) return;
    const u = req.usuario!;
    const { estado = '', q: texto = '' } = req.query as { estado?: string; q?: string };
    const t = String(texto).trim().toLowerCase().slice(0, 80);
    return q(`SELECT o.id, o.codigo, o.numero, o.tipo, o.estado, o.cantidad_total AS "cantidadTotal", o.unidad, o.unidades,
                     o.fecha_elaboracion::text AS "fechaElaboracion", o.fecha_vencimiento::text AS "fechaVencimiento", o.creado_en AS "creadoEn",
                     f.nombre AS formula, f.codigo AS "formulaCodigo", f.version, f.forma_farmaceutica AS "formaFarmaceutica",
                     trim(p.apellidos || ' ' || p.nombres) AS paciente, r.codigo AS receta, a.nombre AS agencia,
                     up.nombre AS preparador, uq.nombre AS qf
                FROM core.orden_preparacion o JOIN core.formula_maestra f ON f.id = o.formula_id JOIN core.agencia a ON a.id = o.agencia_id
                LEFT JOIN core.paciente p ON p.id = o.paciente_id
                LEFT JOIN core.receta_medica_item ri ON ri.id = o.receta_item_id LEFT JOIN core.receta_medica r ON r.id = ri.receta_id
                LEFT JOIN core.usuario up ON up.id = o.preparador_id LEFT JOIN core.usuario uq ON uq.id = o.qf_id
               WHERE ($1 OR o.agencia_id::text = $2) AND ($3 = '' OR o.estado = $3)
                 AND ($4 = '' OR o.codigo ILIKE '%' || $4 || '%' OR lower(f.nombre) LIKE '%' || $4 || '%' OR lower(coalesce(p.apellidos || ' ' || p.nombres, '')) LIKE '%' || $4 || '%')
               ORDER BY CASE o.estado WHEN 'PREPARADA' THEN 0 WHEN 'EN_PREPARACION' THEN 1 WHEN 'PENDIENTE' THEN 2 ELSE 3 END, o.creado_en DESC LIMIT 300`,
      [u.permisos.has('agencias.consolidado'), u.agenciaId, ['PENDIENTE', 'EN_PREPARACION', 'PREPARADA', 'VERIFICADA', 'RECHAZADA', 'ENTREGADA', 'ANULADA'].includes(estado) ? estado : '', t]);
  });

  app.get('/preparaciones/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!puedeVer(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    const o = await uno<Record<string, unknown>>(
      `SELECT o.id, o.codigo, o.numero, o.tipo, o.estado, o.cantidad_total AS "cantidadTotal", o.unidad, o.unidades, o.indicaciones, o.lote,
              o.fecha_elaboracion::text AS "fechaElaboracion", o.fecha_vencimiento::text AS "fechaVencimiento", o.checklist->>'aprobadaPor' AS "aprobadaPor",
              o.observacion_calidad AS "observacionCalidad", o.verificado_en AS "verificadoEn", o.motivo_anulacion AS "motivoAnulacion",
              o.costo_insumos AS "costoInsumos", o.costo_mano_obra AS "costoManoObra", o.costo_total AS "costoTotal", o.creado_en AS "creadoEn",
              o.precio, f.magistral, f.id AS "formulaId", f.nombre AS formula, f.codigo AS "formulaCodigo", f.version, f.forma_farmaceutica AS "formaFarmaceutica", f.instrucciones,
              f.vigencia_meses AS "vigenciaMeses", trim(p.apellidos || ' ' || p.nombres) AS paciente, p.id AS "pacienteId",
              r.codigo AS receta, r.id AS "recetaId", a.nombre AS agencia, up.nombre AS preparador, uq.nombre AS qf, uc.nombre AS "creadoPor",
              (o.agencia_id::text = $2 OR $3) AS "deMiAgencia"
         FROM core.orden_preparacion o JOIN core.formula_maestra f ON f.id = o.formula_id JOIN core.agencia a ON a.id = o.agencia_id
         LEFT JOIN core.paciente p ON p.id = o.paciente_id LEFT JOIN core.receta_medica_item ri ON ri.id = o.receta_item_id
         LEFT JOIN core.receta_medica r ON r.id = ri.receta_id LEFT JOIN core.usuario up ON up.id = o.preparador_id
         LEFT JOIN core.usuario uq ON uq.id = o.qf_id JOIN core.usuario uc ON uc.id = o.creado_por WHERE o.id = $1`,
      [id, req.usuario!.agenciaId, req.usuario!.permisos.has('agencias.consolidado')]);
    if (!o) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    const consumo = await q<Record<string, string>>(
      `SELECT c.id, c.insumo_id AS "insumoId", i.nombre AS insumo, c.modo, c.es_activo AS "esActivo", c.cantidad_teorica AS teorica, c.cantidad_real AS real,
              c.unidad, c.costo_unitario AS "costoUnitario", c.lotes,
              (SELECT fc.valor FROM core.formula_componente fc JOIN core.orden_preparacion o ON o.formula_id = fc.formula_id
                WHERE o.id = c.orden_id AND fc.insumo_id = c.insumo_id AND fc.modo = 'PORCENTAJE' AND c.modo = 'PORCENTAJE' LIMIT 1) AS porcentaje
         FROM core.orden_preparacion_consumo c JOIN core.insumo i ON i.id = c.insumo_id
        WHERE c.orden_id = $1 ORDER BY c.id`, [id]);
    const impresiones = await q(`SELECT e.copias, e.motivo, e.impreso_en AS "impresoEn", u.nombre AS usuario FROM core.etiqueta_impresion e
                                   JOIN core.usuario u ON u.id = e.usuario_id WHERE e.orden_id = $1 ORDER BY e.impreso_en`, [id]);
    return proyectarCostos(req.usuario!, {
      ...o, cantidadTotal: num(o.cantidadTotal as string), precio: o.precio === null ? null : num(o.precio as string), costoInsumos: num(o.costoInsumos as string), costoManoObra: num(o.costoManoObra as string), costoTotal: num(o.costoTotal as string),
      consumo: consumo.map((c) => ({ ...c, id: Number(c.id), porcentaje: c.porcentaje === null ? null : num(c.porcentaje), teorica: num(c.teorica), real: c.real === null ? null : num(c.real), costoUnitario: c.costoUnitario === null ? null : num(c.costoUnitario) })),
      impresiones,
    });
  });

  app.post('/preparaciones', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'produccion.planificar')) return;
    const p = NuevaPreparacion.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data;
    const u = req.usuario!;
    return responder(reply, async () => {
      const r = await tx((c) => crearOrden(c, u, d));
      await auditar({ ...actor(req), accion: 'PREPARACION_CREADA', entidad: 'preparacion', entidadId: r.id, detalle: { codigo: r.codigo, tipo: d.tipo, cantidad: d.composicion?.cantidad ?? d.cantidadTotal, magistral: Boolean(d.composicion) }, ip: req.ip });
      return reply.code(201).send({ id: r.id, codigo: r.codigo, estado: 'PENDIENTE' });
    });
  });


  app.post('/preparaciones/:id/iniciar', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'produccion.ejecutar')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    const o = await uno<{ agencia_id: string }>('SELECT agencia_id FROM core.orden_preparacion WHERE id = $1', [id]);
    if (!o) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    if (!deMiAgencia(req, o.agencia_id)) return reply.code(403).send(error(403, 'SIN_ACCESO_AGENCIA', 'La preparación es de otra agencia.'));
    const r = await uno(`UPDATE core.orden_preparacion SET estado = 'EN_PREPARACION', preparador_id = $2, actualizado_en = now() WHERE id = $1 AND estado = 'PENDIENTE' RETURNING id`, [id, req.usuario!.id]);
    if (!r) return reply.code(409).send(error(409, 'ESTADO_INVALIDO', 'Solo se inicia una preparación pendiente.'));
    await auditar({ ...actor(req), accion: 'PREPARACION_INICIADA', entidad: 'preparacion', entidadId: id, ip: req.ip });
    return { id, estado: 'EN_PREPARACION' };
  });

  /**
   * Registrar el consumo real: descuenta insumos y envases del almacén de la agencia (lotes FEFO, nunca vencidos),
   * calcula el costo, fija la fecha de elaboración (FF) y el vencimiento (FV = la más temprana entre FF + vigencia
   * de la fórmula y el vencimiento de los lotes usados).
   */
  app.post('/preparaciones/:id/consumo', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'produccion.ejecutar')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    const p = z.object({
      lineas: z.array(z.object({ consumoId: z.number().int().positive(), cantidadReal: z.number().min(0).max(1_000_000) })).min(1),
      justificacion: z.string().trim().max(300).default(''),
    }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const u = req.usuario!;
    return responder(reply, async () => {
      const r = await tx((c) => registrarConsumo(c, u, id, p.data.lineas, p.data.justificacion));
      invalidar('cat:');
      await auditar({ ...actor(req), accion: 'PREPARACION_CONSUMO', entidad: 'preparacion', entidadId: id, detalle: { codigo: r.codigo, fechaVencimiento: r.fv, justificacion: p.data.justificacion }, ip: req.ip });
      return { id, estado: 'PREPARADA', fechaVencimiento: r.fv, vencimientoPorLote: r.limitadoPorLote };
    });
  });

  /**
   * Verificación del Q.F. (RF-22): checklist de calidad y firma con su propia clave (no basta la sesión abierta).
   * Aprobada → VERIFICADA (y, si es anticipada, el lote entra al stock vendible). Rechazada → RECHAZADA.
   */
  app.post('/preparaciones/:id/verificar', { preHandler: autenticar, config: { rateLimit: { max: Number(process.env.LOGIN_RATE_MAX ?? 8), timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!exigir(req, reply, 'produccion.verificar')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    const p = z.object({
      clave: z.string().min(1, 'Escribe tu contraseña para firmar').max(128),
      aprobado: z.boolean(),
      checklist: z.record(z.boolean()).default({}),
      observacion: z.string().trim().max(500).default(''),
    }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const u = req.usuario!;
    const cuenta = await uno<{ clave_hash: string }>('SELECT clave_hash FROM core.usuario WHERE id = $1', [u.id]);
    if (!cuenta || !verificarClave(p.data.clave, cuenta.clave_hash)) {
      await auditar({ ...actor(req), accion: 'FIRMA_QF_FALLIDA', entidad: 'preparacion', entidadId: id, ip: req.ip });
      return reply.code(403).send(error(403, 'FIRMA_INVALIDA', 'La contraseña no es correcta: la preparación no se firmó.'));
    }
    if (p.data.aprobado && Object.values(p.data.checklist).some((v) => !v)) {
      return reply.code(422).send(error(422, 'CHECKLIST_INCOMPLETO', 'Para aprobar, todos los puntos del checklist deben estar conformes.'));
    }
    if (!p.data.aprobado && p.data.observacion.length < 5) return reply.code(422).send(error(422, 'OBSERVACION_REQUERIDA', 'Explica por qué se rechaza la preparación.'));
    return responder(reply, async () => {
      const r = await tx(async (c) => {
        const o = (await c.query<{ codigo: string; estado: string; agencia_id: string; tipo: string; unidades: number; costo_total: string; fecha_vencimiento: string; producto_id: string | null }>(
          `SELECT o.codigo, o.estado, o.agencia_id, o.tipo, o.unidades, o.costo_total, o.fecha_vencimiento::text, f.producto_id
             FROM core.orden_preparacion o JOIN core.formula_maestra f ON f.id = o.formula_id WHERE o.id = $1 FOR UPDATE OF o`, [id])).rows[0];
        if (!o) throw fallo(404, 'NO_ENCONTRADO', 'La preparación no existe.');
        if (!deMiAgencia(req, o.agencia_id)) throw fallo(403, 'SIN_ACCESO_AGENCIA', 'La preparación es de otra agencia.');
        if (o.estado !== 'PREPARADA') throw fallo(409, 'ESTADO_INVALIDO', 'Solo se verifica una preparación con su consumo registrado.');
        await c.query(`UPDATE core.orden_preparacion SET estado = $2, qf_id = $3, verificado_en = now(), checklist = checklist || $4::jsonb,
                         observacion_calidad = $5, actualizado_en = now() WHERE id = $1`,
          [id, p.data.aprobado ? 'VERIFICADA' : 'RECHAZADA', u.id, JSON.stringify(p.data.checklist), p.data.observacion]);
        // Ya cobrada en el punto de venta: solo esperaba la firma, se entrega.
        if (p.data.aprobado) await c.query(`UPDATE core.orden_preparacion o SET estado = 'ENTREGADA' WHERE o.id = $1 AND EXISTS (
          SELECT 1 FROM core.venta_detalle d JOIN core.venta v ON v.id = d.venta_id WHERE d.orden_preparacion_id = o.id AND v.estado = 'CONFIRMADA')`, [id]);
        // Producción anticipada liberada: el lote entra al stock vendible de la agencia con su FF/FV.
        if (p.data.aprobado && o.tipo === 'ANTICIPADA' && o.producto_id) {
          const alm = await almacenDeAgencia(c, o.agencia_id, 'PRODUCTOS');
          const pr = (await c.query<{ stock: string }>('SELECT stock FROM core.producto WHERE id = $1 FOR UPDATE', [o.producto_id])).rows[0];
          const nuevo = r6(num(pr.stock) + o.unidades), cu = num(o.costo_total) / o.unidades;
          await c.query(`INSERT INTO core.movimiento_inventario
              (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,registrado_por,almacen_id,lote,vence_en)
            VALUES ('INGRESO_PRODUCCION','PRODUCTO',$1,$2,$3,$4,$5,$6,$7,$4,$8,$9,$2,$10)`,
            [o.producto_id, o.codigo, o.unidades, cu.toFixed(6), (o.unidades * cu).toFixed(4), nuevo.toFixed(6), (nuevo * cu).toFixed(4), u.id, alm, o.fecha_vencimiento]);
          await c.query('UPDATE core.producto SET stock = $1 WHERE id = $2', [nuevo.toFixed(6), o.producto_id]);
        }
        return o.codigo;
      });
      invalidar('cat:');
      await auditar({ ...actor(req), accion: p.data.aprobado ? 'PREPARACION_VERIFICADA' : 'PREPARACION_RECHAZADA', entidad: 'preparacion', entidadId: id,
        detalle: { codigo: r, checklist: p.data.checklist, observacion: p.data.observacion }, ip: req.ip });
      return { id, estado: p.data.aprobado ? 'VERIFICADA' : 'RECHAZADA' };
    });
  });

  /** Aprobar sin firma una receta que quedó «por aprobar» (la registró alguien sin el permiso). */
  app.post('/preparaciones/:id/aprobar', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.aprobar')) return;
    const { id } = req.params as { id: string };
    const o = uuidOk(id) ? await uno<{ agencia_id: string }>('SELECT agencia_id FROM core.orden_preparacion WHERE id = $1', [id]) : null;
    if (!o) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    if (!deMiAgencia(req, o.agencia_id)) return reply.code(403).send(error(403, 'SIN_ACCESO_AGENCIA', 'La preparación es de otra agencia.'));
    const r = await tx((c) => aprobarReceta(c, req.usuario!, id));
    if (!r) return reply.code(409).send(error(409, 'NO_APROBABLE', 'Solo se aprueba una receta preparada que está por aprobar.'));
    invalidar('cat:');
    await auditar({ ...actor(req), accion: 'RECETA_APROBADA', entidad: 'preparacion', entidadId: id, detalle: { codigo: r.codigo }, ip: req.ip });
    return { id, estado: r.estado };
  });

  app.post('/preparaciones/:id/anular', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'produccion.planificar')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ motivo: z.string().trim().min(5, 'Escribe el motivo (mínimo 5 caracteres)').max(300) }).safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.success ? 'Preparación inválida.' : p.error.issues[0]?.message ?? 'Motivo inválido.'));
    const o = await uno<{ agencia_id: string }>('SELECT agencia_id FROM core.orden_preparacion WHERE id = $1', [id]);
    if (!o) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    if (!deMiAgencia(req, o.agencia_id)) return reply.code(403).send(error(403, 'SIN_ACCESO_AGENCIA', 'La preparación es de otra agencia.'));
    // Con consumo registrado ya hay insumos usados: se rechaza en la verificación, no se anula.
    const r = await uno<{ codigo: string }>(`UPDATE core.orden_preparacion SET estado = 'ANULADA', motivo_anulacion = $2, actualizado_en = now()
                                               WHERE id = $1 AND estado IN ('PENDIENTE','EN_PREPARACION') RETURNING codigo`, [id, p.data.motivo]);
    if (!r) return reply.code(409).send(error(409, 'NO_ANULABLE', 'Solo se anula una preparación sin consumo registrado.'));
    await auditar({ ...actor(req), accion: 'PREPARACION_ANULADA', entidad: 'preparacion', entidadId: id, detalle: { codigo: r.codigo, motivo: p.data.motivo }, ip: req.ip });
    return { id, estado: 'ANULADA' };
  });

  /* ----------------------------------------------------------------- etiqueta */
  // Datos de la etiqueta 80 × 45 mm (informe §5.2). Desde que está preparada se puede ver; se imprime cuando está aprobada o firmada.
  app.get('/preparaciones/:id/etiqueta', { preHandler: autenticar }, async (req, reply) => {
    if (!puedeVer(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    const o = await uno<Record<string, string | number | null>>(
      `SELECT o.numero, o.estado, o.precio, o.cantidad_total, o.unidad, o.indicaciones, o.fecha_elaboracion::text AS ff, o.fecha_vencimiento::text AS fv,
              f.forma_farmaceutica, f.via_aplicacion, f.conservacion, f.advertencias, f.pao_meses, f.unidad_total, f.cantidad_base, f.id AS formula_id,
              trim(p.nombres || ' ' || p.apellidos) AS paciente, p.telefono, a.whatsapp AS whatsapp_agencia, n.whatsapp AS whatsapp_negocio,
              n.nombre AS negocio, n.claim, up.nombre AS preparador, uq.nombre AS qf, uq.cqfp,
              m.nombres AS medico_nombres, m.apellidos AS medico_apellidos
         FROM core.orden_preparacion o JOIN core.formula_maestra f ON f.id = o.formula_id JOIN core.agencia a ON a.id = o.agencia_id
         CROSS JOIN core.negocio n LEFT JOIN core.paciente p ON p.id = o.paciente_id
         LEFT JOIN core.usuario up ON up.id = o.preparador_id LEFT JOIN core.usuario uq ON uq.id = o.qf_id
         LEFT JOIN core.receta_medica_item ri ON ri.id = o.receta_item_id LEFT JOIN core.receta_medica rm ON rm.id = ri.receta_id LEFT JOIN core.medico m ON m.id = rm.medico_id
        WHERE o.id = $1`, [id]);
    if (!o) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    const porAprobar = o.estado === 'PREPARADA';
    if (!porAprobar && o.estado !== 'VERIFICADA' && o.estado !== 'ENTREGADA') return reply.code(409).send(error(409, 'SIN_VERIFICACION', 'La etiqueta existe desde que la preparación está hecha y no fue rechazada.'));
    const comps = await componentesDe(String(o.formula_id));
    const params = Object.fromEntries((await q<{ clave: string; valor: string }>(
      "SELECT clave, valor FROM core.parametro WHERE clave IN ('etiqueta_mostrar_telefono','etiqueta_ancho_mm','etiqueta_alto_mm','etiqueta_clave_precio','etiqueta_qf_responsable')")).map((x) => [x.clave, x.valor]));
    const whatsapp = String(o.whatsapp_agencia || '').replace(/\D/g, '') || String(o.whatsapp_negocio || '').replace(/\D/g, '');
    const rp = String(o.numero).padStart(6, '0');
    // Cada cuadrito del QR mide 0,375 mm (3 puntos exactos a 203 dpi; antes 4): con medidas partidas la térmica los pega entre sí.
    const enlace = whatsapp ? `https://wa.me/${whatsapp}?text=${encodeURIComponent(`Consulta sobre RP ${rp}`)}` : null;
    // El ingeniero aclaró qué es «ABJ» en la muestra: el precio, escrito en letras para que solo lo lea la farmacia.
    const precioLetras = precioEnLetras(o.precio === null ? null : num(o.precio as string), params.etiqueta_clave_precio ?? '');
    const unidad = String(o.unidad).toLowerCase() === 'unidad' ? 'unid.' : String(o.unidad).toLowerCase();
    return {
      rp, precioLetras, medicoNombres: o.medico_nombres ?? '', medicoApellidos: o.medico_apellidos ?? '',
      qr: enlace ? await QRCode.toDataURL(enlace, { errorCorrectionLevel: 'M', margin: 0, scale: 8 }) : null,
      qrMm: enlace ? QRCode.create(enlace, { errorCorrectionLevel: 'M' }).modules.size * 0.375 : 0,
      enlaceWhatsapp: enlace,
      titulo: `${String(o.forma_farmaceutica)} csp ${Number(num(o.cantidad_total))}${unidad}`,
      composicion: composicionEtiqueta(comps.map((c) => ({ nombre: c.nombre, modo: c.modo, valor: num(c.valor), unidad: c.unidad, esActivo: c.es_activo })),
        { unidadTotal: String(o.unidad_total), cantidadBase: num(o.cantidad_base) }),
      via: String(o.via_aplicacion),
      paciente: o.paciente ?? '', telefono: params.etiqueta_mostrar_telefono === 'true' ? (o.telefono ?? '') : '',
      indicaciones: o.indicaciones ?? '', ff: o.ff, fv: o.fv, conservacion: o.conservacion, advertencias: o.advertencias,
      porAprobar,
      // Firme quien firme, la etiqueta lleva al químico responsable de la farmacia; quién firmó o aprobó queda en la preparación.
      qf: porAprobar ? 'POR APROBAR' : params.etiqueta_qf_responsable ? `Q.F. ${params.etiqueta_qf_responsable.replace(/^Q\.?\s*F\.?\s*/i, '')}` : o.qf ? `Q.F. ${o.qf}${o.cqfp ? ` · CQFP ${o.cqfp}` : ''}` : '', pao: o.pao_meses ? `${o.pao_meses}M` : null,
      negocio: o.negocio, claim: o.claim,
      tamano: { anchoMm: num(params.etiqueta_ancho_mm ?? '80') || 80, altoMm: num(params.etiqueta_alto_mm ?? '45') || 45 },
      sinWhatsapp: !enlace,
    };
  });

  // Cada impresión queda registrada; la reimpresión exige permiso (RF-20) y el motivo es opcional: en el mostrador no debe frenar.
  app.post('/preparaciones/:id/etiqueta/impresiones', { preHandler: autenticar }, async (req, reply) => {
    if (!puedeVer(req, reply)) return;
    const { id } = req.params as { id: string };
    const p = z.object({ copias: z.number().int().min(1).max(500).default(1), motivo: z.string().trim().max(200).default('') }).safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Datos inválidos.'));
    const o = await uno<{ estado: string; codigo: string; impresas: string }>(
      `SELECT estado, codigo, (SELECT count(*) FROM core.etiqueta_impresion e WHERE e.orden_id = o.id) impresas FROM core.orden_preparacion o WHERE id = $1`, [id]);
    if (!o) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La preparación no existe.'));
    if (o.estado !== 'VERIFICADA' && o.estado !== 'ENTREGADA') return reply.code(409).send(error(409, 'SIN_VERIFICACION', 'La receta está por aprobar: la etiqueta se imprime cuando alguien con permiso la aprueba.'));
    const reimpresion = Number(o.impresas) > 0;
    if (reimpresion) {
      if (!req.usuario!.permisos.has('etiquetas.reimprimir')) return reply.code(403).send(error(403, 'SIN_PERMISO', 'La etiqueta ya se imprimió: reimprimir requiere el permiso etiquetas.reimprimir.'));
    }
    await q('INSERT INTO core.etiqueta_impresion (orden_id, copias, motivo, usuario_id) VALUES ($1,$2,$3,$4)', [id, p.data.copias, p.data.motivo, req.usuario!.id]);
    await auditar({ ...actor(req), accion: reimpresion ? 'ETIQUETA_REIMPRESA' : 'ETIQUETA_IMPRESA', entidad: 'preparacion', entidadId: id,
      detalle: { codigo: o.codigo, copias: p.data.copias, motivo: p.data.motivo }, ip: req.ip });
    return reply.code(201).send({ ok: true, reimpresion });
  });
}
