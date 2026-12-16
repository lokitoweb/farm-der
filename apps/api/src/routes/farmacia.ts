import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { q, uno, tx } from '../db.js';
import { autenticar, exigir, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { invalidar } from '../cache.js';
import { guardarImagen } from './sistema.js';

/**
 * Fase 1 · Datos de farmacia de productos (RF-05) e insumos (RF-04), varias imágenes por producto
 * e historial de compras por proveedor (RF-06). Las rutas existentes de productos e insumos llaman
 * a aplicarFarmaciaProducto / aplicarFarmaciaInsumo con el mismo cuerpo que reciben: los campos son
 * opcionales y, si no llegan, no se tocan.
 */

const FarmaciaProducto = z.object({
  tipo: z.enum(['TERMINADO', 'ELABORADO']).optional(),
  marca: z.string().trim().max(80).optional(),
  laboratorio: z.string().trim().max(80).optional(),
  afectacionIgv: z.enum(['10', '20', '30']).optional(),
  requiereReceta: z.boolean().optional(),
  registroSanitario: z.string().trim().toUpperCase().max(30).regex(/^[A-Z0-9-]*$/, 'Registro sanitario: letras, números o guion').optional(),
  principioActivo: z.string().trim().max(160).optional(),
});

const FarmaciaInsumo = z.object({
  requiereLote: z.boolean().optional(),
  fiscalizado: z.boolean().optional(),
  maximo: z.number().min(0).max(100_000_000).nullable().optional(),
  densidad: z.number().positive().max(24.99).nullable().optional(),
  // Base de preparaciones: precio sugerido (null = a indicar en la orden) y vía que sale en la etiqueta.
  precioVenta: z.number().min(0).max(100_000).nullable().optional(),
  viaAplicacion: z.enum(['USO EXTERNO', 'USO INTERNO']).nullable().optional(),
});

/** Devuelve el mensaje de error de validación o null si los campos de farmacia son válidos. */
export function errorFarmacia(cuerpo: unknown, tipo: 'producto' | 'insumo'): string | null {
  const r = (tipo === 'producto' ? FarmaciaProducto : FarmaciaInsumo).safeParse(cuerpo ?? {});
  return r.success ? null : (r.error.issues[0]?.message ?? 'Datos de farmacia inválidos.');
}

export async function aplicarFarmaciaProducto(id: string, cuerpo: unknown): Promise<void> {
  const d = FarmaciaProducto.parse(cuerpo ?? {});
  await q(`UPDATE core.producto SET tipo = coalesce($2, tipo), marca = coalesce($3, marca), laboratorio = coalesce($4, laboratorio),
             afectacion_igv = coalesce($5, afectacion_igv), requiere_receta = coalesce($6, requiere_receta),
             registro_sanitario = coalesce($7, registro_sanitario), principio_activo = coalesce($8, principio_activo)
           WHERE id = $1`,
    [id, d.tipo ?? null, d.marca ?? null, d.laboratorio ?? null, d.afectacionIgv ?? null, d.requiereReceta ?? null, d.registroSanitario ?? null, d.principioActivo ?? null]);
}

export async function aplicarFarmaciaInsumo(id: string, cuerpo: unknown): Promise<void> {
  const d = FarmaciaInsumo.parse(cuerpo ?? {});
  const tocaMax = d.maximo !== undefined, tocaDens = d.densidad !== undefined, tocaPrecio = d.precioVenta !== undefined, tocaVia = d.viaAplicacion !== undefined;
  await q(`UPDATE core.insumo SET requiere_lote = coalesce($2, requiere_lote), fiscalizado = coalesce($3, fiscalizado),
             maximo = CASE WHEN $6 THEN $4::numeric ELSE maximo END, densidad = CASE WHEN $7 THEN $5::numeric ELSE densidad END,
             precio_venta = CASE WHEN $9 THEN $8::numeric ELSE precio_venta END, via_aplicacion = CASE WHEN $11 THEN $10::text ELSE via_aplicacion END
           WHERE id = $1`,
    [id, d.requiereLote ?? null, d.fiscalizado ?? null, d.maximo ?? null, d.densidad ?? null, tocaMax, tocaDens, d.precioVenta ?? null, tocaPrecio, d.viaAplicacion ?? null, tocaVia]);
}

const MAX_IMAGENES = 8;
const noExiste = (reply: FastifyReply) => reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El producto no existe.'));
const uuid = (v: string) => z.string().uuid().safeParse(v).success;

/** La principal de producto_imagen también vive en producto.imagen_id (catálogo, POS y app la leen de ahí). */
async function sincronizarPrincipal(c: import('../db.js').Cliente, productoId: string) {
  await c.query(`UPDATE core.producto p SET imagen_id = (SELECT archivo_id FROM core.producto_imagen WHERE producto_id = p.id AND principal)
                  WHERE p.id = $1`, [productoId]);
}

export async function rutasFarmacia(app: FastifyInstance) {
  /* ---------------------------------------------------- imágenes de producto */
  app.get('/productos/:id/imagenes', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'maestros.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuid(id)) return noExiste(reply);
    return q(`SELECT archivo_id AS id, '/archivos/' || archivo_id AS url, principal, orden
                FROM core.producto_imagen WHERE producto_id = $1 ORDER BY principal DESC, orden, creado_en`, [id]);
  });

  // JPG/PNG/WEBP hasta 1 MB ya optimizada en el navegador (guardarImagen valida tipo y tamaño).
  app.post('/productos/:id/imagenes', { preHandler: autenticar, bodyLimit: 2_000_000 }, async (req, reply) => {
    if (!exigir(req, reply, 'maestros.editar')) return;
    const { id } = req.params as { id: string };
    if (!uuid(id) || !(await uno('SELECT 1 FROM core.producto WHERE id = $1', [id]))) return noExiste(reply);
    const p = z.object({ imagen: z.string().startsWith('data:image/').max(1_500_000) }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'IMAGEN_INVALIDA', 'Envía una imagen JPG, PNG o WEBP.'));
    const n = Number((await uno<{ n: string }>('SELECT count(*) n FROM core.producto_imagen WHERE producto_id = $1', [id]))?.n);
    if (n >= MAX_IMAGENES) return reply.code(409).send(error(409, 'LIMITE_IMAGENES', `Cada producto admite hasta ${MAX_IMAGENES} imágenes.`));
    let archivo: string;
    try { archivo = await guardarImagen(p.data.imagen, req.usuario!.id); } catch (e) {
      const x = e as { status?: number; codigo?: string; message: string };
      if (!x.status) throw e;
      return reply.code(x.status).send(error(x.status, x.codigo ?? 'IMAGEN_INVALIDA', x.message));
    }
    await tx(async (c) => {
      await c.query('INSERT INTO core.producto_imagen (producto_id, archivo_id, orden, principal) VALUES ($1,$2,$3,$4)', [id, archivo, n, n === 0]);
      await sincronizarPrincipal(c, id);
    });
    invalidar('cat:');
    await auditar({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, accion: 'PRODUCTO_IMAGEN_AGREGADA', entidad: 'producto', entidadId: id, ip: req.ip });
    return reply.code(201).send({ id: archivo, url: `/archivos/${archivo}`, principal: n === 0 });
  });

  app.patch('/productos/:id/imagenes/:archivo/principal', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'maestros.editar')) return;
    const { id, archivo } = req.params as { id: string; archivo: string };
    if (!uuid(id) || !uuid(archivo) || !(await uno('SELECT 1 FROM core.producto_imagen WHERE producto_id = $1 AND archivo_id = $2', [id, archivo]))) return noExiste(reply);
    await tx(async (c) => {
      await c.query('UPDATE core.producto_imagen SET principal = false WHERE producto_id = $1 AND principal', [id]);
      await c.query('UPDATE core.producto_imagen SET principal = true WHERE producto_id = $1 AND archivo_id = $2', [id, archivo]);
      await sincronizarPrincipal(c, id);
    });
    invalidar('cat:');
    return { ok: true };
  });

  app.delete('/productos/:id/imagenes/:archivo', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'maestros.editar')) return;
    const { id, archivo } = req.params as { id: string; archivo: string };
    if (!uuid(id) || !uuid(archivo)) return noExiste(reply);
    const quitada = await tx(async (c) => {
      const r = await c.query<{ principal: boolean }>('DELETE FROM core.producto_imagen WHERE producto_id = $1 AND archivo_id = $2 RETURNING principal', [id, archivo]);
      if (!r.rowCount) return false;
      // Si era la principal, la siguiente pasa a serlo.
      if (r.rows[0].principal) {
        await c.query(`UPDATE core.producto_imagen SET principal = true WHERE producto_id = $1 AND archivo_id =
                         (SELECT archivo_id FROM core.producto_imagen WHERE producto_id = $1 ORDER BY orden, creado_en LIMIT 1)`, [id]);
      }
      await sincronizarPrincipal(c, id);
      await c.query('DELETE FROM core.archivo WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM core.producto_imagen WHERE archivo_id = $1)', [archivo]);
      return true;
    });
    if (!quitada) return noExiste(reply);
    invalidar('cat:');
    await auditar({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, accion: 'PRODUCTO_IMAGEN_QUITADA', entidad: 'producto', entidadId: id, ip: req.ip });
    return reply.code(204).send();
  });

  /* ------------------------------------------- historial de compras por proveedor */
  app.get('/proveedores/:id/compras', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'compras.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuid(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El proveedor no existe.'));
    return q(`SELECT k.codigo, k.fecha_compra::text AS fecha, k.total, k.estado, k.estado_pago AS "estadoPago"
                FROM core.compra k WHERE k.proveedor_id = $1 ORDER BY k.fecha_compra DESC, k.codigo DESC LIMIT 200`, [id]);
  });
}
