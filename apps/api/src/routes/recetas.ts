import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { q, uno, tx, num, type Cliente } from '../db.js';
import { autenticar, exigir, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { cifrar, descifrar, mimeReal } from './sistema.js';

/**
 * Fase 2 · Recetas médicas (RF-13 a RF-15) y flujo E del informe (repetir receta).
 * - La receta se registra en la agencia de trabajo del usuario.
 * - "Requiere preparación" lo decide el servidor (fórmula o producto elaborado).
 * - Diagnóstico cifrado; ver recetas, ver archivos y registrar quedan en la bitácora del paciente.
 * - Una receta no se edita: se anula con motivo y se registra otra (o se repite y se ajusta).
 */

const Item = z.object({
  tipo: z.enum(['PRODUCTO', 'FORMULA']),
  productoId: z.string().uuid().optional(),
  descripcion: z.string().trim().max(500).default(''),
  cantidad: z.number().positive('La cantidad debe ser mayor que cero').max(100_000),
  unidad: z.string().trim().toUpperCase().max(20).default('UNIDAD'),
  indicaciones: z.string().trim().max(500).default(''),
}).refine((i) => i.tipo !== 'PRODUCTO' || i.productoId, { message: 'Elige el producto de cada ítem', path: ['productoId'] })
  .refine((i) => i.tipo !== 'FORMULA' || i.descripcion.length >= 3, { message: 'Describe la fórmula magistral como la indicó el médico', path: ['descripcion'] });

const Receta = z.object({
  pacienteId: z.string().uuid('Elige el paciente'),
  medicoId: z.string().uuid().nullable().optional(),
  fechaReceta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha de la receta inválida'),
  vigenteHasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  diagnostico: z.string().trim().max(500).default(''),
  observaciones: z.string().trim().max(1000).default(''),
  items: z.array(Item).min(1, 'La receta necesita al menos un ítem').max(30),
  recetaOrigenId: z.string().uuid().optional(),
});

const uuidOk = (v: string) => z.string().uuid().safeParse(v).success;
const noExiste = (reply: FastifyReply) => reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La receta no existe.'));
const actor = (req: FastifyRequest) => ({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol });
const bitacora = (pacienteId: string, req: FastifyRequest, accion: 'VER_RECETA' | 'VER_ARCHIVO' | 'REGISTRAR_RECETA') =>
  q('INSERT INTO core.paciente_acceso (paciente_id, usuario_id, accion, ip) VALUES ($1,$2,$3,$4)', [pacienteId, req.usuario!.id, accion, req.ip]);

const fallo = (status: number, codigo: string, mensaje: string) => Object.assign(new Error(mensaje), { status, codigo });
async function responder<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try { return await fn(); } catch (e) {
    const x = e as { status?: number; codigo?: string; message: string };
    if (!x.status) throw e;
    return reply.code(x.status).send(error(x.status, x.codigo ?? 'RECETA_INVALIDA', x.message));
  }
}

