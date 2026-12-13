import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { q, uno, tx, num, type Cliente } from '../db.js';
import { autenticar, exigir, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { invalidar } from '../cache.js';

/**
 * Fase 2 · Stock por almacén y transferencias entre agencias (RF-02).
 * Envío: descuenta en el origen (lotes FEFO, nunca vencidos) con un asiento TRANSFERENCIA_SALIDA por lote.
 * Recepción: suma en el destino el mismo lote y vencimiento (TRANSFERENCIA_INGRESO); lo que no llegó queda
 * como diferencia observada. Anular un envío en tránsito devuelve los lotes al origen.
 * Solo se envía desde un almacén de la agencia de trabajo y se recibe en uno de ella (salvo consolidado).
 */

const Envio = z.object({
  origenAlmacenId: z.string().uuid('Elige el almacén de origen'),
  destinoAlmacenId: z.string().uuid('Elige el almacén de destino'),
  guia: z.string().trim().max(40).default(''),
  observacion: z.string().trim().max(300).default(''),
  items: z.array(z.object({
    itemId: z.string().uuid(),
    cantidad: z.number().positive('La cantidad debe ser mayor que cero').max(10_000_000),
  })).min(1, 'Agrega al menos un ítem').max(100),
}).refine((d) => d.origenAlmacenId !== d.destinoAlmacenId, { message: 'El origen y el destino deben ser distintos', path: ['destinoAlmacenId'] });

const Recepcion = z.object({
  lineas: z.array(z.object({ detalleId: z.number().int().positive(), cantidadRecibida: z.number().min(0).max(10_000_000) })).min(1),
  observacion: z.string().trim().max(300).default(''),
});

const fallo = (status: number, codigo: string, mensaje: string) => Object.assign(new Error(mensaje), { status, codigo });
async function responder<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try { return await fn(); } catch (e) {
    const x = e as { status?: number; codigo?: string; message: string; code?: string };
    if (x.code === '23514') return reply.code(409).send(error(409, 'STOCK_INSUFICIENTE', 'El almacén de origen ya no tiene ese saldo. Vuelve a cargar el stock.'));
    if (!x.status) throw e;
    return reply.code(x.status).send(error(x.status, x.codigo ?? 'TRANSFERENCIA_INVALIDA', x.message));
  }
}
const actor = (req: FastifyRequest) => ({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol });
const uuidOk = (v: string) => z.string().uuid().safeParse(v).success;
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

interface Almacen { id: string; nombre: string; tipo: 'INSUMOS' | 'PRODUCTOS'; agencia_id: string; agencia: string; estado: string }
const leerAlmacen = (c: Cliente, id: string) => c.query<Almacen>(
  `SELECT a.id, a.nombre, a.tipo, a.agencia_id, g.nombre AS agencia, a.estado FROM core.almacen a JOIN core.agencia g ON g.id = a.agencia_id WHERE a.id = $1`, [id])
  .then((r) => r.rows[0]);

/** Opera en el almacén solo si es de su agencia de trabajo (o ve el consolidado de agencias). */
function deSuAgencia(req: FastifyRequest, a: Almacen) {
  return a.agencia_id === req.usuario!.agenciaId || req.usuario!.permisos.has('agencias.consolidado');
}

/**
 * Asiento de kárdex con el saldo global del ítem (el stock por almacén lo llevan los lotes).
 * Insumos: el ingreso recalcula el costo promedio ponderado. Productos: su costo no cambia.
 */
