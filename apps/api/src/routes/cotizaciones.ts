import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { q, uno, tx, num } from '../db.js';
import { autenticar, exigir, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { listaDeDocumento } from '../precios.js';
import { docValido } from './auth.js';

/**
 * Cotizaciones (RF-27). Productos del catálogo (precio de lista) y preparaciones magistrales (por fórmula, precio
 * libre). Se convierten en venta desde el POS sin reingresar datos: la venta las marca CONVERTIDA en su misma
 * transacción. «Vencida» no es un estado guardado: se calcula al leer.
 */
const r2 = (n: number) => Math.round(n * 100) / 100;
const actor = (req: FastifyRequest) => ({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol });
const uuidOk = (v: string) => z.string().uuid().safeParse(v).success;

const Cotizacion = z.object({
  pacienteId: z.string().uuid().nullable().optional(),
  medicoId: z.string().uuid().nullable().optional(),
  cliente: z.object({
    tipoDoc: z.enum(['-', 'DNI', 'CE', 'RUC']).default('-'),
    numero: z.string().trim().toUpperCase().max(15).default(''),
    nombre: z.string().trim().max(200).default(''),
  }).default({}),
  whatsapp: z.string().trim().regex(/^(\d{9,15})?$/, 'WhatsApp: solo dígitos, con código de país').default(''),
  correo: z.union([z.literal(''), z.string().trim().email('Correo inválido')]).default(''),
  diasVigencia: z.number().int().min(1).max(90).optional(),
  observacion: z.string().trim().max(500).default(''),
  lineas: z.array(z.object({
    productoId: z.string().uuid().optional(),
    formulaId: z.string().uuid().optional(),
    descripcion: z.string().trim().max(200).default(''),
    cantidad: z.number().positive().max(100_000),
    precio: z.number().min(0).max(1_000_000).optional(),    // solo preparaciones: los productos van a precio de lista
    descuento: z.number().min(0).max(1_000_000).default(0),
  }).refine((l) => Boolean(l.productoId) !== Boolean(l.formulaId), { message: 'Cada línea es un producto o una preparación' }))
    .min(1, 'Agrega al menos un ítem').max(100),
});

const ESTADO_LEIDO = `CASE WHEN c.estado IN ('EMITIDA','ENVIADA','ACEPTADA') AND c.vence_en < core.hoy_lima() THEN 'VENCIDA' ELSE c.estado END`;

export async function rutasCotizaciones(app: FastifyInstance) {
  // Lo que se puede cotizar: productos activos (precio de lista) y fórmulas vigentes (precio del producto asociado, si tiene).
  app.get('/cotizaciones/catalogo', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'cotizaciones.gestionar')) return;
    const { q: texto = '' } = req.query as { q?: string };
    const t = String(texto).trim().toLowerCase().slice(0, 60);
    const [productos, formulas] = await Promise.all([
      q<Record<string, string>>(`SELECT id, codigo, nombre, marca, precio_con_igv AS precio FROM core.producto
           WHERE estado = 'ACTIVO' AND insumo_id IS NULL AND ($1 = '' OR lower(nombre) LIKE '%' || $1 || '%' OR lower(codigo) = $1 OR lower(marca) LIKE '%' || $1 || '%')
           ORDER BY nombre LIMIT 30`, [t]),
      q<Record<string, string | null>>(`SELECT f.id, f.codigo, f.nombre, f.forma_farmaceutica AS forma, p.precio_con_igv AS precio FROM core.formula_maestra f
           LEFT JOIN core.producto p ON p.id = f.producto_id WHERE f.estado = 'VIGENTE' AND ($1 = '' OR lower(f.nombre) LIKE '%' || $1 || '%' OR lower(f.codigo) = $1)
           ORDER BY f.nombre LIMIT 30`, [t]),
    ]);
    return { productos: productos.map((p) => ({ ...p, precio: num(p.precio) })), formulas: formulas.map((f) => ({ ...f, precio: f.precio === null ? null : num(f.precio) })) };
  });

  app.get('/cotizaciones', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'cotizaciones.ver')) return;
    const { estado = '', q: texto = '' } = req.query as { estado?: string; q?: string };
    const t = String(texto).trim().toLowerCase().slice(0, 60);
    return q(`SELECT * FROM (
        SELECT c.id, c.codigo, c.creado_en AS "creadoEn", c.vence_en::text AS "venceEn", ${ESTADO_LEIDO} AS estado, c.total, c.cliente_nombre AS cliente,
               c.cliente_nro_doc AS "clienteDoc", trim(coalesce(pa.apellidos || ' ' || pa.nombres, '')) AS paciente, u.nombre AS vendedor, v.codigo AS venta
          FROM core.cotizacion c LEFT JOIN core.paciente pa ON pa.id = c.paciente_id LEFT JOIN core.usuario u ON u.id = c.creado_por LEFT JOIN core.venta v ON v.id = c.venta_id
         WHERE c.agencia_id::text = $1
           AND ($2 = '' OR lower(c.codigo) LIKE '%' || $2 || '%' OR lower(c.cliente_nombre) LIKE '%' || $2 || '%' OR c.cliente_nro_doc = $2
                OR lower(coalesce(pa.apellidos || ' ' || pa.nombres, '')) LIKE '%' || $2 || '%')) x
       WHERE ($3 = '' OR estado = $3) ORDER BY "creadoEn" DESC LIMIT 300`, [req.usuario!.agenciaId, t, String(estado).toUpperCase()]);
  });

  app.get('/cotizaciones/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'cotizaciones.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La cotización no existe.'));
    const c = await uno<Record<string, unknown>>(
      `SELECT c.id, c.codigo, c.creado_en AS "creadoEn", c.vence_en::text AS "venceEn", ${ESTADO_LEIDO} AS estado, c.total, c.observacion,
              c.cliente_tipo_doc AS "clienteTipoDoc", c.cliente_nro_doc AS "clienteDoc", c.cliente_nombre AS cliente, c.whatsapp, c.correo,
              c.paciente_id AS "pacienteId", trim(coalesce(pa.apellidos || ' ' || pa.nombres, '')) AS paciente,
              c.medico_id AS "medicoId", trim(coalesce(m.apellidos || ' ' || m.nombres, '')) AS medico, u.nombre AS vendedor, c.venta_id AS "ventaId",
              a.nombre AS agencia, a.direccion AS "agenciaDireccion", a.telefono AS "agenciaTelefono", a.whatsapp AS "agenciaWhatsapp"
         FROM core.cotizacion c JOIN core.agencia a ON a.id = c.agencia_id LEFT JOIN core.paciente pa ON pa.id = c.paciente_id
         LEFT JOIN core.medico m ON m.id = c.medico_id LEFT JOIN core.usuario u ON u.id = c.creado_por
        WHERE c.id = $1 AND c.agencia_id::text = $2`, [id, req.usuario!.agenciaId]);
    if (!c) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La cotización no existe en tu agencia.'));
    const lineas = await q<Record<string, string>>(`SELECT d.producto_id AS "productoId", d.formula_id AS "formulaId", d.descripcion, d.cantidad, d.precio, d.descuento,
                                   p.precio_con_igv AS "precioActual", p.codigo AS "productoCodigo"
                              FROM core.cotizacion_detalle d LEFT JOIN core.producto p ON p.id = d.producto_id WHERE d.cotizacion_id = $1 ORDER BY d.orden`, [id]);
    const { precios: deLista } = await listaDeDocumento(c.clienteTipoDoc as string, c.clienteDoc as string);
    return { ...c, total: num(c.total as string), lineas: lineas.map((l) => ({ ...l, cantidad: num(l.cantidad), precio: num(l.precio), descuento: num(l.descuento),
      precioActual: l.precioActual === null ? null : deLista.get(l.productoId) ?? num(l.precioActual) })) };
  });

  app.post('/cotizaciones', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'cotizaciones.gestionar')) return;
    const p = Cotizacion.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data, u = req.usuario!;
    const doc = d.cliente;
    if ((doc.tipoDoc === 'DNI' || doc.tipoDoc === 'RUC') ? !docValido(doc.tipoDoc, doc.numero) : doc.tipoDoc === 'CE' && !/^[A-Z0-9]{6,12}$/.test(doc.numero)) {
      return reply.code(422).send(error(422, 'DOCUMENTO_INVALIDO', `El ${d.cliente.tipoDoc} no es válido.`));
    }
    const params = Object.fromEntries((await q<{ clave: string; valor: string }>(
      "SELECT clave, valor FROM core.parametro WHERE clave IN ('descuento_maximo','cotizacion_dias_vigencia')")).map((x) => [x.clave, x.valor]));
    const descMax = num(params.descuento_maximo ?? '0.10');
    const { precios: deLista } = await listaDeDocumento(doc.tipoDoc, doc.numero);
    try {
      const r = await tx(async (c) => {
        const filas: Array<{ productoId: string | null; formulaId: string | null; descripcion: string; cantidad: number; precio: number; descuento: number }> = [];
        for (const l of d.lineas) {
          if (l.productoId) {
            const pr = (await c.query<{ nombre: string; estado: string; precio: string; insumo_id: string | null }>(
              'SELECT nombre, estado, precio_con_igv AS precio, insumo_id FROM core.producto WHERE id = $1', [l.productoId])).rows[0];
            if (!pr || pr.estado !== 'ACTIVO' || pr.insumo_id) throw Object.assign(new Error('Un producto no existe o no se vende.'), { status: 422 });
            filas.push({ productoId: l.productoId, formulaId: null, descripcion: pr.nombre, cantidad: l.cantidad, precio: deLista.get(l.productoId) ?? num(pr.precio), descuento: l.descuento });
          } else {
            const f = (await c.query<{ nombre: string; estado: string }>('SELECT nombre, estado FROM core.formula_maestra WHERE id = $1', [l.formulaId])).rows[0];
            if (!f || f.estado !== 'VIGENTE') throw Object.assign(new Error('La fórmula no existe o no está vigente.'), { status: 422 });
            if (!l.precio || l.precio <= 0) throw Object.assign(new Error(`${f.nombre}: indica el precio de la preparación.`), { status: 422 });
            filas.push({ productoId: null, formulaId: l.formulaId!, descripcion: l.descripcion || f.nombre, cantidad: l.cantidad, precio: l.precio, descuento: l.descuento });
          }
        }
        for (const f of filas) {
          const bruto = f.precio * f.cantidad;
          if (f.descuento > bruto) throw Object.assign(new Error(`${f.descripcion}: el descuento supera el precio.`), { status: 422 });
          // Misma regla que el POS: si no, la cotización prometería un precio que la caja no puede cobrar.
          if (bruto > 0 && f.descuento / bruto > descMax + 1e-9 && !u.permisos.has('descuentos.aprobar')) {
            throw Object.assign(new Error(`${f.descripcion}: el descuento supera el ${Math.round(descMax * 100)} % permitido.`), { status: 403 });
          }
        }
        const total = r2(filas.reduce((s, f) => s + f.precio * f.cantidad - f.descuento, 0));
        const dias = d.diasVigencia ?? (num(params.cotizacion_dias_vigencia ?? '7') || 7);
        const cab = (await c.query<{ id: string; codigo: string; vence_en: string }>(
          `INSERT INTO core.cotizacion (agencia_id, paciente_id, medico_id, cliente_tipo_doc, cliente_nro_doc, cliente_nombre, whatsapp, correo, vence_en, total, observacion, creado_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8, core.hoy_lima() + $9::int, $10,$11,$12) RETURNING id, codigo, vence_en::text`,
          [u.agenciaId, d.pacienteId ?? null, d.medicoId ?? null, d.cliente.tipoDoc, d.cliente.numero, d.cliente.nombre.toUpperCase(), d.whatsapp, d.correo, dias, total, d.observacion, u.id])).rows[0];
        let i = 0;
        for (const f of filas) {
          await c.query('INSERT INTO core.cotizacion_detalle (cotizacion_id, orden, producto_id, formula_id, descripcion, cantidad, precio, descuento) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
            [cab.id, i++, f.productoId, f.formulaId, f.descripcion, f.cantidad, f.precio.toFixed(2), f.descuento.toFixed(2)]);
        }
        return { ...cab, venceEn: cab.vence_en, total };
      });
      await auditar({ ...actor(req), accion: 'COTIZACION_CREADA', entidad: 'cotizacion', entidadId: r.id, detalle: { codigo: r.codigo, total: r.total }, ip: req.ip });
      return reply.code(201).send({ id: r.id, codigo: r.codigo, venceEn: r.venceEn, total: r.total });
    } catch (e) {
      const x = e as { status?: number; message: string; code?: string };
      if (x.code === '23503') return reply.code(422).send(error(422, 'REFERENCIA_INVALIDA', 'El paciente o el médico no existe.'));
      if (!x.status) throw e;
      return reply.code(x.status).send(error(x.status, 'COTIZACION_INVALIDA', x.message));
    }
  });

  // Seguimiento: EMITIDA → ENVIADA → ACEPTADA; ANULADA desde cualquiera sin convertir. Una vencida solo se anula.
  app.post('/cotizaciones/:id/estado', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'cotizaciones.gestionar')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ estado: z.enum(['ENVIADA', 'ACEPTADA', 'ANULADA']) }).safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Estado inválido.'));
    const previos = p.data.estado === 'ANULADA' ? ['EMITIDA', 'ENVIADA', 'ACEPTADA'] : p.data.estado === 'ACEPTADA' ? ['EMITIDA', 'ENVIADA'] : ['EMITIDA', 'ENVIADA'];
    const r = await uno<{ codigo: string }>(
      `UPDATE core.cotizacion SET estado = $1, actualizado_en = now()
        WHERE id = $2 AND agencia_id::text = $3 AND estado = ANY($4) AND ($1 = 'ANULADA' OR vence_en >= core.hoy_lima()) RETURNING codigo`,
      [p.data.estado, id, req.usuario!.agenciaId, previos]);
    if (!r) return reply.code(409).send(error(409, 'ESTADO_INVALIDO', 'La cotización ya no admite ese cambio (convertida, anulada o vencida).'));
    await auditar({ ...actor(req), accion: `COTIZACION_${p.data.estado}`, entidad: 'cotizacion', entidadId: id, detalle: { codigo: r.codigo }, ip: req.ip });
    return { ok: true };
  });
}