/** Receta completa con ítems y archivos (sin datos de los archivos). */
async function leerReceta(id: string) {
  const r = await uno<Record<string, unknown> & { diagnostico_cif: string; paciente_id: string; id: string; codigo: string; medicoId: string | null; observaciones: string }>(
    `SELECT r.id, r.codigo, r.paciente_id, r.estado, r.fecha_receta::text AS "fechaReceta", r.vigente_hasta::text AS "vigenteHasta",
            r.diagnostico_cif, r.observaciones, r.motivo_anulacion AS "motivoAnulacion", r.creado_en AS "creadoEn",
            (r.vigente_hasta < core.hoy_lima()) AS vencida,
            (SELECT codigo FROM core.receta_medica o WHERE o.id = r.receta_origen_id) AS "repiteDe",
            p.codigo AS "pacienteCodigo", trim(p.apellidos || ' ' || p.nombres) AS paciente, p.tipo_doc AS "pacienteTipoDoc", p.nro_doc AS "pacienteDoc",
            m.id AS "medicoId", m.cmp, trim(m.apellidos || ' ' || m.nombres) AS medico, m.especialidad,
            a.nombre AS agencia, u.nombre AS "registradoPor"
       FROM core.receta_medica r
       JOIN core.paciente p ON p.id = r.paciente_id
       LEFT JOIN core.medico m ON m.id = r.medico_id
       JOIN core.agencia a ON a.id = r.agencia_id
       JOIN core.usuario u ON u.id = r.creado_por
      WHERE r.id = $1`, [id]);
  if (!r) return null;
  const items = await q(
    `SELECT i.id, i.tipo, i.producto_id AS "productoId", coalesce(pr.nombre, '') AS producto, pr.codigo AS "productoCodigo",
            i.descripcion, i.cantidad, i.unidad, i.indicaciones, i.requiere_preparacion AS "requierePreparacion",
            (SELECT json_build_object('id', o.id, 'codigo', o.codigo, 'estado', o.estado) FROM core.orden_preparacion o
              WHERE o.receta_item_id = i.id AND o.estado NOT IN ('ANULADA','RECHAZADA') LIMIT 1) AS preparacion
       FROM core.receta_medica_item i LEFT JOIN core.producto pr ON pr.id = i.producto_id
      WHERE i.receta_id = $1 ORDER BY i.orden, i.id`, [id]);
  const archivos = await q(
    `SELECT ra.archivo_id AS id, ra.nombre, f.mime, octet_length(f.datos) AS bytes, ra.subido_en AS "subidoEn", u.nombre AS "subidoPor"
       FROM core.receta_medica_archivo ra JOIN core.archivo f ON f.id = ra.archivo_id JOIN core.usuario u ON u.id = ra.subido_por
      WHERE ra.receta_id = $1 ORDER BY ra.subido_en`, [id]);
  const { diagnostico_cif, ...resto } = r;
  return {
    ...resto, diagnostico: descifrar(diagnostico_cif),
    items: items.map((i) => ({ ...i, cantidad: num(i.cantidad) })),
    archivos: archivos.map((a) => ({ ...a, bytes: Number(a.bytes) })),
  };
}

