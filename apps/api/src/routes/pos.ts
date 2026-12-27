import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import QRCode from 'qrcode';
import { q, uno, tx, num, type Cliente } from '../db.js';
import { autenticar, exigir, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { invalidar } from '../cache.js';
import { docValido } from './auth.js';
import { boletasAlCierre, comunicarBaja, enviarComprobante, enviarSinEsperar, esPrueba, reintentarPendientes } from '../sunat.js';
import { montoEnLetras } from '../efactura.js';
import { leerConfig } from './sistema.js';
import { consultarDocumento, estadoRuc } from '../consultas.js';
import { listaDeDocumento } from '../precios.js';
import { ingresarCierre, retirarCierre } from './cajaGrande.js';
import { libroExcel } from '../xlsx.js';

/**
 * Fase 4 · Punto de venta (RF-23/24), comprobantes (RF-25/26), medios de pago (RF-28), caja por turno (RF-30)
 * y consulta DNI/RUC (RF-31).
 *
 * - Toda venta ocurre dentro del turno de caja abierto del cajero, en su agencia, y descuenta el stock del
 *   almacén de productos de esa agencia (lotes FEFO, nunca vencidos).
 * - Venta mixta: productos del catálogo + preparaciones verificadas por el Q.F. (a demanda, de ese paciente).
 * - El paciente que recibe puede ser distinto del cliente que se factura.
 * - La venta no se edita: se anula con nota de crédito (si era electrónica) y el stock vuelve a su lote.
 */

const r2 = (n: number) => Math.round(n * 100) / 100;
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const fallo = (status: number, codigo: string, mensaje: string) => Object.assign(new Error(mensaje), { status, codigo });
async function responder<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try { return await fn(); } catch (e) {
    const x = e as { status?: number; codigo?: string; message: string; code?: string };
    if (x.code === '23514') return reply.code(409).send(error(409, 'STOCK_INSUFICIENTE', 'Un lote ya no tiene saldo. Vuelve a cargar el carrito.'));
    if (!x.status) throw e;
    return reply.code(x.status).send(error(x.status, x.codigo ?? 'VENTA_INVALIDA', x.message));
  }
}
const actor = (req: FastifyRequest) => ({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol });
const uuidOk = (v: string) => z.string().uuid().safeParse(v).success;

const ClienteDoc = z.object({
  tipoDoc: z.enum(['-', 'DNI', 'CE', 'RUC']).default('-'),
  numero: z.string().trim().toUpperCase().max(15).default(''),
  nombre: z.string().trim().max(200).default(''),
  direccion: z.string().trim().max(250).default(''),
});
const Venta = z.object({
  comprobante: z.enum(['NOTA_PEDIDO', 'BOLETA', 'FACTURA', 'CORTESIA']),
  cliente: ClienteDoc.default({}),
  pacienteId: z.string().uuid().nullable().optional(),
  medicoId: z.string().uuid().nullable().optional(),
  recetaId: z.string().uuid().nullable().optional(),
  cotizacionId: z.string().uuid().nullable().optional(),
  lineas: z.array(z.object({
    productoId: z.string().uuid().optional(),
    preparacionId: z.string().uuid().optional(),
    cantidad: z.number().positive().max(100_000),
    precio: z.number().min(0).max(1_000_000).optional(),      // solo preparaciones sin producto de catálogo
    descuento: z.number().min(0).max(1_000_000).default(0),     // monto en S/ sobre la línea
  }).refine((l) => Boolean(l.productoId) !== Boolean(l.preparacionId), { message: 'Cada línea es un producto o una preparación' }))
    .min(1, 'El carrito está vacío').max(100)
    .refine((l) => { const p = l.flatMap((x) => x.preparacionId ?? []); return new Set(p).size === p.length; }, { message: 'Una receta está repetida en la venta: quita la que sobra' }),
  pagos: z.array(z.object({
    medio: z.string().trim().toUpperCase().max(20),
    monto: z.number().positive().max(1_000_000),
    referencia: z.string().trim().max(60).default(''),
  })).max(10).default([]),
});

/** Con un RUC va su razón social: «Clientes varios» es solo para la boleta sin documento. */
const NOMBRE_GENERICO = /^\s*(clientes?\s+varios|varios|p[uú]blico(\s+general)?)\s*$/i;
const SUNAT_DOC: Record<string, string> = { '-': '-', DNI: '1', CE: '4', RUC: '6' };
const CODIGO_SUNAT: Record<string, string | null> = { NOTA_PEDIDO: null, CORTESIA: null, BOLETA: '03', FACTURA: '01', NC_BOLETA: '07', NC_FACTURA: '07' };

async function turnoAbierto(c: Cliente | null, usuarioId: string, agenciaId: string) {
  const sql = "SELECT id, codigo, caja_id FROM core.turno_caja WHERE usuario_id = $1 AND agencia_id::text = $2 AND estado = 'ABIERTO'";
  // Dentro de una transacción, candado compartido: el cierre del turno espera a las ventas en curso y una venta
  // que llega después ya no lo encuentra abierto (no queda dinero en un turno cerrado).
  return c ? (await c.query<{ id: string; codigo: string; caja_id: string }>(sql + ' FOR SHARE', [usuarioId, agenciaId])).rows[0] : await uno<{ id: string; codigo: string; caja_id: string }>(sql, [usuarioId, agenciaId]);
}
/** Plazo de SUNAT para comunicar la baja: 7 días calendario desde el siguiente a la emisión. Después, solo nota de crédito. */
const EN_PLAZO_BAJA = '(core.hoy_lima() - c.fecha_emision) <= 7';
/**
 * Canje: una boleta o factura que SUNAT rechazó, o que venció su plazo sin llegarle, se cambia por una nueva (número siguiente, fecha en plazo).
 * Lo aceptado no se canjea: se revierte con nota de crédito. Vencido el plazo, lo no enviado no es comprobante electrónico (RS 097-2012, art. 12).
 */
const PLAZO_ENVIO = "(SELECT valor::numeric::int FROM core.parametro WHERE clave = CASE c.tipo WHEN 'FACTURA' THEN 'canje_plazo_factura_dias' ELSE 'canje_plazo_boleta_dias' END)";
const CANJEABLE = `(c.estado = 'EMITIDO' AND c.tipo IN ('BOLETA','FACTURA') AND NOT c.retenido AND v.estado = 'CONFIRMADA'
  AND (c.estado_sunat = 'RECHAZADO' OR (c.estado_sunat = 'PENDIENTE' AND core.hoy_lima() - c.fecha_emision > ${PLAZO_ENVIO}))
  AND coalesce((SELECT valor FROM core.parametro WHERE clave = 'canje_comprobantes'), 'false') = 'true')`;
/** Pudo haber llegado a SUNAT: se intentó enviar y no hubo respuesta, o SUNAT dice que ese número ya existe. Hay que comprobarlo antes de canjear. */
const CANJE_DUDOSO = `((c.estado_sunat = 'PENDIENTE' AND c.intentos > 0 AND c.sunat_codigo <> 'CONFIG') OR (c.estado_sunat = 'RECHAZADO' AND c.sunat_codigo || ' ' || c.sunat_mensaje ~ '\\m(1033|4000|2282)\\M'))`;
const CANJE_DESDE = `greatest(c.fecha_emision, core.hoy_lima() - ${PLAZO_ENVIO})`;
async function almacenProductos(c: Cliente, agenciaId: string) {
  const a = (await c.query<{ id: string }>(`SELECT id FROM core.almacen WHERE agencia_id = $1 AND tipo = 'PRODUCTOS' AND estado = 'ACTIVO' ORDER BY principal DESC, creado_en LIMIT 1`, [agenciaId])).rows[0];
  if (!a) throw fallo(409, 'SIN_ALMACEN', 'Tu agencia no tiene un almacén de productos activo.');
  return a.id;
}
/** Serie con la que emite una caja: las suyas si tiene «series propias»; si no, las de su agencia. */
const SERIE_DE_CAJA = 'caja_id IS NOT DISTINCT FROM (SELECT k.id FROM core.caja k WHERE k.id = $2 AND k.series_propias)';
/** Siguiente correlativo de la serie de la caja, con bloqueo: sin saltos ni duplicados aunque vendan dos cajas a la vez. */
async function siguienteNumero(c: Cliente, agenciaId: string, tipo: string, cajaId: string | null) {
  const s = (await c.query<{ serie: string; correlativo: number }>(
    `UPDATE core.serie_agencia SET correlativo = correlativo + 1 WHERE agencia_id = $1 AND ${SERIE_DE_CAJA} AND tipo = $3 AND activo RETURNING serie, correlativo`, [agenciaId, cajaId, tipo])).rows[0];
  if (!s) throw fallo(409, 'SIN_SERIE', `La agencia no tiene serie activa para ${tipo.replace('_', ' ').toLowerCase()} (Agencias → Cajas y series).`);
  return { serie: s.serie, numero: s.correlativo };
}
/** Caja en la que se hizo la venta: su nota de crédito o su canje salen con la serie de esa misma caja. */
async function cajaDeVenta(c: Cliente, ventaId: string) {
  return (await c.query<{ caja_id: string }>('SELECT t.caja_id FROM core.venta v JOIN core.turno_caja t ON t.id = v.turno_id WHERE v.id = $1', [ventaId])).rows[0]?.caja_id ?? null;
}
/** Totales SUNAT de un conjunto de líneas (precio con IGV, descuento en monto). */
function totales(lineas: Array<{ bruto: number; afectacion: string }>, gratuita: boolean, IGV: number) {
  let gravada = 0, exonerada = 0, inafecta = 0, igv = 0;
  for (const l of lineas) {
    if (l.afectacion === '10') { const base = l.bruto / (1 + IGV); gravada += base; igv += l.bruto - base; }
    else if (l.afectacion === '20') exonerada += l.bruto; else inafecta += l.bruto;
  }
  const total = lineas.reduce((s, l) => s + l.bruto, 0);
  return gratuita
    ? { gravada: 0, exonerada: 0, inafecta: 0, gratuita: r2(total), igv: 0, total: 0 }
    : { gravada: r2(gravada), exonerada: r2(exonerada), inafecta: r2(inafecta), gratuita: 0, igv: r2(igv), total: r2(total) };
}