async function asiento(c: Cliente, o: {
  tipo: 'TRANSFERENCIA_SALIDA' | 'TRANSFERENCIA_INGRESO'; itemTipo: 'INSUMO' | 'PRODUCTO'; itemId: string; almacenId: string;
  cantidad: number; costo: number; lote: string; venceEn: string | null; documento: string; usuarioId: string;
}) {
  if (o.itemTipo === 'INSUMO') {
    const i = (await c.query<{ stock: string; cpp: string }>('SELECT stock, cpp FROM core.insumo WHERE id = $1 FOR UPDATE', [o.itemId])).rows[0];
    const st = num(i.stock), cppAnt = num(i.cpp);
    const nuevo = r6(st + o.cantidad);
    if (nuevo < -0.000001) throw fallo(409, 'STOCK_INSUFICIENTE', 'El stock no alcanza para la transferencia.');
    const cpp = o.cantidad > 0 && nuevo > 0 ? (Math.max(st, 0) * cppAnt + o.cantidad * o.costo) / (Math.max(st, 0) + o.cantidad) : cppAnt;
    await c.query(`INSERT INTO core.movimiento_inventario
        (tipo,item_tipo,insumo_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,registrado_por,almacen_id,lote,vence_en)
      VALUES ($1,'INSUMO',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [o.tipo, o.itemId, o.documento, o.cantidad.toFixed(6), o.costo.toFixed(6), (o.cantidad * o.costo).toFixed(4), nuevo.toFixed(6),
        (nuevo * cpp).toFixed(4), cpp.toFixed(6), o.usuarioId, o.almacenId, o.lote, o.venceEn]);
    await c.query('UPDATE core.insumo SET stock = $1, cpp = $2, actualizado_en = now() WHERE id = $3', [nuevo.toFixed(6), cpp.toFixed(6), o.itemId]);
  } else {
    const p = (await c.query<{ stock: string }>('SELECT stock FROM core.producto WHERE id = $1 FOR UPDATE', [o.itemId])).rows[0];
    const nuevo = r6(num(p.stock) + o.cantidad);
    if (nuevo < -0.000001) throw fallo(409, 'STOCK_INSUFICIENTE', 'El stock no alcanza para la transferencia.');
    await c.query(`INSERT INTO core.movimiento_inventario
        (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,registrado_por,almacen_id,lote,vence_en)
      VALUES ($1,'PRODUCTO',$2,$3,$4,$5,$6,$7,$8,$5,$9,$10,$11,$12)`,
      [o.tipo, o.itemId, o.documento, o.cantidad.toFixed(6), o.costo.toFixed(6), (o.cantidad * o.costo).toFixed(4), nuevo.toFixed(6),
        (nuevo * o.costo).toFixed(4), o.usuarioId, o.almacenId, o.lote, o.venceEn]);
    await c.query('UPDATE core.producto SET stock = $1 WHERE id = $2', [nuevo.toFixed(6), o.itemId]);
  }
}

export async function rutasTransferencias(app: FastifyInstance) {
  /** Almacenes con su agencia: el formulario de envío elige origen (de su agencia) y destino (cualquiera del mismo tipo). */
  app.get('/stock/almacenes', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'transferencias.ver')) return;
    return q(`SELECT a.id, a.nombre, a.tipo, a.agencia_id AS "agenciaId", g.nombre AS agencia, a.principal,
                     (a.agencia_id::text = $1 OR $2) AS "puedeEnviar"
                FROM core.almacen a JOIN core.agencia g ON g.id = a.agencia_id
               WHERE a.estado = 'ACTIVO' AND g.estado = 'ACTIVA' ORDER BY g.principal DESC, g.nombre, a.tipo, a.nombre`,
      [req.usuario!.agenciaId, req.usuario!.permisos.has('agencias.consolidado')]);
  });

  /** Stock de un almacén por ítem, con el lote que vence primero (sin costos). */
  app.get('/stock/almacenes/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'transferencias.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El almacén no existe.'));
    const filas = await q<Record<string, string>>(
      `SELECT v.item_tipo AS "itemTipo", v.item_id AS "itemId", coalesce(i.codigo, p.codigo) AS codigo, coalesce(i.nombre, p.nombre) AS nombre,
              coalesce(i.unidad_inventario, p.unidad) AS unidad, v.cantidad, v.proximo_vencimiento::text AS "proximoVencimiento",
              (SELECT count(*)::int FROM core.lote_insumo l WHERE l.insumo_id = v.item_id AND l.almacen_id = v.almacen_id AND l.saldo > 0)
              + (SELECT count(*)::int FROM core.lote_producto l WHERE l.producto_id = v.item_id AND l.almacen_id = v.almacen_id AND l.saldo > 0) AS lotes
         FROM core.v_stock_almacen v LEFT JOIN core.insumo i ON i.id = v.item_id AND v.item_tipo = 'INSUMO'
         LEFT JOIN core.producto p ON p.id = v.item_id AND v.item_tipo = 'PRODUCTO'
        WHERE v.almacen_id = $1 ORDER BY 4`, [id]);
    return filas.map((f) => ({ ...f, cantidad: num(f.cantidad) }));
  });

  app.get('/transferencias', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'transferencias.ver')) return;
    const u = req.usuario!;
    return q(`SELECT t.id, t.codigo, t.estado, t.guia, t.con_diferencias AS "conDiferencias", t.enviado_en AS "enviadoEn", t.recibido_en AS "recibidoEn",
                     ao.nombre AS origen, go.nombre AS "agenciaOrigen", ad.nombre AS destino, gd.nombre AS "agenciaDestino",
                     ue.nombre AS "enviadoPor", ur.nombre AS "recibidoPor",
                     (SELECT count(*)::int FROM core.transferencia_detalle d WHERE d.transferencia_id = t.id) AS lineas,
                     (ad.agencia_id::text = $1 OR $2) AS "puedeRecibir", (ao.agencia_id::text = $1 OR $2) AS "puedeAnular"
                FROM core.transferencia t
                JOIN core.almacen ao ON ao.id = t.origen_almacen_id JOIN core.agencia go ON go.id = ao.agencia_id
                JOIN core.almacen ad ON ad.id = t.destino_almacen_id JOIN core.agencia gd ON gd.id = ad.agencia_id
                JOIN core.usuario ue ON ue.id = t.enviado_por LEFT JOIN core.usuario ur ON ur.id = t.recibido_por
               WHERE $2 OR ao.agencia_id::text = $1 OR ad.agencia_id::text = $1
               ORDER BY t.enviado_en DESC LIMIT 300`, [u.agenciaId, u.permisos.has('agencias.consolidado')]);
  });

  app.get('/transferencias/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'transferencias.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La transferencia no existe.'));
    const t = await uno(`SELECT t.id, t.codigo, t.estado, t.guia, t.observacion, t.observacion_recepcion AS "observacionRecepcion",
                                t.con_diferencias AS "conDiferencias", t.enviado_en AS "enviadoEn", t.recibido_en AS "recibidoEn",
                                ao.nombre AS origen, ad.nombre AS destino FROM core.transferencia t
                           JOIN core.almacen ao ON ao.id = t.origen_almacen_id JOIN core.almacen ad ON ad.id = t.destino_almacen_id WHERE t.id = $1`, [id]);
    if (!t) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La transferencia no existe.'));
    const lineas = await q<Record<string, string>>(
      `SELECT d.id, d.item_tipo AS "itemTipo", coalesce(i.codigo, p.codigo) AS codigo, coalesce(i.nombre, p.nombre) AS nombre,
              coalesce(i.unidad_inventario, p.unidad) AS unidad, d.lote, d.vence_en::text AS "venceEn", d.cantidad_enviada AS enviada, d.cantidad_recibida AS recibida
         FROM core.transferencia_detalle d LEFT JOIN core.insumo i ON i.id = d.insumo_id LEFT JOIN core.producto p ON p.id = d.producto_id
        WHERE d.transferencia_id = $1 ORDER BY d.id`, [id]);
    return { ...t, lineas: lineas.map((l) => ({ ...l, id: Number(l.id), enviada: num(l.enviada), recibida: l.recibida === null ? null : num(l.recibida) })) };
  });

  app.post('/transferencias', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'transferencias.enviar')) return;
    const p = Envio.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data;
    const u = req.usuario!;
    return responder(reply, async () => {
      const r = await tx(async (c) => {
        const o = await leerAlmacen(c, d.origenAlmacenId), de = await leerAlmacen(c, d.destinoAlmacenId);
        if (!o || !de) throw fallo(422, 'ALMACEN_INEXISTENTE', 'Un almacén no existe.');
        if (o.estado !== 'ACTIVO' || de.estado !== 'ACTIVO') throw fallo(409, 'ALMACEN_INACTIVO', 'Un almacén está inactivo.');
        if (o.tipo !== de.tipo) throw fallo(422, 'TIPO_DISTINTO', 'Solo se transfiere entre almacenes del mismo tipo (insumos con insumos, productos con productos).');
        if (!deSuAgencia(req, o)) throw fallo(403, 'SIN_ACCESO_AGENCIA', `Solo puedes enviar desde un almacén de tu agencia (${o.agencia} no es la tuya).`);
        const itemTipo = o.tipo === 'INSUMOS' ? 'INSUMO' : 'PRODUCTO';
        const ids = d.items.map((x) => x.itemId);
        if (new Set(ids).size !== ids.length) throw fallo(422, 'ITEM_REPETIDO', 'Un ítem aparece dos veces.');

        const t = (await c.query<{ id: string; codigo: string }>(
          `INSERT INTO core.transferencia (codigo, origen_almacen_id, destino_almacen_id, guia, observacion, enviado_por)
           VALUES ('TRF-' || lpad(nextval('core.transferencia_correlativo_seq')::text, 6, '0'), $1, $2, $3, $4, $5) RETURNING id, codigo`,
          [o.id, de.id, d.guia, d.observacion, u.id])).rows[0];

        for (const it of d.items) {
          // Bloquea el ítem para que dos envíos no tomen el mismo saldo a la vez.
          const item = itemTipo === 'INSUMO'
            ? (await c.query<{ nombre: string; costo: string }>('SELECT nombre, cpp AS costo FROM core.insumo WHERE id = $1 FOR UPDATE', [it.itemId])).rows[0]
            : (await c.query<{ nombre: string; costo: string }>('SELECT nombre, costo_unitario AS costo FROM core.producto WHERE id = $1 FOR UPDATE', [it.itemId])).rows[0];
          if (!item) throw fallo(422, 'ITEM_INEXISTENTE', 'Un ítem no existe o no es del tipo del almacén.');
          // Lotes del origen por FEFO; los vencidos no viajan (se dan de baja en su almacén).
          const lotes = (await c.query<{ lote: string; vence_en: string | null; saldo: string }>(
            itemTipo === 'INSUMO'
              ? `SELECT lote, vence_en::text, sum(saldo) saldo FROM core.lote_insumo WHERE insumo_id = $1 AND almacen_id = $2 AND saldo > 0
                   AND (vence_en IS NULL OR vence_en >= core.hoy_lima()) GROUP BY lote, vence_en ORDER BY vence_en NULLS LAST, lote`
              : `SELECT lote, vence_en::text, sum(saldo) saldo FROM core.lote_producto WHERE producto_id = $1 AND almacen_id = $2 AND saldo > 0
                   AND (vence_en IS NULL OR vence_en >= core.hoy_lima()) GROUP BY lote, vence_en ORDER BY vence_en NULLS LAST, lote`,
            [it.itemId, o.id])).rows;
          const disponible = lotes.reduce((s, l) => s + num(l.saldo), 0);
          if (disponible + 0.000001 < it.cantidad) throw fallo(409, 'STOCK_INSUFICIENTE', `${item.nombre}: en ${o.nombre} hay ${r6(disponible)} vigente(s) y pides ${it.cantidad}.`);
          let resto = it.cantidad;
          for (const l of lotes) {
            if (resto <= 0.000001) break;
            const toma = r6(Math.min(num(l.saldo), resto));
            await asiento(c, { tipo: 'TRANSFERENCIA_SALIDA', itemTipo, itemId: it.itemId, almacenId: o.id, cantidad: -toma, costo: num(item.costo),
              lote: l.lote, venceEn: l.vence_en, documento: t.codigo, usuarioId: u.id });
            await c.query(
              `INSERT INTO core.transferencia_detalle (transferencia_id, item_tipo, insumo_id, producto_id, lote, vence_en, cantidad_enviada, costo_unitario)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [t.id, itemTipo, itemTipo === 'INSUMO' ? it.itemId : null, itemTipo === 'PRODUCTO' ? it.itemId : null, l.lote, l.vence_en, toma.toFixed(6), num(item.costo).toFixed(6)]);
            resto = r6(resto - toma);
          }
        }
        return { ...t, origen: o.nombre, destino: de.nombre };
      });
      invalidar('cat:');
      await auditar({ ...actor(req), accion: 'TRANSFERENCIA_ENVIADA', entidad: 'transferencia', entidadId: r.id,
        detalle: { codigo: r.codigo, origen: r.origen, destino: r.destino, items: d.items.length, guia: d.guia }, ip: req.ip });
      return reply.code(201).send({ id: r.id, codigo: r.codigo, estado: 'EN_TRANSITO' });
    });
  });

  app.post('/transferencias/:id/recibir', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'transferencias.recibir')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La transferencia no existe.'));
    const p = Recepcion.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const u = req.usuario!;
    return responder(reply, async () => {
      const r = await tx(async (c) => {
        const t = (await c.query<{ codigo: string; estado: string; destino_almacen_id: string }>(
          'SELECT codigo, estado, destino_almacen_id FROM core.transferencia WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!t) throw fallo(404, 'NO_ENCONTRADO', 'La transferencia no existe.');
        if (t.estado !== 'EN_TRANSITO') throw fallo(409, 'YA_PROCESADA', `La transferencia ya está ${t.estado === 'RECIBIDA' ? 'recibida' : 'anulada'}.`);
        const de = await leerAlmacen(c, t.destino_almacen_id);
        if (!deSuAgencia(req, de)) throw fallo(403, 'SIN_ACCESO_AGENCIA', `Solo se recibe desde la agencia de destino (${de.agencia}).`);
        const det = (await c.query<{ id: string; item_tipo: 'INSUMO' | 'PRODUCTO'; insumo_id: string | null; producto_id: string | null; lote: string; vence_en: string | null; cantidad_enviada: string; costo_unitario: string }>(
          'SELECT id, item_tipo, insumo_id, producto_id, lote, vence_en::text, cantidad_enviada, costo_unitario FROM core.transferencia_detalle WHERE transferencia_id = $1 ORDER BY id', [id])).rows;
        if (p.data.lineas.length !== det.length || !det.every((x) => p.data.lineas.some((l) => l.detalleId === Number(x.id)))) {
          throw fallo(422, 'LINEAS_INCOMPLETAS', 'Indica lo recibido en cada línea de la transferencia.');
        }
        let diferencias = 0;
        for (const x of det) {
          const recibida = r6(p.data.lineas.find((l) => l.detalleId === Number(x.id))!.cantidadRecibida);
          const enviada = num(x.cantidad_enviada);
          if (recibida > enviada + 0.000001) throw fallo(422, 'RECIBIDO_MAYOR', `Lote ${x.lote}: no se puede recibir más de lo enviado (${enviada}).`);
          if (Math.abs(recibida - enviada) > 0.000001) diferencias++;
          if (recibida > 0) {
            await asiento(c, { tipo: 'TRANSFERENCIA_INGRESO', itemTipo: x.item_tipo, itemId: (x.insumo_id ?? x.producto_id)!, almacenId: de.id, cantidad: recibida,
              costo: num(x.costo_unitario), lote: x.lote, venceEn: x.vence_en, documento: t.codigo, usuarioId: u.id });
          }
          await c.query('UPDATE core.transferencia_detalle SET cantidad_recibida = $2 WHERE id = $1', [x.id, recibida.toFixed(6)]);
        }
        if (diferencias && p.data.observacion.length < 5) throw fallo(422, 'OBSERVACION_REQUERIDA', 'Hay diferencias: explica en la observación qué llegó distinto.');
        await c.query(`UPDATE core.transferencia SET estado = 'RECIBIDA', recibido_por = $2, recibido_en = now(), observacion_recepcion = $3, con_diferencias = $4 WHERE id = $1`,
          [id, u.id, p.data.observacion, diferencias > 0]);
        return { codigo: t.codigo, diferencias };
      });
      invalidar('cat:');
      await auditar({ ...actor(req), accion: r.diferencias ? 'TRANSFERENCIA_RECIBIDA_CON_DIFERENCIAS' : 'TRANSFERENCIA_RECIBIDA', entidad: 'transferencia', entidadId: id,
        detalle: { codigo: r.codigo, diferencias: r.diferencias, observacion: p.data.observacion }, ip: req.ip });
      return { id, estado: 'RECIBIDA', conDiferencias: r.diferencias > 0 };
    });
  });

  app.post('/transferencias/:id/anular', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'transferencias.enviar')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La transferencia no existe.'));
    const p = z.object({ motivo: z.string().trim().min(5, 'Escribe el motivo (mínimo 5 caracteres)').max(300) }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Motivo inválido.'));
    const u = req.usuario!;
    return responder(reply, async () => {
      const codigo = await tx(async (c) => {
        const t = (await c.query<{ codigo: string; estado: string; origen_almacen_id: string }>(
          'SELECT codigo, estado, origen_almacen_id FROM core.transferencia WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!t) throw fallo(404, 'NO_ENCONTRADO', 'La transferencia no existe.');
        if (t.estado !== 'EN_TRANSITO') throw fallo(409, 'NO_ANULABLE', 'Solo se anula una transferencia en tránsito.');
        const o = await leerAlmacen(c, t.origen_almacen_id);
        if (!deSuAgencia(req, o)) throw fallo(403, 'SIN_ACCESO_AGENCIA', `Solo la agencia de origen (${o.agencia}) anula el envío.`);
        const det = (await c.query<{ item_tipo: 'INSUMO' | 'PRODUCTO'; insumo_id: string | null; producto_id: string | null; lote: string; vence_en: string | null; cantidad_enviada: string; costo_unitario: string }>(
          'SELECT item_tipo, insumo_id, producto_id, lote, vence_en::text, cantidad_enviada, costo_unitario FROM core.transferencia_detalle WHERE transferencia_id = $1 ORDER BY id', [id])).rows;
        // Los lotes vuelven al origen tal cual salieron.
        for (const x of det) {
          await asiento(c, { tipo: 'TRANSFERENCIA_INGRESO', itemTipo: x.item_tipo, itemId: (x.insumo_id ?? x.producto_id)!, almacenId: o.id, cantidad: num(x.cantidad_enviada),
            costo: num(x.costo_unitario), lote: x.lote, venceEn: x.vence_en, documento: `${t.codigo} anulada`, usuarioId: u.id });
        }
        await c.query(`UPDATE core.transferencia SET estado = 'ANULADA', anulado_por = $2, anulado_en = now(), observacion_recepcion = $3 WHERE id = $1`, [id, u.id, `Anulada: ${p.data.motivo}`]);
        return t.codigo;
      });
      invalidar('cat:');
      await auditar({ ...actor(req), accion: 'TRANSFERENCIA_ANULADA', entidad: 'transferencia', entidadId: id, detalle: { codigo, motivo: p.data.motivo }, ip: req.ip });
      return { id, estado: 'ANULADA' };
    });
  });
}