/** Valida y guarda la receta con sus ítems (la usan Recetas médicas y el punto de venta). Devuelve los ids de los ítems en orden. */
export async function crearReceta(c: Cliente, u: { id: string; agenciaId: string }, d: z.infer<typeof Receta>) {
  const pac = (await c.query<{ estado: string; consentimiento_datos: boolean }>('SELECT estado, consentimiento_datos FROM core.paciente WHERE id = $1', [d.pacienteId])).rows[0];
  if (!pac) throw fallo(422, 'PACIENTE_INEXISTENTE', 'El paciente no existe.');
  if (pac.estado !== 'ACTIVO') throw fallo(409, 'PACIENTE_INACTIVO', 'El paciente está inactivo.');
  // La receta es un dato de salud: sin consentimiento no se registra (Ley 29733).
  if (!pac.consentimiento_datos) throw fallo(409, 'SIN_CONSENTIMIENTO', 'Registra primero el consentimiento de datos del paciente en su ficha.');
  if (d.medicoId && !(await c.query("SELECT 1 FROM core.medico WHERE id = $1 AND estado = 'ACTIVO'", [d.medicoId])).rowCount) throw fallo(422, 'MEDICO_INEXISTENTE', 'El médico no existe o está inactivo.');
  if (d.diagnostico && !d.medicoId) throw fallo(422, 'SIN_MEDICO', 'Una receta con diagnóstico debe indicar el médico.');
  const hoy = (await c.query<{ h: string }>('SELECT core.hoy_lima()::text h')).rows[0].h;
  if (d.fechaReceta > hoy) throw fallo(422, 'FECHA_FUTURA', 'La fecha de la receta no puede ser futura.');
  const dias = num((await c.query<{ v: string }>("SELECT valor v FROM core.parametro WHERE clave = 'receta_vigencia_dias'")).rows[0]?.v ?? '30') || 30;
  const vigente = d.vigenteHasta ?? new Date(Date.parse(d.fechaReceta + 'T12:00:00Z') + dias * 86_400_000).toISOString().slice(0, 10);
  if (vigente < d.fechaReceta) throw fallo(422, 'VIGENCIA_INVALIDA', 'La vigencia no puede ser anterior a la fecha de la receta.');

  // Productos activos; los elaborados requieren preparación (las fórmulas siempre).
  const ids = [...new Set(d.items.filter((i) => i.productoId).map((i) => i.productoId!))];
  const prods = ids.length ? (await c.query<{ id: string; tipo: string; estado: string; unidad: string; nombre: string }>(
    'SELECT id, tipo, estado, unidad, nombre FROM core.producto WHERE id = ANY($1::uuid[])', [ids])).rows : [];
  for (const pid of ids) {
    const x = prods.find((y) => y.id === pid);
    if (!x) throw fallo(422, 'PRODUCTO_INEXISTENTE', 'Un producto de la receta no existe.');
    if (x.estado !== 'ACTIVO') throw fallo(409, 'PRODUCTO_INACTIVO', `${x.nombre} está inactivo.`);
  }

  const r = (await c.query<{ id: string; codigo: string }>(
      `INSERT INTO core.receta_medica (codigo, paciente_id, medico_id, agencia_id, fecha_receta, vigente_hasta, diagnostico_cif, observaciones, receta_origen_id, creado_por)
       VALUES ('RM-' || lpad(nextval('core.receta_medica_correlativo_seq')::text, 6, '0'), $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, codigo`,
      [d.pacienteId, d.medicoId ?? null, u.agenciaId, d.fechaReceta, vigente, cifrar(d.diagnostico), d.observaciones, d.recetaOrigenId ?? null, u.id])).rows[0];
  const items: number[] = [];
    for (const [orden, it] of d.items.entries()) {
      const prod = prods.find((x) => x.id === it.productoId);
      const prepara = it.tipo === 'FORMULA' || prod?.tipo === 'ELABORADO';
      items.push(Number((await c.query<{ id: string }>(
        `INSERT INTO core.receta_medica_item (receta_id, orden, tipo, producto_id, descripcion, cantidad, unidad, indicaciones, requiere_preparacion)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [r.id, orden, it.tipo, it.tipo === 'PRODUCTO' ? it.productoId : null, it.descripcion, it.cantidad.toFixed(4),
          it.tipo === 'PRODUCTO' ? (prod?.unidad ?? it.unidad) : it.unidad, it.indicaciones, prepara])).rows[0].id));
    }
  return { ...r, vigenteHasta: vigente, items };
}

export async function rutasRecetas(app: FastifyInstance) {
  /** Historial del paciente: línea de tiempo, la más reciente primero (RF-14). */
  app.get('/pacientes/:id/recetas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El paciente no existe.'));
    return q(
      `SELECT r.id, r.codigo, r.estado, r.fecha_receta::text AS "fechaReceta", r.vigente_hasta::text AS "vigenteHasta",
              (r.vigente_hasta < core.hoy_lima()) AS vencida, trim(m.apellidos || ' ' || m.nombres) AS medico, m.cmp, a.nombre AS agencia,
              (SELECT count(*)::int FROM core.receta_medica_item i WHERE i.receta_id = r.id) AS items,
              (SELECT count(*)::int FROM core.receta_medica_item i WHERE i.receta_id = r.id AND i.requiere_preparacion) AS preparaciones,
              (SELECT count(*)::int FROM core.receta_medica_archivo f WHERE f.receta_id = r.id) AS archivos,
              (SELECT string_agg(coalesce(pr.nombre, i.descripcion), ' · ' ORDER BY i.orden)
                 FROM core.receta_medica_item i LEFT JOIN core.producto pr ON pr.id = i.producto_id WHERE i.receta_id = r.id) AS resumen
         FROM core.receta_medica r LEFT JOIN core.medico m ON m.id = r.medico_id JOIN core.agencia a ON a.id = r.agencia_id
        WHERE r.paciente_id = $1 ORDER BY r.fecha_receta DESC, r.creado_en DESC LIMIT 200`, [id]);
  });

  /** Bandeja de recetas (por agencia activa salvo consolidado), con búsqueda. */
  app.get('/recetas-medicas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.ver')) return;
    const u = req.usuario!;
    const { q: texto = '', estado = '' } = req.query as { q?: string; estado?: string };
    const t = String(texto).trim().toLowerCase().slice(0, 80);
    return q(
      `SELECT r.id, r.codigo, r.estado, r.fecha_receta::text AS "fechaReceta", (r.vigente_hasta < core.hoy_lima()) AS vencida,
              p.id AS "pacienteId", trim(p.apellidos || ' ' || p.nombres) AS paciente, p.nro_doc AS "pacienteDoc",
              trim(m.apellidos || ' ' || m.nombres) AS medico, m.cmp, a.nombre AS agencia,
              (SELECT count(*)::int FROM core.receta_medica_item i WHERE i.receta_id = r.id AND i.requiere_preparacion) AS preparaciones
         FROM core.receta_medica r JOIN core.paciente p ON p.id = r.paciente_id LEFT JOIN core.medico m ON m.id = r.medico_id
         JOIN core.agencia a ON a.id = r.agencia_id
        WHERE ($1 OR r.agencia_id::text = $2)
          AND ($3 = '' OR r.codigo ILIKE '%' || $3 || '%' OR p.nro_doc LIKE $3 || '%' OR lower(p.apellidos || ' ' || p.nombres) LIKE '%' || $3 || '%' OR m.cmp = $3)
          AND ($4 = '' OR r.estado = $4)
        ORDER BY r.creado_en DESC LIMIT 300`,
      [u.permisos.has('agencias.consolidado'), u.agenciaId, t, ['REGISTRADA', 'ATENDIDA', 'ANULADA'].includes(estado) ? estado : '']);
  });

  app.get('/recetas-medicas/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return noExiste(reply);
    const r = await leerReceta(id);
    if (!r) return noExiste(reply);
    await bitacora(r.paciente_id, req, 'VER_RECETA');
    return r;
  });

  app.post('/recetas-medicas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.registrar')) return;
    const p = Receta.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data;
    const u = req.usuario!;
    return responder(reply, async () => {
      const creada = await tx((c) => crearReceta(c, u, d));
      await bitacora(d.pacienteId, req, 'REGISTRAR_RECETA');
      await auditar({ ...actor(req), accion: d.recetaOrigenId ? 'RECETA_REPETIDA' : 'RECETA_REGISTRADA', entidad: 'receta_medica', entidadId: creada.id,
        detalle: { codigo: creada.codigo, items: d.items.length, medicoId: d.medicoId ?? null }, ip: req.ip });
      return reply.code(201).send({ id: creada.id, codigo: creada.codigo, vigenteHasta: creada.vigenteHasta });
    });
  });

  /**
   * Repetir receta (flujo E): devuelve la receta lista para registrar otra vez, con fecha de hoy.
   * No crea nada: el vendedor ajusta y la registra con POST /recetas-medicas (recetaOrigenId).
   */
  app.get('/recetas-medicas/:id/repetir', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.registrar')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return noExiste(reply);
    const r = await leerReceta(id);
    if (!r) return noExiste(reply);
    await bitacora(r.paciente_id, req, 'VER_RECETA');
    const hoy = (await uno<{ h: string }>('SELECT core.hoy_lima()::text h'))!.h;
    return {
      pacienteId: r.paciente_id, medicoId: r.medicoId ?? null, fechaReceta: hoy, diagnostico: r.diagnostico, observaciones: r.observaciones,
      recetaOrigenId: r.id, repiteDe: r.codigo,
      items: (r.items as Array<Record<string, unknown>>).map((i) => ({ tipo: i.tipo, productoId: i.productoId ?? undefined, producto: i.producto,
        descripcion: i.descripcion, cantidad: i.cantidad, unidad: i.unidad, indicaciones: i.indicaciones, requierePreparacion: i.requierePreparacion })),
    };
  });

  app.post('/recetas-medicas/:id/anular', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.anular')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return noExiste(reply);
    const p = z.object({ motivo: z.string().trim().min(5, 'Escribe el motivo (mínimo 5 caracteres)').max(300) }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Motivo inválido.'));
    const r = await uno<{ codigo: string }>(
      `UPDATE core.receta_medica SET estado = 'ANULADA', motivo_anulacion = $2, anulado_por = $3, anulado_en = now()
        WHERE id = $1 AND estado = 'REGISTRADA'
          AND NOT EXISTS (SELECT 1 FROM core.orden_preparacion o JOIN core.receta_medica_item i ON i.id = o.receta_item_id
                           WHERE i.receta_id = $1 AND o.estado NOT IN ('ANULADA','RECHAZADA'))
        RETURNING codigo`, [id, p.data.motivo, req.usuario!.id]);
    if (!r) return reply.code(409).send(error(409, 'NO_ANULABLE', 'Solo se anula una receta registrada, sin atender y sin preparaciones activas (anula primero sus preparaciones).'));
    await auditar({ ...actor(req), accion: 'RECETA_ANULADA', entidad: 'receta_medica', entidadId: id, detalle: { codigo: r.codigo, motivo: p.data.motivo }, ip: req.ip });
    return { id, estado: 'ANULADA' };
  });

  /* ----------------------------------------------- imagen o PDF de la receta */
  // JPG/PNG/WEBP o PDF hasta 10 MB (RF-15). Se valida por el contenido real, no por la extensión.
  app.post('/recetas-medicas/:id/archivos', { preHandler: autenticar, bodyLimit: 15_000_000 }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.registrar')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return noExiste(reply);
    const p = z.object({ archivo: z.string().min(20).max(14_500_000), nombre: z.string().trim().max(120).default('') }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'ARCHIVO_INVALIDO', 'Envía la imagen o el PDF de la receta.'));
    const rec = await uno<{ paciente_id: string; estado: string }>('SELECT paciente_id, estado FROM core.receta_medica WHERE id = $1', [id]);
    if (!rec) return noExiste(reply);
    if (rec.estado === 'ANULADA') return reply.code(409).send(error(409, 'RECETA_ANULADA', 'La receta está anulada.'));
    if (Number((await uno<{ n: string }>('SELECT count(*) n FROM core.receta_medica_archivo WHERE receta_id = $1', [id]))?.n) >= 5) {
      return reply.code(409).send(error(409, 'LIMITE_ARCHIVOS', 'Cada receta admite hasta 5 archivos.'));
    }
    const datos = Buffer.from(p.data.archivo.replace(/^data:[^,]+,/, ''), 'base64');
    const mime = datos.toString('latin1', 0, 5) === '%PDF-' ? 'application/pdf' : mimeReal(datos);
    if (!mime) return reply.code(415).send(error(415, 'ARCHIVO_INVALIDO', 'Solo imágenes JPG, PNG o WEBP, o PDF.'));
    if (datos.length > 10 * 1_048_576) return reply.code(413).send(error(413, 'ARCHIVO_GRANDE', 'El archivo supera 10 MB.'));
    const archivoId = await tx(async (c) => {
      const f = (await c.query<{ id: string }>('INSERT INTO core.archivo (mime, datos, creado_por, privado) VALUES ($1,$2,$3,true) RETURNING id', [mime, datos, req.usuario!.id])).rows[0];
      await c.query('INSERT INTO core.receta_medica_archivo (receta_id, archivo_id, nombre, subido_por) VALUES ($1,$2,$3,$4)', [id, f.id, p.data.nombre, req.usuario!.id]);
      return f.id;
    });
    await auditar({ ...actor(req), accion: 'RECETA_ARCHIVO_SUBIDO', entidad: 'receta_medica', entidadId: id, detalle: { mime, bytes: datos.length }, ip: req.ip });
    return reply.code(201).send({ id: archivoId, mime, bytes: datos.length });
  });

  // Descarga privada: solo con permiso, sin caché, y la lectura queda en la bitácora del paciente.
  app.get('/recetas-medicas/:id/archivos/:archivo', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.ver')) return;
    const { id, archivo } = req.params as { id: string; archivo: string };
    if (!uuidOk(id) || !uuidOk(archivo)) return noExiste(reply);
    const f = await uno<{ mime: string; datos: Buffer; paciente_id: string }>(
      `SELECT f.mime, f.datos, r.paciente_id FROM core.receta_medica_archivo ra JOIN core.archivo f ON f.id = ra.archivo_id
         JOIN core.receta_medica r ON r.id = ra.receta_id WHERE ra.receta_id = $1 AND ra.archivo_id = $2`, [id, archivo]);
    if (!f) return noExiste(reply);
    await bitacora(f.paciente_id, req, 'VER_ARCHIVO');
    return reply.header('Content-Type', f.mime).header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff').header('Content-Security-Policy', "default-src 'none'").send(f.datos);
  });
}