export async function rutasPos(app: FastifyInstance) {
  /* ------------------------------------------------------------ catálogo del POS */
  // Productos con su imagen, precio y stock vigente en el almacén de la agencia (búsqueda por nombre, código o barras).
  app.get('/pos/catalogo', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pos.vender')) return;
    const { q: texto = '', pagina, tam } = req.query as { q?: string; pagina?: string; tam?: string };
    const t = String(texto).trim().toLowerCase().slice(0, 60);
    // Con «pagina» responde { filas, total }; sin ella, la lista corta de siempre.
    const limite = pagina ? Math.min(100, Math.max(1, Math.trunc(Number(tam)) || 25)) : 200;
    const salto = pagina ? (Math.min(100_000, Math.max(1, Math.trunc(Number(pagina)) || 1)) - 1) * limite : 0;
    const donde = `p.estado = 'ACTIVO' AND p.insumo_id IS NULL
          AND ($1 = '' OR lower(p.nombre) LIKE '%' || $1 || '%' OR lower(p.codigo) = $1 OR lower(coalesce(p.sku, '')) = $1 OR lower(p.marca) LIKE '%' || $1 || '%')`;
    const filas = await q<Record<string, string>>(
      `SELECT p.id, p.codigo, p.sku, p.nombre, p.marca, p.laboratorio, p.tipo, p.afectacion_igv AS "afectacionIgv", p.requiere_receta AS "requiereReceta",
              p.precio_con_igv AS precio, p.imagen_id AS "imagenId", c.nombre AS categoria,
              coalesce((SELECT sum(l.saldo) FROM core.lote_producto l JOIN core.almacen a ON a.id = l.almacen_id
                         WHERE l.producto_id = p.id AND a.agencia_id::text = $2 AND a.tipo = 'PRODUCTOS' AND l.saldo > 0 AND (l.vence_en IS NULL OR l.vence_en >= core.hoy_lima())), 0) AS stock
         FROM core.producto p LEFT JOIN core.categoria c ON c.id = p.categoria_id
        WHERE ${donde}
        ORDER BY (lower(p.codigo) = $1 OR lower(coalesce(p.sku, '')) = $1) DESC, p.nombre, p.id LIMIT $3 OFFSET $4`, [t, req.usuario!.agenciaId, limite, salto]);
    const lista = filas.map((f) => ({ ...f, precio: num(f.precio), stock: num(f.stock), imagenUrl: f.imagenId ? `/archivos/${f.imagenId}` : null }));
    if (!pagina) return lista;
    return { filas: lista, total: num((await uno<{ n: string }>(`SELECT count(*) AS n FROM core.producto p WHERE ${donde}`, [t]))?.n ?? '0') };
  });

  // Precios de la lista del cliente (Maestros → Listas de precios), para mostrar lo mismo que cobra el servidor.
  app.get('/pos/precios', { preHandler: autenticar }, async (req, reply) => {
    if (!req.usuario!.permisos.has('cotizaciones.gestionar') && !exigir(req, reply, 'pos.vender')) return;
    const { tipoDoc = '-', numero = '' } = req.query as { tipoDoc?: string; numero?: string };
    const l = await listaDeDocumento(String(tipoDoc), String(numero));
    return { lista: l.precios.size ? l.lista : '', precios: Object.fromEntries(l.precios) };
  });

  // Recetas registradas y sin cobrar en la agencia (de un paciente, si se indica).
  app.get('/pos/preparaciones', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pos.vender')) return;
    const { pacienteId } = req.query as { pacienteId?: string };
    return q(`SELECT o.id, o.codigo, o.cantidad_total AS "cantidadTotal", o.unidad, f.nombre AS formula, o.formula_id AS "formulaId", o.paciente_id AS "pacienteId",
                     trim(pa.apellidos || ' ' || pa.nombres) AS paciente, r.id AS "recetaId", r.codigo AS receta, r.medico_id AS "medicoId",
                     pr.precio_con_igv AS "precioSugerido", o.precio AS "precioOrden", coalesce(pr.afectacion_igv, '10') AS "afectacionIgv", o.estado
                FROM core.orden_preparacion o JOIN core.formula_maestra f ON f.id = o.formula_id
                LEFT JOIN core.producto pr ON pr.id = f.producto_id LEFT JOIN core.paciente pa ON pa.id = o.paciente_id
                LEFT JOIN core.receta_medica_item ri ON ri.id = o.receta_item_id LEFT JOIN core.receta_medica r ON r.id = ri.receta_id
               WHERE o.estado IN ('PREPARADA','VERIFICADA') AND o.tipo = 'DEMANDA'
                 AND NOT EXISTS (SELECT 1 FROM core.venta_detalle vd JOIN core.venta v ON v.id = vd.venta_id WHERE vd.orden_preparacion_id = o.id AND v.estado = 'CONFIRMADA') AND o.agencia_id::text = $1 AND ($2::text IS NULL OR o.paciente_id::text = $2)
               ORDER BY o.creado_en DESC LIMIT 100`, [req.usuario!.agenciaId, pacienteId && uuidOk(pacienteId) ? pacienteId : null]);
  });

  // Antes de cobrar: ¿ya se emitió hoy un comprobante igual (mismo cliente y mismo total)? Solo avisa; repetirlo puede ser correcto.
  app.get('/pos/ventas/parecida', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pos.vender')) return;
    const p = z.object({ doc: z.string().trim().min(6).max(15), total: z.coerce.number().positive() }).safeParse(req.query);
    if (!p.success) return null;
    return uno(`SELECT c.serie || '-' || c.numero AS comprobante, c.cliente_nombre AS cliente, to_char(c.creado_en AT TIME ZONE 'America/Lima', 'HH24:MI') AS hora
                  FROM core.comprobante c WHERE c.tipo IN ('BOLETA','FACTURA') AND c.estado = 'EMITIDO' AND c.fecha_emision = core.hoy_lima() AND c.cliente_nro_doc = $1 AND c.total = $2
                   AND c.agencia_id::text = $3 AND NOT EXISTS (SELECT 1 FROM core.comprobante n WHERE n.referencia_id = c.id AND n.tipo LIKE 'NC_%') ORDER BY c.creado_en DESC LIMIT 1`, [p.data.doc, p.data.total.toFixed(2), req.usuario!.agenciaId]);
  });

  /* -------------------------------------------------------------------- venta */
  app.post('/pos/ventas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pos.vender')) return;
    const p = Venta.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data;
    const u = req.usuario!;
    const cortesia = d.comprobante === 'CORTESIA';
    if (cortesia && !u.permisos.has('pos.cortesia')) return reply.code(403).send(error(403, 'SIN_PERMISO', 'La cortesía requiere el permiso pos.cortesia.'));
    const clave = (req.headers['idempotency-key'] as string | undefined)?.slice(0, 80);
    if (clave) {
      const previa = await uno<{ id: string; codigo: string }>('SELECT id, codigo FROM core.venta WHERE idempotency_key = $1', [clave]);
      if (previa) return reply.code(200).send({ id: previa.id, codigo: previa.codigo, repetida: true });
    }
    // Datos del cliente según el comprobante (RF-25).
    const cli = d.cliente;
    const params = Object.fromEntries((await q<{ clave: string; valor: string }>(
      "SELECT clave, valor FROM core.parametro WHERE clave IN ('boleta_monto_identificacion','factura_exigir_ruc_activo','descuento_maximo') UNION ALL SELECT 'igv', core.igv_venta()::text")).map((x) => [x.clave, x.valor]));
    const IGV = num(params.igv ?? '0.18');
    if (d.comprobante === 'FACTURA') {
      if (cli.tipoDoc !== 'RUC' || !docValido('RUC', cli.numero)) return reply.code(422).send(error(422, 'RUC_INVALIDO', 'La factura exige un RUC válido.'));
      if (!cli.nombre || !cli.direccion) return reply.code(422).send(error(422, 'DATOS_CLIENTE', 'La factura exige razón social y dirección.'));
      if (NOMBRE_GENERICO.test(cli.nombre)) return reply.code(422).send(error(422, 'DATOS_CLIENTE', 'Escribe la razón social del RUC: «Clientes varios» no vale en una factura.'));
      if (params.factura_exigir_ruc_activo !== 'false') {
        // Padrón SUNAT al día (o lo último guardado si el padrón no lo tiene).
        const c = await estadoRuc(cli.numero);
        if (c && ((c.estado && c.estado !== 'ACTIVO') || (c.condicion && c.condicion !== 'HABIDO'))) {
          return reply.code(422).send(error(422, 'RUC_NO_HABIDO', `El RUC figura ${c.estado ?? ''} ${c.condicion ?? ''} en SUNAT: no se puede facturar.`));
        }
      }
    }
    if (cli.tipoDoc === 'DNI' && !/^\d{8}$/.test(cli.numero)) return reply.code(422).send(error(422, 'DNI_INVALIDO', 'El DNI tiene 8 dígitos.'));
    if (cli.tipoDoc !== '-' && !cli.nombre) return reply.code(422).send(error(422, 'DATOS_CLIENTE', 'Escribe el nombre del cliente.'));
    const { precios: deLista } = await listaDeDocumento(cli.tipoDoc, cli.numero);

    return responder(reply, async () => {
      const r = await tx(async (c) => {
        const turno = await turnoAbierto(c, u.id, u.agenciaId);
        if (!turno) throw fallo(409, 'SIN_TURNO', 'Abre tu turno de caja antes de vender.');
        const almacen = await almacenProductos(c, u.agenciaId);
        // Paciente, receta y médico: la receta debe ser del paciente y estar vigente.
        let receta: { paciente_id: string; medico_id: string | null; vencida: boolean; estado: string } | undefined;
        if (d.recetaId) {
          receta = (await c.query<{ paciente_id: string; medico_id: string | null; vencida: boolean; estado: string }>(
            'SELECT paciente_id, medico_id, vigente_hasta < core.hoy_lima() AS vencida, estado FROM core.receta_medica WHERE id = $1', [d.recetaId])).rows[0];
          if (!receta) throw fallo(422, 'RECETA_INEXISTENTE', 'La receta no existe.');
          if (receta.estado === 'ANULADA') throw fallo(409, 'RECETA_ANULADA', 'La receta está anulada.');
          if (receta.vencida) throw fallo(409, 'RECETA_VENCIDA', 'La receta ya venció.');
          if (d.pacienteId && d.pacienteId !== receta.paciente_id) throw fallo(422, 'RECETA_DE_OTRO', 'La receta es de otro paciente.');
        }
        const pacienteId = d.pacienteId ?? receta?.paciente_id ?? null;
        // El médico sale de la receta: atribuir ventas a otro médico inflaría su incentivo (RF-32).
        if (d.medicoId && d.medicoId !== (receta?.medico_id ?? null)) throw fallo(422, 'MEDICO_SIN_RECETA', 'La venta se atribuye al médico de la receta: asocia su receta.');
        const medicoId = receta?.medico_id ?? null;

        // Líneas: producto (stock FEFO vigente de la agencia) o preparación verificada.
        const descMax = num(params.descuento_maximo ?? '0.10');
        const filas: Array<{ productoId: string | null; preparacionId: string | null; nombre: string; cantidad: number; precio: number; descuento: number; bruto: number;
          afectacion: string; costo: number; lotes: Array<{ lote: string; venceEn: string | null; cantidad: number }> }> = [];
        for (const l of d.lineas) {
          if (l.productoId) {
            const pr = (await c.query<{ nombre: string; estado: string; precio: string; costo: string; afectacion: string; requiere_receta: boolean; stock: string; insumo_id: string | null }>(
              `SELECT nombre, estado, precio_con_igv AS precio, costo_unitario AS costo, afectacion_igv AS afectacion, requiere_receta, stock, insumo_id
                 FROM core.producto WHERE id = $1 FOR UPDATE`, [l.productoId])).rows[0];
            if (!pr || pr.estado !== 'ACTIVO' || pr.insumo_id) throw fallo(422, 'PRODUCTO_INVALIDO', 'Un producto del carrito no existe o no se vende.');
            if (pr.requiere_receta && !d.recetaId) throw fallo(422, 'REQUIERE_RECETA', `${pr.nombre} se vende solo con receta médica: asocia la receta a la venta.`);
            if (pr.requiere_receta) {
              // La receta debe indicar ESE producto, y no se dispensa más de lo recetado sumando ventas anteriores.
              const rx = (await c.query<{ recetado: string; vendido: string }>(
                `SELECT (SELECT coalesce(sum(cantidad), 0) FROM core.receta_medica_item WHERE receta_id = $1 AND producto_id = $2) recetado,
                        (SELECT coalesce(sum(d.cantidad), 0) FROM core.venta_detalle d JOIN core.venta v ON v.id = d.venta_id
                          WHERE v.receta_id = $1 AND v.estado = 'CONFIRMADA' AND d.producto_id = $2) vendido`, [d.recetaId, l.productoId])).rows[0];
              if (num(rx.recetado) <= 0) throw fallo(422, 'PRODUCTO_NO_RECETADO', `${pr.nombre} no figura en esa receta.`);
              if (num(rx.vendido) + l.cantidad > num(rx.recetado) + 1e-6) throw fallo(409, 'RECETA_AGOTADA', `${pr.nombre}: la receta indica ${num(rx.recetado)} y ya se dispensaron ${num(rx.vendido)}.`);
            }
            const lotes = (await c.query<{ lote: string; vence_en: string | null; saldo: string }>(
              `SELECT lote, vence_en::text, sum(saldo) saldo FROM core.lote_producto WHERE producto_id = $1 AND almacen_id = $2 AND saldo > 0
                 AND (vence_en IS NULL OR vence_en >= core.hoy_lima()) GROUP BY lote, vence_en ORDER BY vence_en NULLS LAST, lote`, [l.productoId, almacen])).rows;
            const disp = lotes.reduce((s, x) => s + num(x.saldo), 0);
            if (disp + 1e-6 < l.cantidad) throw fallo(409, 'STOCK_INSUFICIENTE', `${pr.nombre}: hay ${r6(disp)} vigente(s) en tu agencia y pides ${l.cantidad}.`);
            const usados: Array<{ lote: string; venceEn: string | null; cantidad: number }> = [];
            let resto = l.cantidad;
            for (const x of lotes) { if (resto <= 1e-6) break; const toma = r6(Math.min(num(x.saldo), resto)); usados.push({ lote: x.lote, venceEn: x.vence_en, cantidad: toma }); resto = r6(resto - toma); }
            const precio = deLista.get(l.productoId) ?? num(pr.precio), bruto = r2(precio * l.cantidad - l.descuento);
            filas.push({ productoId: l.productoId, preparacionId: null, nombre: pr.nombre, cantidad: l.cantidad, precio, descuento: l.descuento, bruto, afectacion: pr.afectacion, costo: num(pr.costo), lotes: usados });
          } else {
            const o = (await c.query<{ codigo: string; estado: string; tipo: string; agencia_id: string; paciente_id: string | null; costo_total: string; formula: string; precio: string | null; precio_orden: string | null; afectacion: string | null; producto_id: string | null }>(
              `SELECT o.codigo, o.estado, o.tipo, o.agencia_id, o.paciente_id, o.costo_total, f.nombre AS formula, pr.precio_con_igv AS precio, o.precio AS precio_orden, pr.afectacion_igv AS afectacion, f.producto_id
                 FROM core.orden_preparacion o JOIN core.formula_maestra f ON f.id = o.formula_id LEFT JOIN core.producto pr ON pr.id = f.producto_id
                WHERE o.id = $1 FOR UPDATE OF o`, [l.preparacionId])).rows[0];
            if (!o) throw fallo(422, 'PREPARACION_INEXISTENTE', 'Una preparación del carrito no existe.');
            // Flujo A del informe: se cobra al registrar la receta; la firma del Q.F. es lo que libera la etiqueta y la entrega.
            if (o.estado !== 'VERIFICADA' && o.estado !== 'PREPARADA') throw fallo(409, 'SIN_VERIFICACION', `${o.codigo}: la preparación todavía no está registrada como preparada.`);
            if ((await c.query("SELECT 1 FROM core.venta_detalle d JOIN core.venta v ON v.id = d.venta_id WHERE d.orden_preparacion_id = $1 AND v.estado = 'CONFIRMADA'", [l.preparacionId])).rowCount) throw fallo(409, 'YA_VENDIDA', `${o.codigo} ya se cobró en otra venta.`);
            if (o.tipo !== 'DEMANDA') throw fallo(422, 'PREPARACION_DE_STOCK', `${o.codigo} es producción para stock: véndela como producto.`);
            if (o.agencia_id !== u.agenciaId) throw fallo(409, 'OTRA_AGENCIA', `${o.codigo} se preparó en otra agencia.`);
            if (pacienteId && o.paciente_id !== pacienteId) throw fallo(422, 'PREPARACION_DE_OTRO', `${o.codigo} es de otro paciente.`);
            if (l.cantidad !== 1) throw fallo(422, 'CANTIDAD_PREPARACION', 'Una preparación se entrega completa (cantidad 1).');
            // Producto de catálogo: su precio de lista. Preparación al paso: el que se indica, o el pactado en la orden.
            const precio = o.precio !== null ? num(o.precio) : l.precio ?? (o.precio_orden !== null ? num(o.precio_orden) : undefined);
            if (precio === undefined || (!cortesia && precio <= 0)) throw fallo(422, 'SIN_PRECIO', `${o.codigo}: indica el precio de la preparación.`);
            // Precio libre (fórmula sin producto de catálogo): por debajo de su costo es un descuento encubierto.
            if (o.precio === null && !cortesia && precio - l.descuento < num(o.costo_total) - 0.005 && !u.permisos.has('descuentos.aprobar')) {
              throw fallo(403, 'PRECIO_BAJO_COSTO', `${o.codigo}: el precio queda bajo su costo (S/ ${num(o.costo_total).toFixed(2)}); requiere a un usuario con descuentos.aprobar.`);
            }
            const bruto = r2(precio - l.descuento);
            filas.push({ productoId: o.producto_id, preparacionId: l.preparacionId!, nombre: `${o.formula} (${o.codigo})`, cantidad: 1, precio, descuento: l.descuento, bruto,
              afectacion: o.afectacion ?? '10', costo: num(o.costo_total), lotes: [] });
          }
        }
        for (const f of filas) {
          if (IGV === 0 && f.afectacion === '10') f.afectacion = '20'; // IGV apagado: SUNAT no admite una operación gravada con 0 %
          if (f.bruto < 0) throw fallo(422, 'DESCUENTO_MAYOR', `${f.nombre}: el descuento supera el precio.`);
          const pct = f.precio * f.cantidad > 0 ? f.descuento / (f.precio * f.cantidad) : 0;
          if (pct > descMax + 1e-9 && !u.permisos.has('descuentos.aprobar')) {
            throw fallo(403, 'DESCUENTO_NO_AUTORIZADO', `${f.nombre}: el descuento supera el ${Math.round(descMax * 100)} % permitido; requiere a un usuario con descuentos.aprobar.`);
          }
        }
        const t = totales(filas.map((f) => ({ bruto: f.bruto, afectacion: f.afectacion })), cortesia, IGV);
        const totalVenta = r2(filas.reduce((s, f) => s + f.bruto, 0));
        if (d.comprobante === 'BOLETA' && totalVenta >= num(params.boleta_monto_identificacion ?? '700') && !['DNI', 'CE', 'RUC'].includes(cli.tipoDoc)) {
          throw fallo(422, 'BOLETA_SIN_DOCUMENTO', `Desde S/ ${params.boleta_monto_identificacion ?? 700} la boleta exige el documento del cliente.`);
        }

        // Pagos (RF-28): suman exactamente el total; el efectivo puede exceder (se devuelve vuelto).
        let vuelto = 0;
        const pagos = [] as Array<{ medio: string; monto: number; referencia: string }>;
        if (cortesia) {
          if (d.pagos.length) throw fallo(422, 'CORTESIA_SIN_PAGO', 'Una cortesía no lleva pagos.');
        } else {
          const medios = (await c.query<{ codigo: string; requiere_operacion: boolean; en_ventas: boolean; activo: boolean; es_credito: boolean }>(
            'SELECT codigo, requiere_operacion, en_ventas, activo, es_credito FROM core.medio_pago WHERE codigo = ANY($1)', [d.pagos.map((x) => x.medio)])).rows;
          for (const x of d.pagos) {
            const m = medios.find((y) => y.codigo === x.medio);
            if (!m || !m.activo || !m.en_ventas || m.es_credito) throw fallo(422, 'MEDIO_INVALIDO', `Medio de pago no disponible en el POS: ${x.medio}.`);
            if (m.requiere_operacion && !x.referencia) throw fallo(422, 'SIN_OPERACION', `${x.medio}: indica el número de operación.`);
          }
          const pagado = r2(d.pagos.reduce((s, x) => s + x.monto, 0));
          const efectivo = r2(d.pagos.filter((x) => x.medio === 'EFECTIVO').reduce((s, x) => s + x.monto, 0));
          if (pagado + 0.001 < totalVenta) throw fallo(422, 'PAGO_INCOMPLETO', `Falta cobrar S/ ${r2(totalVenta - pagado).toFixed(2)}.`);
          vuelto = r2(pagado - totalVenta);
          if (vuelto > 0.001 && vuelto > efectivo + 0.001) throw fallo(422, 'PAGO_EXCEDIDO', 'Solo el efectivo puede exceder el total (para dar vuelto).');
          // El vuelto se descuenta del efectivo (una sola vez): en caja queda solo lo cobrado.
          let porDevolver = vuelto;
          for (const x of d.pagos) {
            const quita = x.medio === 'EFECTIVO' ? Math.min(porDevolver, x.monto) : 0;
            porDevolver = r2(porDevolver - quita);
            pagos.push({ ...x, monto: r2(x.monto - quita) });
          }
        }
        const pagosNetos = pagos.filter((x) => x.monto > 0);
        const forma = cortesia ? 'CORTESIA' : pagosNetos.length === 1 ? pagosNetos[0].medio : 'MIXTO';

        // Cliente de facturación: se busca o se crea por su documento (queda para la próxima venta).
        let clienteId: string | null = null;
        if (cli.tipoDoc !== '-' && cli.numero) {
          const tipoDoc = cli.tipoDoc === 'RUC' ? 'RUC' : cli.tipoDoc === 'CE' ? 'CE' : 'DNI';
          clienteId = (await c.query<{ id: string }>('SELECT id FROM core.cliente WHERE doc_tipo = $1 AND doc_numero = $2', [tipoDoc, cli.numero])).rows[0]?.id ?? null;
          if (!clienteId) {
            clienteId = (await c.query<{ id: string }>(`INSERT INTO core.cliente (codigo, nombre, doc_tipo, doc_numero, direccion, paciente_id)
              VALUES ('CLI-' || lpad((SELECT coalesce(max(substring(codigo from 5)::int), 0) + 1 FROM core.cliente WHERE codigo ~ '^CLI-[0-9]+$')::text, 4, '0'), $1, $2, $3, $4,
                      (SELECT id FROM core.paciente WHERE tipo_doc = $2 AND nro_doc = $3 AND $2 <> 'RUC' LIMIT 1)) RETURNING id`,
              [cli.nombre, tipoDoc, cli.numero, cli.direccion])).rows[0].id;
          }
        }

        const neto = filas.reduce((s, f) => s + (f.afectacion === '10' ? f.bruto / (1 + IGV) : f.bruto), 0);
        const costo = filas.reduce((s, f) => s + f.costo * f.cantidad, 0);
        const codigo = (await c.query<{ n: string }>(`SELECT 'VTA-' || to_char(now(),'YYYY') || '-' || lpad(nextval('core.venta_correlativo_seq')::text, 6, '0') AS n`)).rows[0].n;
        const numeracion = await siguienteNumero(c, u.agenciaId, d.comprobante, turno.caja_id);
        const venta = (await c.query<{ id: string }>(
          `INSERT INTO core.venta (codigo, cliente_id, forma_pago, ventas_netas, costo_ventas, utilidad, margen, vendedor, vendedor_id, idempotency_key, canal,
                                   total_con_igv, comprobante_tipo, serie, correlativo, base, igv, agencia_id, paciente_id, medico_id, receta_id, turno_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'POS',$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
          [codigo, clienteId, forma, (cortesia ? 0 : neto).toFixed(4), costo.toFixed(4), ((cortesia ? 0 : neto) - costo).toFixed(4),
            neto > 0 && !cortesia ? ((neto - costo) / neto).toFixed(6) : '0', u.nombre, u.id, clave ?? null, t.total.toFixed(4), d.comprobante,
            numeracion.serie, numeracion.numero, r2(t.gravada + t.exonerada + t.inafecta).toFixed(2), t.igv.toFixed(2), u.agenciaId, pacienteId, medicoId, d.recetaId ?? null, turno.id])).rows[0];

        for (const f of filas) {
          const precioNeto = f.afectacion === '10' ? f.precio / (1 + IGV) : f.precio;
          await c.query(`INSERT INTO core.venta_detalle (venta_id, producto_id, producto, cantidad, precio_con_igv, precio_neto, costo_unitario, utilidad, margen,
                           orden_preparacion_id, afectacion_igv, descuento, lotes)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [venta.id, f.productoId, f.nombre, f.cantidad, (cortesia ? 0 : f.precio).toFixed(4), (cortesia ? 0 : precioNeto).toFixed(4), f.costo.toFixed(6),
              ((cortesia ? 0 : precioNeto) - f.costo).toFixed(4) , precioNeto > 0 && !cortesia ? ((precioNeto - f.costo) / precioNeto).toFixed(6) : '0',
              f.preparacionId, f.afectacion, f.descuento.toFixed(4), JSON.stringify(f.lotes)]);
          if (f.preparacionId) {
            // Con firma se entrega ya; sin ella queda cobrada y se entrega al firmar. El precio cobrado es el del historial.
            await c.query(`UPDATE core.orden_preparacion SET estado = CASE WHEN estado = 'VERIFICADA' THEN 'ENTREGADA' ELSE estado END,
                             precio = CASE WHEN $2::numeric > 0 THEN $2 ELSE precio END, actualizado_en = now() WHERE id = $1`, [f.preparacionId, f.precio.toFixed(2)]);
            await c.query(`UPDATE core.receta_medica r SET estado = 'ATENDIDA' FROM core.receta_medica_item i, core.orden_preparacion o
                            WHERE o.id = $1 AND i.id = o.receta_item_id AND r.id = i.receta_id AND r.estado = 'REGISTRADA'
                              AND NOT EXISTS (SELECT 1 FROM core.receta_medica_item x WHERE x.receta_id = r.id AND x.id <> i.id)`, [f.preparacionId]);
            continue;
          }
          // Salida de stock por lote (el trigger consume el mismo lote FEFO vigente dentro del almacén).
          let stock = num((await c.query<{ stock: string }>('SELECT stock FROM core.producto WHERE id = $1', [f.productoId])).rows[0].stock);
          for (const lt of f.lotes) {
            stock = r6(stock - lt.cantidad);
            await c.query(`INSERT INTO core.movimiento_inventario
                (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,registrado_por,almacen_id,lote,vence_en,motivo_tipo)
              VALUES ('VENTA','PRODUCTO',$1,$2,$3,$4,$5,$6,$7,$4,$8,$9,$10,$11,'CONSUMO')`,
              [f.productoId, codigo, (-lt.cantidad).toFixed(6), f.costo.toFixed(6), (-lt.cantidad * f.costo).toFixed(4), stock.toFixed(6), (stock * f.costo).toFixed(4), u.id, almacen, lt.lote, lt.venceEn]);
          }
          await c.query('UPDATE core.producto SET stock = $1 WHERE id = $2', [stock.toFixed(6), f.productoId]);
        }
        for (const x of pagosNetos) {
          await c.query('INSERT INTO core.venta_pago (venta_id, turno_id, medio, monto, referencia) VALUES ($1,$2,$3,$4,$5)', [venta.id, turno.id, x.medio, x.monto.toFixed(2), x.referencia]);
        }
        const electronico = Boolean(CODIGO_SUNAT[d.comprobante]);
        const retenido = d.comprobante === 'BOLETA' && await boletasAlCierre();
        const comp = (await c.query<{ id: string }>(
          `INSERT INTO core.comprobante (venta_id, agencia_id, tipo, codigo_sunat, serie, numero, cliente_tipo_doc, cliente_nro_doc, cliente_nombre, cliente_direccion,
             op_gravada, op_exonerada, op_inafecta, op_gratuita, igv, total, estado_sunat, emitido_por, igv_tasa, retenido)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
          [venta.id, u.agenciaId, d.comprobante, CODIGO_SUNAT[d.comprobante], numeracion.serie, numeracion.numero, SUNAT_DOC[cli.tipoDoc], cli.numero,
            cli.tipoDoc === '-' ? 'CLIENTES VARIOS' : cli.nombre.toUpperCase(), cli.direccion, t.gravada, t.exonerada, t.inafecta, t.gratuita, t.igv, t.total,
            electronico ? 'PENDIENTE' : 'NO_APLICA', u.id, IGV, retenido])).rows[0];
        if (d.recetaId) await c.query("UPDATE core.receta_medica SET estado = 'ATENDIDA' WHERE id = $1 AND estado = 'REGISTRADA'", [d.recetaId]);
        if (d.cotizacionId) {
          // RF-27: la cotización vigente de esta agencia queda convertida en esta venta (una sola vez).
          const cot = (await c.query(`UPDATE core.cotizacion SET estado = 'CONVERTIDA', venta_id = $1, actualizado_en = now()
              WHERE id = $2 AND agencia_id = $3 AND estado IN ('EMITIDA','ENVIADA','ACEPTADA') AND vence_en >= core.hoy_lima() RETURNING id`, [venta.id, d.cotizacionId, u.agenciaId])).rowCount;
          if (!cot) throw fallo(409, 'COTIZACION_NO_VIGENTE', 'La cotización ya fue convertida, está anulada o venció.');
          await c.query('UPDATE core.venta SET cotizacion_id = $1 WHERE id = $2', [d.cotizacionId, venta.id]);
        }
        return { id: venta.id, codigo, comprobanteId: comp.id, serie: numeracion.serie, numero: numeracion.numero, total: t.total, vuelto, electronico, retenido };
      });
      invalidar('cat:'); invalidar('agg:');
      // Envío inmediato a SUNAT/OSE; si falla queda PENDIENTE y la tarea en segundo plano lo reintenta. La boleta espera el cierre de caja.
      const sunat = r.retenido ? { estado: 'PENDIENTE', mensaje: 'Se envía a SUNAT al cerrar la caja.' } : r.electronico ? await enviarSinEsperar(r.comprobanteId) : null;
      await auditar({ ...actor(req), accion: cortesia ? 'VENTA_CORTESIA' : 'VENTA_POS', entidad: 'venta', entidadId: r.id,
        detalle: { codigo: r.codigo, comprobante: `${r.serie}-${r.numero}`, total: r.total, lineas: d.lineas.length }, ip: req.ip });
      return reply.code(201).send({ ...r, estadoSunat: sunat?.estado ?? 'NO_APLICA', mensajeSunat: sunat?.mensaje ?? '' });
    });
  });

  /**
   * Anular una venta del POS: el stock vuelve a su lote y almacén.
   * · Con la caja de la venta todavía abierta: sin nota de crédito. El dinero sale de esa misma caja y a SUNAT se le comunica la baja
   *   (la boleta que esperaba el cierre no se envía como venta: solo se informa su baja).
   * · Con esa caja ya cerrada: el dinero sale del turno de quien anula y el comprobante electrónico se revierte con nota de crédito (motivo 01).
   */
  app.post('/pos/ventas/:id/anular', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pos.anular')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ motivo: z.string().trim().min(5, 'Escribe el motivo (mínimo 5 caracteres)').max(250) }).safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.success ? 'Venta inválida.' : p.error.issues[0]?.message ?? 'Motivo inválido.'));
    const u = req.usuario!;
    return responder(reply, async () => {
      const r = await tx(async (c) => {
        const v = (await c.query<{ codigo: string; estado: string; canal: string; agencia_id: string; turno_id: string | null }>('SELECT codigo, estado, canal, agencia_id, turno_id FROM core.venta WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!v || v.canal !== 'POS') throw fallo(404, 'NO_ENCONTRADO', 'La venta no existe.');
        if (v.estado !== 'CONFIRMADA') throw fallo(409, 'YA_ANULADA', 'La venta ya está anulada.');
        if (v.agencia_id !== u.agenciaId && !u.permisos.has('agencias.consolidado')) throw fallo(403, 'SIN_ACCESO_AGENCIA', 'La venta es de otra agencia.');
        const comp = (await c.query<{ id: string; tipo: string; estado_sunat: string; cliente_tipo_doc: string; cliente_nro_doc: string; cliente_nombre: string; cliente_direccion: string;
          op_gravada: string; op_exonerada: string; op_inafecta: string; op_gratuita: string; igv: string; igv_tasa: string; total: string; en_plazo: boolean }>(
          `SELECT c.*, ${EN_PLAZO_BAJA} AS en_plazo FROM core.comprobante c WHERE venta_id = $1 AND tipo NOT LIKE 'NC_%' AND estado <> 'ANULADO' ORDER BY creado_en DESC LIMIT 1 FOR UPDATE`, [id])).rows[0];
        const pagos = (await c.query<{ medio: string; monto: string; referencia: string }>('SELECT medio, monto, referencia FROM core.venta_pago WHERE venta_id = $1', [id])).rows;
        const electronico = comp?.tipo === 'BOLETA' || comp?.tipo === 'FACTURA';
        // Candado compartido, como al vender: el cierre de esa caja espera a esta anulación.
        const suTurno = (await c.query<{ id: string }>("SELECT id FROM core.turno_caja WHERE id = $1 AND estado = 'ABIERTO' FOR SHARE", [v.turno_id])).rows[0];
        const directa = Boolean(suTurno) && (!electronico || comp.en_plazo);
        const turno = directa ? suTurno : await turnoAbierto(c, u.id, v.agencia_id);
        if (pagos.length && !turno) throw fallo(409, 'SIN_TURNO', 'Abre tu turno de caja en esa agencia: la devolución del dinero sale de tu caja.');
        // Stock de vuelta a su lote (mismo lote y vencimiento, mismo almacén de la agencia).
        const lineas = (await c.query<{ producto_id: string | null; orden_preparacion_id: string | null; costo_unitario: string; lotes: Array<{ lote: string; venceEn: string | null; cantidad: number }> }>(
          'SELECT producto_id, orden_preparacion_id, costo_unitario, lotes FROM core.venta_detalle WHERE venta_id = $1', [id])).rows;
        const almacen = await almacenProductos(c, v.agencia_id);
        for (const l of lineas) {
          if (l.orden_preparacion_id) {
            // Una preparación magistral entregada no vuelve al stock: queda anulada con la venta.
            await c.query("UPDATE core.orden_preparacion SET estado = 'ANULADA', motivo_anulacion = $2, actualizado_en = now() WHERE id = $1", [l.orden_preparacion_id, `Venta ${v.codigo} anulada: ${p.data.motivo}`]);
            continue;
          }
          let stock = num((await c.query<{ stock: string }>('SELECT stock FROM core.producto WHERE id = $1 FOR UPDATE', [l.producto_id])).rows[0].stock);
          for (const lt of l.lotes) {
            stock = r6(stock + lt.cantidad);
            await c.query(`INSERT INTO core.movimiento_inventario
                (tipo,item_tipo,producto_id,documento,cantidad,costo_unitario,valor,saldo_cantidad,saldo_valor,cpp,registrado_por,almacen_id,lote,vence_en,motivo_tipo)
              VALUES ('DEVOLUCION','PRODUCTO',$1,$2,$3,$4,$5,$6,$7,$4,$8,$9,$10,$11,'DEVOLUCION')`,
              [l.producto_id, `${v.codigo} anulada`, lt.cantidad.toFixed(6), num(l.costo_unitario).toFixed(6), (lt.cantidad * num(l.costo_unitario)).toFixed(4),
                stock.toFixed(6), (stock * num(l.costo_unitario)).toFixed(4), u.id, almacen, lt.lote, lt.venceEn]);
          }
          await c.query('UPDATE core.producto SET stock = $1 WHERE id = $2', [stock.toFixed(6), l.producto_id]);
        }
        for (const x of pagos) {
          await c.query('INSERT INTO core.venta_pago (venta_id, turno_id, medio, monto, referencia) VALUES ($1,$2,$3,$4,$5)', [id, turno!.id, x.medio, (-num(x.monto)).toFixed(2), `Devolución ${x.referencia}`.trim()]);
        }
        let nc: string | null = null;
        if (electronico && !directa) {
          const tipoNc = comp.tipo === 'BOLETA' ? 'NC_BOLETA' : 'NC_FACTURA';
          const n = await siguienteNumero(c, v.agencia_id, tipoNc, await cajaDeVenta(c, id));
          nc = (await c.query<{ id: string }>(
            `INSERT INTO core.comprobante (venta_id, agencia_id, tipo, codigo_sunat, serie, numero, cliente_tipo_doc, cliente_nro_doc, cliente_nombre, cliente_direccion,
               op_gravada, op_exonerada, op_inafecta, op_gratuita, igv, total, referencia_id, motivo, estado_sunat, emitido_por, igv_tasa)
             VALUES ($1,$2,$3,'07',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'PENDIENTE',$18,$19) RETURNING id`,
            [id, v.agencia_id, tipoNc, n.serie, n.numero, comp.cliente_tipo_doc, comp.cliente_nro_doc, comp.cliente_nombre, comp.cliente_direccion,
              comp.op_gravada, comp.op_exonerada, comp.op_inafecta, comp.op_gratuita, comp.igv, comp.total, comp.id, `01 · Anulación de la operación: ${p.data.motivo}`, u.id, comp.igv_tasa])).rows[0].id;
        } else if (comp) {
          await c.query("UPDATE core.comprobante SET estado = 'ANULADO', motivo = $2, baja_estado = $3, retenido = retenido AND $4, intentos = 0, actualizado_en = now() WHERE id = $1",
            // Nubefact solo anula lo que ya tiene registrado: ahí la boleta retenida primero se envía.
            [comp.id, p.data.motivo, electronico && comp.estado_sunat !== 'RECHAZADO' ? 'PENDIENTE' : 'NO_APLICA', (await leerConfig('facturacion')).proveedor !== 'NUBEFACT']);
        }
        await c.query("UPDATE core.venta SET estado = 'ANULADA', anulada_en = now(), anulada_por = $2, motivo_anulacion = $3 WHERE id = $1", [id, u.id, p.data.motivo]);
        return { codigo: v.codigo, nc, baja: electronico && directa ? comp.id : null };
      });
      invalidar('cat:'); invalidar('agg:');
      if (r.nc) await enviarComprobante(r.nc);
      if (r.baja) await comunicarBaja(r.baja);
      await auditar({ ...actor(req), accion: 'VENTA_POS_ANULADA', entidad: 'venta', entidadId: id, detalle: { codigo: r.codigo, motivo: p.data.motivo, notaCredito: r.nc }, ip: req.ip });
      return { id, estado: 'ANULADA', notaCreditoId: r.nc };
    });
  });

  /* --------------------------------------------------------------- comprobantes */
  /** Filtros de la pantalla: los comparten la lista y el Excel del contador. Lo pendiente o rechazado se ve completo, sin importar la fecha. */
  const FILTRO = `($1 OR c.agencia_id::text = $2) AND ($6 IN ('PENDIENTE','RECHAZADO') OR c.fecha_emision BETWEEN coalesce($3::date, core.hoy_lima() - 30) AND coalesce($4::date, core.hoy_lima()))
                 AND ($5 = '' OR c.tipo = $5) AND ($6 = '' OR (c.estado_sunat = $6 AND NOT c.retenido) OR ((c.estado_sunat = 'ACEPTADO' OR c.retenido) AND c.baja_estado = $6))
                 AND ($7 = '' OR (c.serie || '-' || c.numero) ILIKE '%' || $7 || '%' OR c.cliente_nro_doc LIKE $7 || '%' OR lower(c.cliente_nombre) LIKE '%' || lower($7) || '%')
                 AND ($8 = '' OR c.agencia_id::text = $8)`;
  const filtros = (req: FastifyRequest) => {
    const { desde, hasta, tipo = '', estadoSunat = '', q: texto = '', agencia = '' } = req.query as Record<string, string | undefined>;
    const fecha = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    return [req.usuario!.permisos.has('agencias.consolidado'), req.usuario!.agenciaId, fecha(desde), fecha(hasta), tipo, estadoSunat, String(texto).trim().slice(0, 60), agencia];
  };

  app.get('/facturacion/comprobantes', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'comprobantes.ver')) return;
    return q(`SELECT c.id, c.venta_id AS "ventaId", c.tipo, c.serie, c.numero, c.fecha_emision::text AS fecha, c.cliente_nro_doc AS "clienteDoc", c.cliente_nombre AS cliente,
                     c.total, c.op_gratuita AS gratuita, c.estado, c.estado_sunat AS "estadoSunat", c.sunat_mensaje AS "sunatMensaje", c.baja_estado AS "bajaEstado", c.retenido, c.intentos,
                     a.nombre AS agencia, v.codigo AS venta, v.estado AS "estadoVenta", u.nombre AS "emitidoPor", ${CANJEABLE} AS canjeable
                FROM core.comprobante c JOIN core.agencia a ON a.id = c.agencia_id JOIN core.venta v ON v.id = c.venta_id JOIN core.usuario u ON u.id = c.emitido_por
               WHERE ${FILTRO} ORDER BY c.creado_en DESC LIMIT 500`, filtros(req));
  });

  // Cuántos esperan a SUNAT, de cualquier fecha: contador de las pestañas.
  app.get('/facturacion/pendientes', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'comprobantes.ver')) return;
    return uno(`SELECT count(*) FILTER (WHERE x = 'PENDIENTE')::int AS pendientes, count(*) FILTER (WHERE x = 'RECHAZADO')::int AS rechazados FROM (
        SELECT CASE WHEN c.estado_sunat = 'ACEPTADO' OR c.retenido THEN c.baja_estado ELSE c.estado_sunat END x FROM core.comprobante c
         WHERE ($1 OR c.agencia_id::text = $2) AND (c.estado_sunat IN ('PENDIENTE','RECHAZADO') OR c.baja_estado IN ('PENDIENTE','RECHAZADO'))) s`,
      [req.usuario!.permisos.has('agencias.consolidado'), req.usuario!.agenciaId]);
  });

  /**
   * Registro de ventas para el contador: 9 columnas fijas, con los filtros de la pantalla. Los importes son los que recibió SUNAT
   * (base = total − IGV: con productos exonerados no es total ÷ 1.18). Las notas de crédito restan, como en el reporte F-15.
   */
  app.get('/facturacion/contador', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'comprobantes.ver')) return;
    const cfg = await leerConfig('facturacion') as Record<string, string>;
    const filas = await q<{ fecha: string; tipo: string; codigo_sunat: string; serie: string; numero: string; doc: string; cliente: string; igv: string; total: string; estado: string }>(
      `SELECT c.fecha_emision::text fecha, c.tipo, c.codigo_sunat, c.serie, c.numero, c.cliente_nro_doc doc, c.cliente_nombre cliente, c.igv, c.total, c.estado
         FROM core.comprobante c WHERE ${FILTRO} AND c.codigo_sunat IS NOT NULL
          AND ($6 = 'RECHAZADO' OR c.estado_sunat <> 'RECHAZADO') AND ($9 OR c.codigo_sunat = '01') AND ($10 OR c.estado NOT IN ('ANULADO','CONVERTIDO')) AND ($11 OR NOT coalesce(c.prueba, false))
        ORDER BY c.fecha_emision, c.serie, c.numero`, [...filtros(req), cfg.contadorTipos !== 'FACTURAS', cfg.contadorAnuladas !== 'OMITIR', esPrueba(cfg)]);
    const libro: Array<Record<string, unknown>> = filas.map((c) => {
      const s = c.estado !== 'EMITIDO' ? 0 : c.tipo.startsWith('NC_') ? -1 : 1, total = r2(s * num(c.total)), igv = r2(s * num(c.igv));
      return { FECHA: new Date(`${c.fecha}T00:00:00Z`), TIPO: c.codigo_sunat, SERIE: c.serie, 'NRO DOC': String(c.numero).padStart(6, '0'), 'R.U.C': c.doc === '-' ? '' : c.doc,
        'RAZ SOCIAL': cfg.contadorNombre === 'CORTO' ? c.cliente.slice(0, 50) : c.cliente, 'BASE IMP.': r2(total - igv), IGV: igv, TOTAL: total };
    });
    if (!libro.length) return reply.code(404).send(error(404, 'SIN_DATOS', 'No hay boletas, facturas ni notas con esos filtros.'));
    if (cfg.contadorTotales === 'SI') {
      const suma = (k: string) => r2(libro.reduce((t, x) => t + (x[k] as number), 0));
      libro.push({ FECHA: '', TIPO: '', SERIE: '', 'NRO DOC': '', 'R.U.C': '', 'RAZ SOCIAL': 'TOTAL', 'BASE IMP.': suma('BASE IMP.'), IGV: suma('IGV'), TOTAL: suma('TOTAL') });
    }
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Cache-Control', 'no-store').send(libroExcel('Registro de ventas', libro));
  });

  // Representación impresa (ticket 80 mm): datos del emisor, líneas, totales y el QR de SUNAT.
  app.get('/facturacion/comprobantes/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'comprobantes.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El comprobante no existe.'));
    const c = await uno<Record<string, string>>(
      `SELECT c.*, c.fecha_emision::text AS fecha, to_char(c.creado_en AT TIME ZONE 'America/Lima', 'HH24:MI') AS hora, a.nombre AS agencia, a.direccion AS agencia_direccion, a.codigo_sunat AS establecimiento, n.nombre AS negocio, n.ruc, n.direccion AS negocio_direccion,
              r.serie AS ref_serie, r.numero AS ref_numero, r.tipo AS ref_tipo, v.codigo AS venta, v.estado AS estado_venta,
              ${CANJEABLE} AS canjeable, ${CANJE_DUDOSO} AS canje_dudoso, ${CANJE_DESDE}::text AS canje_desde, core.hoy_lima()::text AS hoy,
              (SELECT x.serie || '-' || x.numero FROM core.comprobante x WHERE x.referencia_id = c.id AND x.tipo NOT LIKE 'NC_%' LIMIT 1) AS canjeado_por,
              EXISTS (SELECT 1 FROM core.turno_caja t WHERE t.id = v.turno_id AND t.estado = 'ABIERTO') AND (c.codigo_sunat IS NULL OR ${EN_PLAZO_BAJA}) AS anula_directo, trim(pa.nombres || ' ' || pa.apellidos) AS paciente, u.nombre AS emitido_por_nombre
         FROM core.comprobante c JOIN core.agencia a ON a.id = c.agencia_id CROSS JOIN core.negocio n JOIN core.venta v ON v.id = c.venta_id
         LEFT JOIN core.comprobante r ON r.id = c.referencia_id LEFT JOIN core.paciente pa ON pa.id = v.paciente_id JOIN core.usuario u ON u.id = c.emitido_por
        WHERE c.id = $1 AND ($2 OR c.agencia_id::text = $3)`, [id, req.usuario!.permisos.has('agencias.consolidado'), req.usuario!.agenciaId]);
    if (!c) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El comprobante no existe en tu agencia.'));
    const lineas = await q<Record<string, string>>('SELECT producto, cantidad, precio_con_igv AS precio, descuento, afectacion_igv AS afectacion FROM core.venta_detalle WHERE venta_id = $1 ORDER BY id', [c.venta_id]);
    const pagos = await q<Record<string, string>>('SELECT medio, monto, referencia FROM core.venta_pago WHERE venta_id = $1 AND monto > 0 ORDER BY id', [c.venta_id]);
    const cfg = await leerConfig('facturacion') as Record<string, string>;
    // QR (Anexo 6 de la RS 097-2012, 6.4.3): RUC|tipo|serie|número|IGV|total|fecha|tipo doc|nro doc|valor resumen; nivel Q.
    const qr = c.codigo_sunat ? await QRCode.toDataURL([c.ruc, c.codigo_sunat, c.serie, c.numero, c.igv, c.total, c.fecha, c.cliente_tipo_doc, c.cliente_nro_doc, c.hash].join('|'),
      { errorCorrectionLevel: 'Q', margin: 0, width: 240 }) : null;
    return {
      id: c.id, tipo: c.tipo, codigoSunat: c.codigo_sunat, serie: c.serie, numero: Number(c.numero), fecha: c.fecha, hora: c.hora, estado: c.estado,
      // Pendiente de envío: vale el ambiente de ahora. Ya enviado: el ambiente en que se envió.
      prueba: Boolean(c.codigo_sunat) && (c.estado_sunat === 'PENDIENTE' ? esPrueba(cfg) : Boolean(c.prueba)), estadoSunat: c.estado_sunat,
      sunatMensaje: c.sunat_mensaje, retenido: Boolean(c.retenido), bajaEstado: c.baja_estado, bajaMensaje: c.baja_mensaje, canjeadoPor: c.canjeado_por,
      canje: c.canjeable ? { desde: c.canje_desde, hasta: c.hoy, dudoso: Boolean(c.canje_dudoso) } : null, anulaDirecto: Boolean(c.anula_directo), hash: c.hash, enlacePdf: c.enlace_pdf, motivo: c.motivo, referencia: c.ref_serie ? `${c.ref_serie}-${c.ref_numero}` : null, referenciaTipo: c.ref_tipo,
      emisor: { nombre: c.negocio, razonSocial: cfg.razonSocial ?? '', domicilioFiscal: [cfg.direccion, cfg.distrito, cfg.provincia, cfg.departamento].filter(Boolean).join(' - '),
        ruc: c.ruc, direccion: c.agencia_direccion || c.negocio_direccion, agencia: c.agencia, establecimiento: c.establecimiento },
      cliente: { tipoDoc: c.cliente_tipo_doc, numero: c.cliente_nro_doc, nombre: c.cliente_nombre, direccion: c.cliente_direccion }, paciente: c.paciente,
      totales: { gravada: num(c.op_gravada), exonerada: num(c.op_exonerada), inafecta: num(c.op_inafecta), gratuita: num(c.op_gratuita), igv: num(c.igv), igvTasa: num(c.igv_tasa), total: num(c.total), letras: montoEnLetras(num(c.total)) },
      lineas: lineas.map((l) => ({ producto: l.producto, cantidad: num(l.cantidad), precio: num(l.precio), descuento: num(l.descuento), afectacion: l.afectacion })),
      pagos: pagos.map((p) => ({ medio: p.medio, monto: num(p.monto), referencia: p.referencia })), venta: c.venta, ventaId: c.venta_id, estadoVenta: c.estado_venta,
      emitidoPor: c.emitido_por_nombre, qr,
    };
  });

  app.post('/facturacion/comprobantes/:id/reenviar', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'comprobantes.reenviar')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El comprobante no existe.'));
    const c = await uno<{ estado: string; estado_sunat: string; codigo_sunat: string | null; baja_estado: string; retenido: boolean }>('SELECT estado, estado_sunat, codigo_sunat, baja_estado, retenido FROM core.comprobante WHERE id = $1 AND ($2 OR agencia_id::text = $3)',
      [id, req.usuario!.permisos.has('agencias.consolidado'), req.usuario!.agenciaId]);
    if (!c) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El comprobante no existe.'));
    if (c.estado === 'CONVERTIDO') return reply.code(409).send(error(409, 'CANJEADO', 'Este comprobante ya se canjeó por otro: no se envía.'));
    const anulada = c.estado === 'ANULADO' && c.retenido;
    const baja = (c.estado_sunat === 'ACEPTADO' || anulada) && ['PENDIENTE', 'RECHAZADO'].includes(c.baja_estado);
    if (!c.codigo_sunat || ((c.estado_sunat === 'ACEPTADO' || anulada) && !baja)) return reply.code(409).send(error(409, 'NO_REENVIABLE', 'Solo se reenvía un comprobante electrónico pendiente o rechazado.'));
    // Enviar ahora una boleta que esperaba el cierre.
    if (c.retenido && !baja) await q("UPDATE core.comprobante SET retenido = false WHERE id = $1 AND estado = 'EMITIDO'", [id]);
    const r = baja ? await comunicarBaja(id) : await enviarComprobante(id);
    await auditar({ ...actor(req), accion: 'COMPROBANTE_REENVIADO', entidad: 'comprobante', entidadId: id, detalle: { estado: r.estado, mensaje: r.mensaje }, ip: req.ip });
    return r;
  });

  // Canje de una boleta o factura que SUNAT ya no acepta. Es la misma venta: no toca stock, caja ni pagos.
  app.post('/facturacion/comprobantes/:id/canjear', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'comprobantes.canjear')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ motivo: z.string().trim().min(5, 'Escribe el motivo (mínimo 5 caracteres)').max(250), fecha: z.string().date('La fecha no es válida'), confirmado: z.boolean().default(false) }).safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.success ? 'Comprobante inválido.' : p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const u = req.usuario!, d = p.data;
    return responder(reply, async () => {
      const r = await tx(async (c) => {
        // Mismo orden de candados que la anulación: venta → comprobante.
        const venta = (await c.query<{ id: string }>('SELECT id FROM core.venta WHERE id = (SELECT venta_id FROM core.comprobante WHERE id = $1) FOR UPDATE', [id])).rows[0];
        const x = venta && (await c.query<{ agencia_id: string; tipo: string; serie: string; numero: number; fecha: string; canjeable: boolean; dudoso: boolean; enviando: boolean; fecha_ok: boolean; desde: string }>(
          `SELECT c.agencia_id, c.tipo, c.serie, c.numero, c.fecha_emision::text AS fecha, ${CANJEABLE} AS canjeable, ${CANJE_DUDOSO} AS dudoso, coalesce(c.enviando_hasta > now(), false) AS enviando,
                  $2::date BETWEEN ${CANJE_DESDE} AND core.hoy_lima() AS fecha_ok, to_char(${CANJE_DESDE}, 'DD/MM/YYYY') AS desde
             FROM core.comprobante c JOIN core.venta v ON v.id = c.venta_id WHERE c.id = $1 FOR UPDATE OF c`, [id, d.fecha])).rows[0];
        if (!x || (x.agencia_id !== u.agenciaId && !u.permisos.has('agencias.consolidado'))) throw fallo(404, 'NO_ENCONTRADO', 'El comprobante no existe en tu agencia.');
        if (x.enviando) throw fallo(409, 'EN_CURSO', 'Se está enviando a SUNAT en este momento: espera un minuto y mira su estado.');
        if (!x.canjeable) throw fallo(409, 'NO_CANJEABLE', 'Solo se canjea una boleta o factura vigente que SUNAT rechazó o que venció sin llegarle. Lo que SUNAT ya aceptó se corrige con nota de crédito.');
        if (!x.fecha_ok) throw fallo(422, 'FECHA_FUERA_DE_PLAZO', `Con esa fecha SUNAT no lo aceptaría: elige entre el ${x.desde} y hoy.`);
        if (x.dudoso && !d.confirmado) throw fallo(409, 'CONFIRMAR_NO_LLEGO', 'Este comprobante pudo haber llegado a SUNAT. Compruébalo antes de canjearlo: la venta quedaría declarada dos veces.');
        const n = await siguienteNumero(c, x.agencia_id, x.tipo, await cajaDeVenta(c, venta.id));
        const nuevo = (await c.query<{ id: string }>(
          `INSERT INTO core.comprobante (venta_id, agencia_id, tipo, codigo_sunat, serie, numero, fecha_emision, cliente_tipo_doc, cliente_nro_doc, cliente_nombre, cliente_direccion,
             op_gravada, op_exonerada, op_inafecta, op_gratuita, igv, total, referencia_id, estado_sunat, emitido_por, igv_tasa)
           SELECT venta_id, agencia_id, tipo, codigo_sunat, $2, $3, $4, cliente_tipo_doc, cliente_nro_doc, cliente_nombre, cliente_direccion,
             op_gravada, op_exonerada, op_inafecta, op_gratuita, igv, total, id, 'PENDIENTE', $5, igv_tasa FROM core.comprobante WHERE id = $1 RETURNING id`, [id, n.serie, n.numero, d.fecha, u.id])).rows[0];
        // El anterior queda guardado con lo que respondió SUNAT, pero ya no se envía ni suma.
        await c.query("UPDATE core.comprobante SET estado = 'CONVERTIDO', estado_sunat = 'NO_APLICA', motivo = $2, proximo_intento = NULL, actualizado_en = now() WHERE id = $1", [id, d.motivo]);
        await c.query('UPDATE core.venta SET serie = $2, correlativo = $3 WHERE id = $1', [venta.id, n.serie, n.numero]);
        return { id: nuevo.id, ...n, anterior: `${x.serie}-${x.numero}`, fechaAnterior: x.fecha };
      });
      const sunat = await enviarComprobante(r.id);
      await auditar({ ...actor(req), accion: 'COMPROBANTE_CANJEADO', entidad: 'comprobante', entidadId: id, ip: req.ip,
        detalle: { anterior: r.anterior, fechaAnterior: r.fechaAnterior, nuevo: `${r.serie}-${r.numero}`, fecha: d.fecha, motivo: d.motivo, comproboQueNoLlego: d.confirmado } });
      return reply.code(201).send({ id: r.id, serie: r.serie, numero: r.numero, estadoSunat: sunat.estado, mensaje: sunat.mensaje });
    });
  });

  // Nota de pedido → boleta o factura (RF-25), sin volver a registrar la venta.
  app.post('/facturacion/comprobantes/:id/convertir', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pos.vender')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ tipo: z.enum(['BOLETA', 'FACTURA']), cliente: ClienteDoc }).safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.success ? 'Comprobante inválido.' : p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const cli = p.data.cliente;
    if (p.data.tipo === 'FACTURA' && (cli.tipoDoc !== 'RUC' || !docValido('RUC', cli.numero) || !cli.nombre || NOMBRE_GENERICO.test(cli.nombre) || !cli.direccion)) {
      return reply.code(422).send(error(422, 'DATOS_CLIENTE', 'La factura exige RUC válido, razón social y dirección.'));
    }
    const u = req.usuario!;
    return responder(reply, async () => {
      const r = await tx(async (c) => {
        // Mismo orden de candados que la anulación (venta → comprobante): una venta anulada a la vez no se factura.
        const ventaDe = (await c.query<{ venta_id: string }>('SELECT venta_id FROM core.comprobante WHERE id = $1', [id])).rows[0];
        if (!ventaDe) throw fallo(404, 'NO_ENCONTRADO', 'El comprobante no existe.');
        const ve = (await c.query<{ estado: string }>('SELECT estado FROM core.venta WHERE id = $1 FOR UPDATE', [ventaDe.venta_id])).rows[0];
        if (ve?.estado !== 'CONFIRMADA') throw fallo(409, 'VENTA_ANULADA', 'La venta está anulada: no se emite comprobante.');
        const nota = (await c.query<{ venta_id: string; agencia_id: string; tipo: string; estado: string; op_gravada: string; op_exonerada: string; op_inafecta: string; igv: string; igv_tasa: string; total: string }>(
          'SELECT venta_id, agencia_id, tipo, estado, op_gravada, op_exonerada, op_inafecta, igv, igv_tasa, total FROM core.comprobante WHERE id = $1 FOR UPDATE', [id])).rows[0];
        if (!nota) throw fallo(404, 'NO_ENCONTRADO', 'El comprobante no existe.');
        if (nota.tipo !== 'NOTA_PEDIDO' || nota.estado !== 'EMITIDO') throw fallo(409, 'NO_CONVERTIBLE', 'Solo se convierte una nota de pedido vigente.');
        if (nota.agencia_id !== u.agenciaId) throw fallo(403, 'SIN_ACCESO_AGENCIA', 'La nota de pedido es de otra agencia.');
        const n = await siguienteNumero(c, nota.agencia_id, p.data.tipo, await cajaDeVenta(c, nota.venta_id));
        // Con la caja de la venta abierta, la boleta espera su cierre como cualquier otra.
        const retenido = p.data.tipo === 'BOLETA' && await boletasAlCierre()
          && Boolean((await c.query("SELECT 1 FROM core.turno_caja t JOIN core.venta v ON v.turno_id = t.id WHERE v.id = $1 AND t.estado = 'ABIERTO'", [nota.venta_id])).rowCount);
        const nuevo = (await c.query<{ id: string }>(
          `INSERT INTO core.comprobante (venta_id, agencia_id, tipo, codigo_sunat, serie, numero, cliente_tipo_doc, cliente_nro_doc, cliente_nombre, cliente_direccion,
             op_gravada, op_exonerada, op_inafecta, igv, total, referencia_id, estado_sunat, emitido_por, igv_tasa, retenido)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'PENDIENTE',$17,$18,$19) RETURNING id`,
          [nota.venta_id, nota.agencia_id, p.data.tipo, CODIGO_SUNAT[p.data.tipo], n.serie, n.numero, SUNAT_DOC[cli.tipoDoc], cli.numero,
            cli.tipoDoc === '-' ? 'CLIENTES VARIOS' : cli.nombre.toUpperCase(), cli.direccion, nota.op_gravada, nota.op_exonerada, nota.op_inafecta, nota.igv, nota.total, id, u.id, nota.igv_tasa, retenido])).rows[0];
        await c.query("UPDATE core.comprobante SET estado = 'CONVERTIDO', actualizado_en = now() WHERE id = $1", [id]);
        await c.query('UPDATE core.venta SET comprobante_tipo = $2, serie = $3, correlativo = $4 WHERE id = $1', [nota.venta_id, p.data.tipo, n.serie, n.numero]);
        return { id: nuevo.id, serie: n.serie, numero: n.numero, retenido };
      });
      const sunat = r.retenido ? { estado: 'PENDIENTE' } : await enviarComprobante(r.id);
      await auditar({ ...actor(req), accion: 'NOTA_PEDIDO_CONVERTIDA', entidad: 'comprobante', entidadId: id, detalle: { nuevo: `${r.serie}-${r.numero}`, tipo: p.data.tipo }, ip: req.ip });
      return reply.code(201).send({ ...r, estadoSunat: sunat.estado });
    });
  });

  /* ------------------------------------------------------------------ consultas */
  app.get('/consultas/:tipo/:numero', { preHandler: autenticar, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!exigir(req, reply, 'consultas.documento')) return;
    const { tipo, numero } = req.params as { tipo: string; numero: string };
    const T = tipo.toUpperCase();
    if (!((T === 'DNI' && /^\d{8}$/.test(numero)) || (T === 'RUC' && docValido('RUC', numero)))) {
      return reply.code(422).send(error(422, 'DOCUMENTO_INVALIDO', T === 'RUC' ? 'RUC inválido.' : 'El DNI tiene 8 dígitos.'));
    }
    const d = await consultarDocumento(T as 'DNI' | 'RUC', numero);
    if (!d) return reply.code(404).send(error(404, 'SIN_DATOS', 'No se encontraron datos: escríbelos a mano.'));
    return d;
  });

  /* ------------------------------------------------------------- caja por turno */
  async function resumenTurno(turnoId: string) {
    const t = await uno<{ id: string; codigo: string; monto_inicial: string; abierto_en: string; estado: string; usuario: string; agencia: string; agencia_id: string; caja_id: string; caja: string }>(
      `SELECT t.id, t.codigo, t.monto_inicial, t.abierto_en, t.estado, t.agencia_id, t.caja_id, k.nombre AS caja, u.nombre AS usuario, a.nombre AS agencia FROM core.turno_caja t
         JOIN core.caja k ON k.id = t.caja_id JOIN core.usuario u ON u.id = t.usuario_id JOIN core.agencia a ON a.id = t.agencia_id WHERE t.id = $1`, [turnoId]);
    if (!t) return null;
    const porMedio = await q<{ medio: string; monto: string; ventas: string }>(
      'SELECT medio, sum(monto) monto, count(DISTINCT venta_id) ventas FROM core.venta_pago WHERE turno_id = $1 GROUP BY medio ORDER BY medio', [turnoId]);
    const movs = await q<{ tipo: string; monto: string; concepto: string; creado_en: string; aCajaGrande: boolean }>('SELECT tipo, monto, concepto, creado_en, a_caja_grande AS "aCajaGrande" FROM core.turno_movimiento WHERE turno_id = $1 ORDER BY id', [turnoId]);
    const ingresos = movs.filter((m) => m.tipo === 'INGRESO').reduce((s, m) => s + num(m.monto), 0);
    const egresos = movs.filter((m) => m.tipo === 'EGRESO').reduce((s, m) => s + num(m.monto), 0);
    const esperado: Record<string, number> = { EFECTIVO: r2(num(t.monto_inicial) + ingresos - egresos) };
    for (const m of porMedio) esperado[m.medio] = r2((esperado[m.medio] ?? 0) + num(m.monto));
    const ventas = Number((await uno<{ n: string }>("SELECT count(*) n FROM core.venta WHERE turno_id = $1 AND estado = 'CONFIRMADA'", [turnoId]))?.n ?? 0);
    const porEnviar = Number((await uno<{ n: string }>("SELECT count(*) n FROM core.comprobante c JOIN core.venta v ON v.id = c.venta_id WHERE v.turno_id = $1 AND c.retenido AND c.estado = 'EMITIDO'", [turnoId]))?.n ?? 0);
    // Número que saldrá en la próxima venta de cada tipo. Es referencial: el definitivo se toma al cobrar (otra caja puede compartir la serie).
    const series = await q<{ tipo: string; proximo: string }>(`SELECT tipo, serie || '-' || (correlativo + 1) AS proximo FROM core.serie_agencia WHERE agencia_id = $1 AND ${SERIE_DE_CAJA} AND activo`, [t.agencia_id, t.caja_id]);
    return { id: t.id, codigo: t.codigo, estado: t.estado, usuario: t.usuario, agencia: t.agencia, caja: t.caja, proximos: Object.fromEntries(series.map((s) => [s.tipo, s.proximo])), abiertoEn: t.abierto_en, montoInicial: num(t.monto_inicial),
      ventas, porEnviar, porMedio: porMedio.map((m) => ({ medio: m.medio, monto: num(m.monto) })), movimientos: movs.map((m) => ({ ...m, monto: num(m.monto) })), esperado };
  }

  app.get('/caja/turno', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.turno')) return;
    const t = await turnoAbierto(null, req.usuario!.id, req.usuario!.agenciaId);
    return t ? await resumenTurno(t.id) : null;
  });

  // Cajas de la agencia para abrir turno: cuál está libre y quién tiene las demás.
  app.get('/caja/cajas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.turno')) return;
    return q(`SELECT k.id, k.nombre, u.nombre AS "ocupadaPor" FROM core.caja k
                LEFT JOIN core.turno_caja t ON t.caja_id = k.id AND t.estado = 'ABIERTO' LEFT JOIN core.usuario u ON u.id = t.usuario_id
               WHERE k.agencia_id::text = $1 AND k.estado = 'ACTIVA' ORDER BY k.creado_en, k.nombre`, [req.usuario!.agenciaId]);
  });

  app.post('/caja/turno/abrir', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.turno')) return;
    const p = z.object({ montoInicial: z.number().min(0).max(100_000), cajaId: z.string().uuid().optional() }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Indica el monto inicial (sencillo).'));
    const u = req.usuario!;
    if (await turnoAbierto(null, u.id, u.agenciaId)) return reply.code(409).send(error(409, 'TURNO_ABIERTO', 'Ya tienes un turno abierto en esta agencia.'));
    return responder(reply, async () => {
      const t = await tx(async (c) => {
        // Candado en la caja: dos personas no la abren a la vez.
        const cajas = (await c.query<{ id: string; nombre: string }>("SELECT id, nombre FROM core.caja WHERE agencia_id::text = $1 AND estado = 'ACTIVA' AND ($2::uuid IS NULL OR id = $2) ORDER BY creado_en FOR UPDATE", [u.agenciaId, p.data.cajaId ?? null])).rows;
        if (!cajas.length) throw fallo(422, 'CAJA_INVALIDA', 'Esa caja no está activa en tu agencia.');
        if (cajas.length > 1) throw fallo(422, 'ELIGE_CAJA', 'Elige qué caja vas a abrir.');
        const de = (await c.query<{ nombre: string }>("SELECT u.nombre FROM core.turno_caja t JOIN core.usuario u ON u.id = t.usuario_id WHERE t.caja_id = $1 AND t.estado = 'ABIERTO'", [cajas[0].id])).rows[0];
        if (de) throw fallo(409, 'CAJA_OCUPADA', `${cajas[0].nombre} ya la tiene abierta ${de.nombre}. Elige otra caja o espera a que cierre su turno.`);
        const n = (await c.query<{ id: string; codigo: string }>(
          `INSERT INTO core.turno_caja (codigo, agencia_id, usuario_id, monto_inicial, caja_id) VALUES ('TUR-' || lpad(nextval('core.turno_caja_correlativo_seq')::text, 6, '0'), $1, $2, $3, $4) RETURNING id, codigo`,
          [u.agenciaId, u.id, p.data.montoInicial.toFixed(2), cajas[0].id])).rows[0];
        return { ...n, caja: cajas[0].nombre };
      });
      await auditar({ ...actor(req), accion: 'TURNO_ABIERTO', entidad: 'turno_caja', entidadId: t.id, detalle: { codigo: t.codigo, caja: t.caja, montoInicial: p.data.montoInicial }, ip: req.ip });
      return reply.code(201).send(await resumenTurno(t.id));
    });
  });

  app.post('/caja/turno/movimientos', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.turno')) return;
    const p = z.object({ tipo: z.enum(['INGRESO', 'EGRESO']), monto: z.number().positive().max(100_000), concepto: z.string().trim().min(3).max(150), aCajaGrande: z.boolean().default(false) })
      .refine((x) => !x.aCajaGrande || x.tipo === 'EGRESO', 'Solo un egreso va a Caja grande.').safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const u = req.usuario!;
    const t = await turnoAbierto(null, u.id, u.agenciaId);
    if (!t) return reply.code(409).send(error(409, 'SIN_TURNO', 'No tienes un turno abierto.'));
    if (p.data.tipo === 'EGRESO') {
      const r = await resumenTurno(t.id);
      if (p.data.monto > (r?.esperado.EFECTIVO ?? 0) + 0.001) return reply.code(409).send(error(409, 'SIN_EFECTIVO', 'El egreso supera el efectivo esperado en caja.'));
    }
    await q('INSERT INTO core.turno_movimiento (turno_id, tipo, monto, concepto, usuario_id, a_caja_grande) VALUES ($1,$2,$3,$4,$5,$6)', [t.id, p.data.tipo, p.data.monto.toFixed(2), p.data.concepto, u.id, p.data.aCajaGrande]);
    await auditar({ ...actor(req), accion: `TURNO_${p.data.tipo}`, entidad: 'turno_caja', entidadId: t.id, detalle: p.data, ip: req.ip });
    return reply.code(201).send(await resumenTurno(t.id));
  });

  // Cierre con arqueo: lo contado por medio de pago frente a lo esperado; la diferencia queda registrada.
  app.post('/caja/turno/cerrar', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.turno')) return;
    const p = z.object({ contado: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{1,19}$/), z.number().min(0).max(10_000_000)), observacion: z.string().trim().max(300).default('') }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Indica lo contado por medio de pago.'));
    const u = req.usuario!;
    const t = await turnoAbierto(null, u.id, u.agenciaId);
    if (!t) return reply.code(409).send(error(409, 'SIN_TURNO', 'No tienes un turno abierto.'));
    return responder(reply, async () => {
    const cerrado = await tx(async (c) => {
    // Candado exclusivo: espera a las ventas en curso del turno (tienen el compartido) antes de calcular lo esperado.
    if (!(await c.query("SELECT 1 FROM core.turno_caja WHERE id = $1 AND estado = 'ABIERTO' FOR UPDATE", [t.id])).rowCount) throw fallo(409, 'SIN_TURNO', 'El turno ya se cerró.');
    const r = (await resumenTurno(t.id))!;
    const medios = new Set([...Object.keys(r.esperado), ...Object.keys(p.data.contado)]);
    // Esperado negativo (devolvió más de lo que cobró con ese medio): no hay nada que contar, así que no es un sobrante.
    const contado: Record<string, number> = Object.fromEntries([...medios].map((m) => [m, r2((r.esperado[m] ?? 0) < 0 && !p.data.contado[m] ? r.esperado[m] : p.data.contado[m] ?? 0)]));
    const detalle = [...medios].map((m) => ({ medio: m, esperado: r2(r.esperado[m] ?? 0), contado: contado[m], diferencia: r2(contado[m] - (r.esperado[m] ?? 0)) }));
    const diferencia = r2(detalle.reduce((s, x) => s + x.diferencia, 0));
    if (Math.abs(diferencia) > 0.005 && p.data.observacion.length < 5) throw fallo(422, 'OBSERVACION_REQUERIDA', `Hay una diferencia de S/ ${diferencia.toFixed(2)}: explica en la observación.`);
    await c.query(`UPDATE core.turno_caja SET estado = 'CERRADO', cerrado_en = now(), esperado = $2, contado = $3, diferencia = $4, observacion = $5 WHERE id = $1 AND estado = 'ABIERTO'`,
      [t.id, JSON.stringify(r.esperado), JSON.stringify(contado), diferencia.toFixed(2), p.data.observacion]);
    // El dinero rendido entra a Caja grande en esta misma operación. Sin cuenta para un medio, el turno cierra igual y queda por ingresar.
    const cajaGrande = await ingresarCierre(c, t.id, u.id);
    await auditar({ ...actor(req), accion: 'TURNO_CERRADO', entidad: 'turno_caja', entidadId: t.id, detalle: { codigo: t.codigo, diferencia, detalle, cajaGrande }, ip: req.ip });
    return { id: t.id, codigo: t.codigo, diferencia, detalle, porEnviar: r.porEnviar, cajaGrande };
    });
    // Caja cerrada: sus boletas salen ya a SUNAT, por detrás. Si algo falla, la tarea en segundo plano las retoma.
    void reintentarPendientes().catch(() => {});
    return cerrado;
    });
  });

  app.get('/caja/turnos', { preHandler: autenticar }, async (req, reply) => {
    const u = req.usuario!, todos = u.permisos.has('caja.turnos.ver');
    if (!todos && !exigir(req, reply, 'caja.turno')) return; // sin ese permiso, cada cajero ve solo los suyos
    return q(`SELECT t.id, t.codigo, t.estado, t.abierto_en AS "abiertoEn", t.cerrado_en AS "cerradoEn", t.monto_inicial AS "montoInicial", t.diferencia, t.observacion, t.en_caja_grande IS NOT NULL AS "enCajaGrande",
                     u.nombre AS cajero, a.nombre AS agencia, k.nombre AS caja,
                     (SELECT coalesce(sum(monto), 0) FROM core.venta_pago p WHERE p.turno_id = t.id) AS cobrado,
                     (SELECT count(*)::int FROM core.venta v WHERE v.turno_id = t.id AND v.estado = 'CONFIRMADA') AS ventas
                FROM core.turno_caja t JOIN core.usuario u ON u.id = t.usuario_id JOIN core.agencia a ON a.id = t.agencia_id JOIN core.caja k ON k.id = t.caja_id
               WHERE CASE WHEN $3 THEN $1 OR t.agencia_id::text = $2 ELSE t.usuario_id = $4 END ORDER BY t.abierto_en DESC LIMIT 200`, [u.permisos.has('agencias.consolidado'), u.agenciaId, todos, u.id]);
  });

  /** Turno que el usuario puede ver: el suyo o, con caja.turnos.ver, los de su agencia (todas con consolidado). */
  async function turnoVisible(req: FastifyRequest, reply: FastifyReply) {
    const { id } = req.params as { id: string }, u = req.usuario!;
    if (!u.permisos.has('caja.turnos.ver') && !exigir(req, reply, 'caja.turno')) return null;
    const t = uuidOk(id) ? await uno<{ id: string; codigo: string; estado: string; usuario_id: string; agencia_id: string; caja_id: string; diferencia: string | null; cerrado_en: string | null }>('SELECT id, codigo, estado, usuario_id, agencia_id, caja_id, diferencia, cerrado_en FROM core.turno_caja WHERE id = $1', [id]) : null;
    if (t && (t.usuario_id === u.id || (u.permisos.has('caja.turnos.ver') && (t.agencia_id === u.agenciaId || u.permisos.has('agencias.consolidado'))))) return t;
    void reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El turno no existe o no es tuyo.'));
    return null;
  }

  // Liquidación del turno: todo lo vendido, cobrado, devuelto y rendido. Sirve para verla y para imprimirla.
  app.get('/caja/turnos/:id', { preHandler: autenticar }, async (req, reply) => {
    const v = await turnoVisible(req, reply);
    if (!v) return;
    const r = (await resumenTurno(v.id))!;
    const t = (await uno<{ cerrado_en: string | null; esperado: Record<string, number> | null; contado: Record<string, number> | null; diferencia: string | null; observacion: string; impresiones: number; en_caja_grande: string | null; direccion: string }>(
      'SELECT t.cerrado_en, t.esperado, t.contado, t.diferencia, t.observacion, t.impresiones, t.en_caja_grande, a.direccion FROM core.turno_caja t JOIN core.agencia a ON a.id = t.agencia_id WHERE t.id = $1', [v.id]))!;
    const [medios, ventasPorMedio, porTipo, devoluciones, comprobantes, ingresos] = await Promise.all([
      q<{ codigo: string; nombre: string }>('SELECT codigo, nombre FROM core.medio_pago'),
      q<{ medio: string; monto: string }>('SELECT p.medio, sum(p.monto) monto FROM core.venta_pago p WHERE p.turno_id = $1 AND p.monto > 0 GROUP BY p.medio ORDER BY p.medio', [v.id]),
      q<{ tipo: string; cantidad: number; total: string; gratuita: string }>(`SELECT c.tipo, count(*)::int cantidad, sum(c.total) total, sum(c.op_gratuita) gratuita FROM core.comprobante c JOIN core.venta v ON v.id = c.venta_id
          WHERE v.turno_id = $1 AND c.tipo NOT LIKE 'NC_%' AND c.estado <> 'CONVERTIDO' GROUP BY c.tipo ORDER BY c.tipo`, [v.id]),
      q<{ comprobante: string; cliente: string; motivo: string; medios: string; monto: string; nota: string | null }>(`SELECT v.serie || '-' || v.correlativo comprobante, c.cliente_nombre cliente, coalesce(v.motivo_anulacion, '') motivo,
            coalesce(string_agg(DISTINCT p.medio, ', '), '') medios, coalesce(-sum(p.monto), 0) monto, (SELECT n.serie || '-' || n.numero FROM core.comprobante n WHERE n.venta_id = v.id AND n.tipo LIKE 'NC_%' LIMIT 1) nota
          FROM core.venta v JOIN LATERAL (SELECT cliente_nombre FROM core.comprobante WHERE venta_id = v.id AND tipo NOT LIKE 'NC_%' ORDER BY creado_en DESC LIMIT 1) c ON true
          LEFT JOIN core.venta_pago p ON p.venta_id = v.id AND p.monto < 0
         WHERE v.estado = 'ANULADA' AND (p.turno_id = $1 OR (p.id IS NULL AND v.turno_id = $1)) GROUP BY v.id, c.cliente_nombre ORDER BY v.anulada_en`, [v.id]),
      q<{ id: string; tipo: string; comprobante: string; cliente: string; medios: string; total: string; anulado: boolean }>(`SELECT c.id, c.tipo, c.serie || '-' || c.numero comprobante, c.cliente_nombre cliente, c.total, v.estado = 'ANULADA' anulado,
            coalesce((SELECT string_agg(DISTINCT p.medio, ', ') FROM core.venta_pago p WHERE p.venta_id = v.id AND p.monto > 0), '') medios
          FROM core.comprobante c JOIN core.venta v ON v.id = c.venta_id WHERE v.turno_id = $1 AND c.tipo NOT LIKE 'NC_%' AND c.estado <> 'CONVERTIDO' ORDER BY c.creado_en`, [v.id]),
      q<{ codigo: string; cuenta: string; medio: string; monto: string }>(`SELECT m.codigo, k.nombre cuenta, m.medio, m.monto FROM core.movimiento_caja m JOIN core.cuenta_caja k ON k.codigo = m.cuenta
          WHERE m.origen_id = $1 AND m.tipo = 'CIERRE_TURNO' AND m.estado = 'VIGENTE' ORDER BY m.codigo`, [v.id]),
    ]);
    const nombre = (m: string) => medios.find((x) => x.codigo === m)?.nombre ?? m;
    const nombres = (l: string) => l.split(', ').filter(Boolean).map(nombre).join(', ');
    const esperado = t.esperado ?? r.esperado;
    return {
      id: r.id, codigo: r.codigo, estado: r.estado, cajero: r.usuario, agencia: r.agencia, direccion: t.direccion, caja: r.caja, abiertoEn: r.abiertoEn, cerradoEn: t.cerrado_en, montoInicial: r.montoInicial,
      ventasPorMedio: ventasPorMedio.map((m) => ({ medio: nombre(m.medio), monto: num(m.monto) })),
      porTipo: porTipo.map((x) => ({ tipo: x.tipo, cantidad: x.cantidad, total: num(x.total), gratuita: num(x.gratuita) })), movimientos: r.movimientos,
      devoluciones: devoluciones.map((d) => ({ ...d, medios: nombres(d.medios), monto: num(d.monto) })),
      cuadre: [...new Set([...Object.keys(esperado), ...Object.keys(t.contado ?? {})])].map((m) => ({ medio: nombre(m), esperado: r2(esperado[m] ?? 0), contado: t.contado ? r2(t.contado[m] ?? 0) : null, diferencia: t.contado ? r2((t.contado[m] ?? 0) - (esperado[m] ?? 0)) : null })),
      diferencia: t.diferencia === null ? null : num(t.diferencia), observacion: t.observacion, comprobantes: comprobantes.map((c) => ({ ...c, medios: nombres(c.medios), total: num(c.total) })),
      enCajaGrande: t.en_caja_grande !== null, cajaGrande: ingresos.map((m) => ({ codigo: m.codigo, cuenta: m.cuenta, medio: nombre(m.medio), monto: num(m.monto) })), impresiones: t.impresiones,
      firmas: ((await uno<{ valor: string }>("SELECT valor FROM core.parametro WHERE clave = 'liquidacion_firmas'"))?.valor ?? 'Cajero, Supervisor').split(',').map((x) => x.trim()).filter(Boolean),
      esMio: v.usuario_id === req.usuario!.id,
    };
  });

  // Cada impresión se cuenta y se audita: desde la segunda, el papel sale marcado COPIA.
  app.post('/caja/turnos/:id/imprimir', { preHandler: autenticar }, async (req, reply) => {
    const t = await turnoVisible(req, reply);
    if (!t) return;
    const n = (await q<{ impresiones: number }>("UPDATE core.turno_caja SET impresiones = impresiones + 1 WHERE id = $1 AND estado = 'CERRADO' RETURNING impresiones", [t.id]))[0]?.impresiones;
    if (!n) return reply.code(409).send(error(409, 'TURNO_ABIERTO', 'La liquidación se imprime cuando el turno está cerrado.'));
    await auditar({ ...actor(req), accion: n > 1 ? 'LIQUIDACION_REIMPRESA' : 'LIQUIDACION_IMPRESA', entidad: 'turno_caja', entidadId: t.id, detalle: { codigo: t.codigo, impresion: n }, ip: req.ip });
    return { numero: n, copia: n > 1, usuario: req.usuario!.nombre };
  });

  // Reabrir un turno mal cerrado: vuelve a su cajero y su dinero sale de Caja grande hasta el nuevo cierre.
  app.post('/caja/turnos/:id/reabrir', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.turnos.reabrir')) return;
    const p = z.object({ motivo: z.string().trim().min(5, 'Escribe el motivo (mínimo 5 caracteres)').max(250) }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Motivo inválido.'));
    const v = await turnoVisible(req, reply);
    if (!v) return;
    return responder(reply, async () => {
      await tx(async (c) => {
        const caja = (await c.query<{ nombre: string; estado: string }>('SELECT nombre, estado FROM core.caja WHERE id = $1 FOR UPDATE', [v.caja_id])).rows[0];
        if (!(await c.query("SELECT 1 FROM core.turno_caja WHERE id = $1 AND estado = 'CERRADO' FOR UPDATE", [v.id])).rowCount) throw fallo(409, 'TURNO_ABIERTO', 'Ese turno ya está abierto.');
        if (caja.estado !== 'ACTIVA') throw fallo(409, 'CAJA_INACTIVA', `${caja.nombre} está inactiva.`);
        if ((await c.query("SELECT 1 FROM core.turno_caja WHERE estado = 'ABIERTO' AND (caja_id = $1 OR (usuario_id = $2 AND agencia_id = $3))", [v.caja_id, v.usuario_id, v.agencia_id])).rowCount) {
          throw fallo(409, 'CAJA_OCUPADA', 'Esa caja o ese cajero ya tiene otro turno abierto: ciérralo primero.');
        }
        await retirarCierre(c, v.id, req.usuario!.id, `Turno reabierto: ${p.data.motivo}`);
        await c.query("UPDATE core.turno_caja SET estado = 'ABIERTO', cerrado_en = NULL, esperado = NULL, contado = NULL, diferencia = NULL, observacion = '', en_caja_grande = NULL WHERE id = $1", [v.id]);
      });
      await auditar({ ...actor(req), accion: 'TURNO_REABIERTO', entidad: 'turno_caja', entidadId: v.id, detalle: { codigo: v.codigo, motivo: p.data.motivo, cerradoEn: v.cerrado_en, diferencia: v.diferencia }, ip: req.ip });
      return { id: v.id, codigo: v.codigo, estado: 'ABIERTO' };
    });
  });
}
