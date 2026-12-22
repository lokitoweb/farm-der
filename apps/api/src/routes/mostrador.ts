import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { q, tx, num } from '../db.js';
import { autenticar, exigir, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { invalidar } from '../cache.js';
import { Composicion, crearOrden, fallo, registrarConsumo, responder } from './preparaciones.js';
import { crearReceta } from './recetas.js';

/**
 * La receta dentro del punto de venta (conversación con el ingeniero, dic-2026): con el paciente a la vista se arma
 * la receta (base, sustancias, envase y precio) o se replica una de su historial, y queda lista para la venta junto
 * con los productos terminados. Un solo registro hace lo que antes eran cuatro pantallas: receta médica, orden,
 * consumo e inicio; el cálculo, el kárdex, el costo y la etiqueta son los mismos de Preparaciones.
 *
 * Firma del Q.F. (RF-21): con «preparacion_exige_firma_qf» la receta se puede cobrar, pero su etiqueta y su entrega
 * esperan la firma (flujo A del informe: se cobra en el paso 4 y se firma en el 6).
 */
const RecetaMostrador = z.object({
  pacienteId: z.string().uuid('Elige el paciente'),
  medicoId: z.string().uuid().nullable().default(null),
  indicaciones: z.string().trim().max(500).default(''),
  composicion: Composicion,
  /** Orden del historial que se replica (queda enlazada a su receta de origen). */
  repiteDe: z.string().uuid().nullable().default(null),
}).refine((d) => (d.composicion.precio ?? 0) > 0, { message: 'Indica el precio de la receta', path: ['composicion', 'precio'] });

const uuidOk = (v: string) => z.string().uuid().safeParse(v).success;
const VENDIDA = `EXISTS (SELECT 1 FROM core.venta_detalle vd JOIN core.venta v ON v.id = vd.venta_id WHERE vd.orden_preparacion_id = o.id AND v.estado = 'CONFIRMADA')`;

export async function rutasMostrador(app: FastifyInstance) {
  /** Historial del paciente: cada receta con su composición, su precio y lo que llevó junto con ella. */
  app.get('/pos/pacientes/:id/historial', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El paciente no existe.'));
    const filas = await q<Record<string, unknown> & { precio: string | null; cantidad: string; componentes: Array<{ id: string; nombre: string; modo: string; valor: number; tipo: string; activo: boolean }> }>(
      `SELECT o.id, o.codigo, o.estado, o.creado_en AS "creadoEn", o.precio, o.cantidad_total AS cantidad, o.unidad, o.indicaciones,
              f.forma_farmaceutica AS forma, f.nombre, r.id AS "recetaId", r.codigo AS receta, m.id AS "medicoId", trim(m.apellidos || ' ' || m.nombres) AS medico,
              ${VENDIDA} AS vendida,
              (SELECT json_agg(json_build_object('id', i.id, 'nombre', i.nombre, 'modo', fc.modo, 'valor', fc.valor, 'tipo', i.tipo, 'activo', i.activo) ORDER BY fc.orden, fc.id)
                 FROM core.formula_componente fc JOIN core.insumo i ON i.id = fc.insumo_id WHERE fc.formula_id = f.id) AS componentes,
              (SELECT string_agg(d2.producto, ' · ') FROM core.venta_detalle d1 JOIN core.venta v ON v.id = d1.venta_id AND v.estado = 'CONFIRMADA'
                 JOIN core.venta_detalle d2 ON d2.venta_id = v.id AND d2.orden_preparacion_id IS NULL WHERE d1.orden_preparacion_id = o.id) AS "tambienLlevo"
         FROM core.orden_preparacion o JOIN core.formula_maestra f ON f.id = o.formula_id
         JOIN core.receta_medica_item ri ON ri.id = o.receta_item_id JOIN core.receta_medica r ON r.id = ri.receta_id
         LEFT JOIN core.medico m ON m.id = r.medico_id
        WHERE o.paciente_id = $1 AND o.estado NOT IN ('ANULADA','RECHAZADA') ORDER BY o.creado_en DESC LIMIT 50`, [id]);
    await q("INSERT INTO core.paciente_acceso (paciente_id, usuario_id, accion, ip) VALUES ($1,$2,'VER_RECETA',$3)", [id, req.usuario!.id, req.ip]);
    return filas.map(({ componentes, ...f }) => {
      const envases = componentes.filter((c) => c.modo === 'FIJO' && c.tipo === 'ENVASE');
      const sustancias = componentes.filter((c) => c.modo === 'PORCENTAJE');
      const base = componentes.find((c) => c.modo === 'CSP' && c.tipo === 'BASE');
      // Se puede replicar si es «envase + sustancias en % + base c.s.p.» (una fórmula maestra más compleja se repite desde Preparaciones).
      const replicable = Boolean(base) && sustancias.length >= 1 && sustancias.length <= 4 && componentes.length === sustancias.length + envases.length + 1 && envases.length <= 1;
      return {
        ...f, precio: f.precio === null ? null : num(f.precio), cantidad: num(f.cantidad),
        texto: sustancias.map((s) => `${s.nombre} ${num(s.valor)}%`).join(' + ') || String(f.nombre), envase: envases[0]?.nombre ?? '',
        composicion: replicable ? { envaseId: envases[0]?.id ?? null, sustancias: sustancias.map((s) => ({ insumoId: s.id, porcentaje: num(s.valor) })), baseId: base!.id, cantidad: num(f.cantidad), unidad: f.unidad } : null,
        inactivos: componentes.filter((c) => !c.activo).map((c) => c.nombre),
      };
    });
  });

  app.post('/pos/recetas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.registrar')) return;
    const p = RecetaMostrador.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data, u = req.usuario!;
    return responder(reply, async () => {
      const r = await tx(async (c) => {
        let origen: string | undefined;
        if (d.repiteDe) {
          const o = (await c.query<{ receta_id: string; paciente_id: string }>(
            'SELECT i.receta_id, o.paciente_id FROM core.orden_preparacion o JOIN core.receta_medica_item i ON i.id = o.receta_item_id WHERE o.id = $1', [d.repiteDe])).rows[0];
          if (!o || o.paciente_id !== d.pacienteId) throw fallo(422, 'RECETA_DE_OTRO', 'La receta que quieres repetir es de otro paciente.');
          origen = o.receta_id;
        }
        const hoy = (await c.query<{ h: string }>('SELECT core.hoy_lima()::text h')).rows[0].h;
        const receta = await crearReceta(c, u, { pacienteId: d.pacienteId, medicoId: d.medicoId, fechaReceta: hoy, vigenteHasta: null, diagnostico: '', observaciones: '', recetaOrigenId: origen,
          items: [{ tipo: 'FORMULA', descripcion: 'Receta magistral', cantidad: d.composicion.cantidad, unidad: d.composicion.unidad, indicaciones: d.indicaciones }] });
        const orden = await crearOrden(c, u, { tipo: 'DEMANDA', recetaItemId: receta.items[0], composicion: d.composicion, unidades: 1 });
        const f = (await c.query<{ nombre: string }>('SELECT f.nombre FROM core.orden_preparacion o JOIN core.formula_maestra f ON f.id = o.formula_id WHERE o.id = $1', [orden.id])).rows[0];
        // En el historial de recetas se lee la composición, no un texto genérico.
        await c.query('UPDATE core.receta_medica_item SET descripcion = $2 WHERE id = $1', [receta.items[0], f.nombre.slice(0, 500)]);
        await c.query("UPDATE core.orden_preparacion SET estado = 'EN_PREPARACION', preparador_id = $2 WHERE id = $1", [orden.id, u.id]);
        await registrarConsumo(c, u, orden.id, null, '');
        const exige = (await c.query<{ valor: string }>("SELECT valor FROM core.parametro WHERE clave = 'preparacion_exige_firma_qf'")).rows[0]?.valor !== 'false';
        if (!exige) await c.query(`UPDATE core.orden_preparacion SET estado = 'VERIFICADA', verificado_en = now(), checklist = checklist || '{"sinFirma": true}' WHERE id = $1`, [orden.id]);
        return { recetaId: receta.id, receta: receta.codigo, preparacionId: orden.id, codigo: orden.codigo, nombre: f.nombre, estado: exige ? 'PREPARADA' : 'VERIFICADA' };
      });
      invalidar('cat:');
      await q("INSERT INTO core.paciente_acceso (paciente_id, usuario_id, accion, ip) VALUES ($1,$2,'REGISTRAR_RECETA',$3)", [d.pacienteId, u.id, req.ip]);
      await auditar({ actorId: u.id, actor: u.nombre, rol: u.rol, accion: d.repiteDe ? 'RECETA_REPLICADA_POS' : 'RECETA_CREADA_POS', entidad: 'preparacion', entidadId: r.preparacionId,
        detalle: { receta: r.receta, preparacion: r.codigo, precio: d.composicion.precio, sinFirma: r.estado === 'VERIFICADA' }, ip: req.ip });
      return reply.code(201).send(r);
    });
  });

  /** Error al digitar: quita una receta que aún no se cobró y devuelve al almacén lo que había descontado. */
  app.post('/pos/recetas/:id/descartar', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'recetas_medicas.registrar')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ motivo: z.string().trim().min(5, 'Escribe el motivo (mínimo 5 caracteres)').max(300) }).safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.success ? 'Receta inválida.' : p.error.issues[0]?.message ?? 'Motivo inválido.'));
    const u = req.usuario!;
    return responder(reply, async () => {
      const codigo = await tx(async (c) => {
        const o = (await c.query<{ codigo: string; estado: string; tipo: string; agencia_id: string; almacen_insumos_id: string; receta_id: string; vendida: boolean }>(
          `SELECT o.codigo, o.estado, o.tipo, o.agencia_id, o.almacen_insumos_id, i.receta_id, ${VENDIDA} AS vendida
             FROM core.orden_preparacion o JOIN core.receta_medica_item i ON i.id = o.receta_item_id WHERE o.id = $1 FOR UPDATE OF o`, [id])).rows[0];
        if (!o || o.agencia_id !== u.agenciaId) throw fallo(404, 'NO_ENCONTRADO', 'La receta no existe en tu agencia.');
        if (o.vendida || !['PREPARADA', 'VERIFICADA'].includes(o.estado)) throw fallo(409, 'NO_DESCARTABLE', 'Solo se descarta una receta que todavía no se cobró.');
        const usados = (await c.query<{ insumo_id: string; costo_unitario: string; lotes: Array<{ lote: string; venceEn: string | null; cantidad: number }> }>(
          'SELECT insumo_id, costo_unitario, lotes FROM core.orden_preparacion_consumo WHERE orden_id = $1', [id])).rows;
        for (const x of usados) for (const l of x.lotes ?? []) {
          const costo = num(x.costo_unitario);
          const stock = num((await c.query<{ stock: string }>('SELECT stock FROM core.insumo WHERE id = $1 FOR UPDATE', [x.insumo_id])).rows[0].stock) + l.cantidad;
          await c.query(`INSERT INTO core.movimiento_inventario
              (tipo,item_tipo,insumo_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,registrado_por,almacen_id,lote,vence_en,motivo_tipo)
            VALUES ('DEVOLUCION','INSUMO',$1,$2,$3,$4,$5,$6,$7,$4,$8,$9,$10,$11,'DEVOLUCION')`,
            [x.insumo_id, `${o.codigo} descartada`, l.cantidad.toFixed(6), costo.toFixed(6), (l.cantidad * costo).toFixed(4), stock.toFixed(6), (stock * costo).toFixed(4), u.id, o.almacen_insumos_id, l.lote, l.venceEn]);
          await c.query('UPDATE core.insumo SET stock = $1, actualizado_en = now() WHERE id = $2', [stock.toFixed(6), x.insumo_id]);
        }
        await c.query("UPDATE core.orden_preparacion SET estado = 'ANULADA', motivo_anulacion = $2, actualizado_en = now() WHERE id = $1", [id, p.data.motivo]);
        // La receta con solo ese ítem también se anula; si tenía otros, sigue vigente.
        await c.query(`UPDATE core.receta_medica r SET estado = 'ANULADA', motivo_anulacion = $2, anulado_por = $3, anulado_en = now()
                        WHERE r.id = $1 AND r.estado = 'REGISTRADA' AND (SELECT count(*) FROM core.receta_medica_item i WHERE i.receta_id = r.id) = 1`, [o.receta_id, p.data.motivo, u.id]);
        return o.codigo;
      });
      invalidar('cat:');
      await auditar({ actorId: u.id, actor: u.nombre, rol: u.rol, accion: 'RECETA_DESCARTADA_POS', entidad: 'preparacion', entidadId: id, detalle: { codigo, motivo: p.data.motivo }, ip: req.ip });
      return { id, estado: 'ANULADA' };
    });
  });
}
