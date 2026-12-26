import { q, num } from '../db.js';
import { rankingMedicos } from './gestion.js';

/**
 * Reportes de farmacia (informe Dermofarm §10, catálogo mínimo de 24). Aquí van los que la base no tenía; los que
 * ya existían (rentabilidad por producto y categoría, kárdex, stock crítico) se reutilizan con el filtro de agencia.
 * Todos admiten agencia (vacía = consolidado) y se exportan a Excel y PDF desde la misma pantalla de reportes.
 */
type Tipo = 'dinero' | 'pct' | 'num' | 'texto' | 'fecha' | 'semaforo';
type Col = { key: string; label: string; tipo?: Tipo };
type Filtro = { desde: string; hasta: string; agencia?: string };
export interface ReporteFarmacia { titulo: string; permiso: string; costos?: true; columnas: Col[];
  calcular: (f: Filtro) => Promise<{ filas: Record<string, unknown>[]; resumen?: Record<string, unknown> }> }

const ag = (f: Filtro) => f.agencia ?? null;
const dias = (a: string | null, b: string | null) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 36e5 * 10) / 10 : null);
const ESTADO_PREP: Record<string, string> = { PENDIENTE: 'Pendiente', EN_PREPARACION: 'En preparación', PREPARADA: 'Preparada (por verificar)', VERIFICADA: 'Lista para entregar',
  RECHAZADA: 'Rechazada por el Q.F.', ENTREGADA: 'Entregada', ANULADA: 'Anulada' };
const TIPO_COMP: Record<string, string> = { BOLETA: 'Boleta', FACTURA: 'Factura', NOTA_PEDIDO: 'Nota de pedido', CORTESIA: 'Cortesía', NC_BOLETA: 'N. crédito boleta', NC_FACTURA: 'N. crédito factura' };
const PERIODO_VENTA = `v.estado = 'CONFIRMADA' AND v.creado_en >= $1::date AND v.creado_en < $2::date + 1 AND ($3::uuid IS NULL OR v.agencia_id = $3)`;

export const REPORTES_FARMACIA: Record<string, ReporteFarmacia> = {
  'F-01': {
    titulo: 'Ventas por agencia y medio de pago', permiso: 'dashboard.ver',
    columnas: [{ key: 'agencia', label: 'Agencia' }, { key: 'ventas', label: 'Ventas', tipo: 'num' }, { key: 'cobrado', label: 'Cobrado', tipo: 'dinero' },
      { key: 'ticket', label: 'Ticket promedio', tipo: 'dinero' }, { key: 'efectivo', label: 'Efectivo', tipo: 'dinero' }, { key: 'yape', label: 'Yape', tipo: 'dinero' },
      { key: 'plin', label: 'Plin', tipo: 'dinero' }, { key: 'tarjeta', label: 'Tarjeta', tipo: 'dinero' }, { key: 'transferencia', label: 'Transferencia', tipo: 'dinero' },
      { key: 'otros', label: 'Otros', tipo: 'dinero' }, { key: 'boletas', label: 'Boletas', tipo: 'num' }, { key: 'facturas', label: 'Facturas', tipo: 'num' },
      { key: 'notas', label: 'Notas de pedido', tipo: 'num' }, { key: 'cortesias', label: 'Cortesías', tipo: 'num' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        SELECT a.nombre agencia, count(DISTINCT v.id) ventas, coalesce(sum(p.monto), 0) cobrado,
               coalesce(sum(p.monto) FILTER (WHERE p.medio = 'EFECTIVO'), 0) efectivo, coalesce(sum(p.monto) FILTER (WHERE p.medio = 'YAPE'), 0) yape,
               coalesce(sum(p.monto) FILTER (WHERE p.medio = 'PLIN'), 0) plin, coalesce(sum(p.monto) FILTER (WHERE p.medio = 'TARJETA'), 0) tarjeta,
               coalesce(sum(p.monto) FILTER (WHERE p.medio = 'TRANSFERENCIA'), 0) transferencia,
               coalesce(sum(p.monto) FILTER (WHERE p.medio NOT IN ('EFECTIVO','YAPE','PLIN','TARJETA','TRANSFERENCIA')), 0) otros,
               (SELECT count(*) FROM core.comprobante c JOIN core.venta x ON x.id = c.venta_id WHERE x.agencia_id = a.id AND c.tipo = 'BOLETA' AND c.estado <> 'CONVERTIDO' AND x.estado = 'CONFIRMADA' AND x.creado_en >= $1::date AND x.creado_en < $2::date + 1) boletas,
               (SELECT count(*) FROM core.comprobante c JOIN core.venta x ON x.id = c.venta_id WHERE x.agencia_id = a.id AND c.tipo = 'FACTURA' AND c.estado <> 'CONVERTIDO' AND x.estado = 'CONFIRMADA' AND x.creado_en >= $1::date AND x.creado_en < $2::date + 1) facturas,
               (SELECT count(*) FROM core.comprobante c JOIN core.venta x ON x.id = c.venta_id WHERE x.agencia_id = a.id AND c.tipo = 'NOTA_PEDIDO' AND x.estado = 'CONFIRMADA' AND x.creado_en >= $1::date AND x.creado_en < $2::date + 1) notas,
               (SELECT count(*) FROM core.comprobante c JOIN core.venta x ON x.id = c.venta_id WHERE x.agencia_id = a.id AND c.tipo = 'CORTESIA' AND x.estado = 'CONFIRMADA' AND x.creado_en >= $1::date AND x.creado_en < $2::date + 1) cortesias
          FROM core.agencia a JOIN core.venta v ON v.agencia_id = a.id LEFT JOIN core.venta_pago p ON p.venta_id = v.id
         WHERE ${PERIODO_VENTA} GROUP BY a.id, a.nombre ORDER BY cobrado DESC`, [f.desde, f.hasta, ag(f)]);
      const lista = filas.map((r) => {
        const o: Record<string, number | string> = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'agencia' ? v : num(v)]));
        return { ...o, ticket: Number(o.ventas) ? Math.round(Number(o.cobrado) / Number(o.ventas) * 100) / 100 : 0 } as Record<string, number | string>;
      });
      const total = lista.reduce((s, x) => s + Number(x.cobrado), 0), ventas = lista.reduce((s, x) => s + Number(x.ventas), 0);
      return { filas: lista, resumen: { cobrado: total, ventas, ticket: ventas ? Math.round(total / ventas * 100) / 100 : 0 } };
    },
  },
  'F-03': {
    titulo: 'Ventas atribuidas por médico', permiso: 'medicos.ver',
    columnas: [{ key: 'medico', label: 'Médico' }, { key: 'cmp', label: 'CMP' }, { key: 'especialidad', label: 'Especialidad' }, { key: 'recetas', label: 'Recetas', tipo: 'num' },
      { key: 'ventas', label: 'Ventas', tipo: 'num' }, { key: 'pacientes', label: 'Pacientes', tipo: 'num' }, { key: 'cobrado', label: 'Vendido', tipo: 'dinero' }, { key: 'ticket', label: 'Ticket promedio', tipo: 'dinero' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        WITH r AS (SELECT medico_id, count(*) n FROM core.receta_medica WHERE estado <> 'ANULADA' AND creado_en >= $1::date AND creado_en < $2::date + 1
                     AND ($3::uuid IS NULL OR agencia_id = $3) AND medico_id IS NOT NULL GROUP BY 1),
             v AS (SELECT v.medico_id, count(DISTINCT v.id) n, count(DISTINCT v.paciente_id) pac, coalesce(sum(p.monto), 0) monto
                     FROM core.venta v LEFT JOIN core.venta_pago p ON p.venta_id = v.id WHERE ${PERIODO_VENTA} AND v.medico_id IS NOT NULL GROUP BY 1)
        SELECT trim(m.apellidos || ' ' || m.nombres) medico, m.cmp, m.especialidad, coalesce(r.n, 0) recetas, coalesce(v.n, 0) ventas, coalesce(v.pac, 0) pacientes, coalesce(v.monto, 0) cobrado
          FROM core.medico m LEFT JOIN r ON r.medico_id = m.id LEFT JOIN v ON v.medico_id = m.id
         WHERE r.n IS NOT NULL OR v.n IS NOT NULL ORDER BY cobrado DESC, recetas DESC`, [f.desde, f.hasta, ag(f)]);
      return { filas: filas.map((r) => ({ ...r, recetas: num(r.recetas), ventas: num(r.ventas), pacientes: num(r.pacientes), cobrado: num(r.cobrado),
        ticket: num(r.ventas) ? Math.round(num(r.cobrado) / num(r.ventas) * 100) / 100 : 0 })) };
    },
  },
  'F-04': {
    titulo: 'Preparaciones por estado', permiso: 'produccion.ver',
    columnas: [{ key: 'estado', label: 'Estado' }, { key: 'cantidad', label: 'Preparaciones', tipo: 'num' }, { key: 'participacion', label: 'Participación', tipo: 'pct' },
      { key: 'horas', label: 'Antigüedad promedio (h)', tipo: 'num' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        SELECT estado, count(*) cantidad, avg(extract(epoch FROM (now() - creado_en)) / 3600) FILTER (WHERE estado IN ('PENDIENTE','EN_PREPARACION','PREPARADA','VERIFICADA')) horas
          FROM core.orden_preparacion WHERE tipo = 'DEMANDA' AND creado_en >= $1::date AND creado_en < $2::date + 1 AND ($3::uuid IS NULL OR agencia_id = $3)
         GROUP BY estado ORDER BY array_position(ARRAY['PENDIENTE','EN_PREPARACION','PREPARADA','VERIFICADA','ENTREGADA','RECHAZADA','ANULADA'], estado)`, [f.desde, f.hasta, ag(f)]);
      const total = filas.reduce((s, r) => s + num(r.cantidad), 0);
      return { filas: filas.map((r) => ({ estado: ESTADO_PREP[r.estado] ?? r.estado, cantidad: num(r.cantidad), participacion: total ? num(r.cantidad) / total : 0,
        horas: r.horas === null ? null : Math.round(num(r.horas) * 10) / 10 })), resumen: { total } };
    },
  },
  'F-05': {
    titulo: 'Tiempo de entrega de preparaciones', permiso: 'produccion.ver',
    columnas: [{ key: 'codigo', label: 'Preparación' }, { key: 'formula', label: 'Fórmula' }, { key: 'agencia', label: 'Agencia' }, { key: 'creada', label: 'Creada', tipo: 'fecha' },
      { key: 'hVerificacion', label: 'Horas hasta verificación', tipo: 'num' }, { key: 'hEntrega', label: 'Horas hasta entrega', tipo: 'num' }],
    async calcular(f) {
      const filas = await q<Record<string, string | null>>(`
        SELECT o.codigo, fm.nombre formula, a.nombre agencia, o.creado_en::text creada, o.verificado_en::text verificada, min(v.creado_en)::text entregada
          FROM core.orden_preparacion o JOIN core.formula_maestra fm ON fm.id = o.formula_id JOIN core.agencia a ON a.id = o.agencia_id
          JOIN core.venta_detalle d ON d.orden_preparacion_id = o.id JOIN core.venta v ON v.id = d.venta_id AND v.estado = 'CONFIRMADA'
         WHERE v.creado_en >= $1::date AND v.creado_en < $2::date + 1 AND ($3::uuid IS NULL OR o.agencia_id = $3)
         GROUP BY o.id, fm.nombre, a.nombre ORDER BY entregada DESC LIMIT 2000`, [f.desde, f.hasta, ag(f)]);
      const lista = filas.map((r) => ({ codigo: r.codigo, formula: r.formula, agencia: r.agencia, creada: r.creada, hVerificacion: dias(r.creada, r.verificada), hEntrega: dias(r.creada, r.entregada) }));
      const prom = (k: 'hVerificacion' | 'hEntrega') => { const v = lista.map((x) => x[k]).filter((x): x is number => x !== null); return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length * 10) / 10 : null; };
      return { filas: lista, resumen: { entregadas: lista.length, promedioVerificacion: prom('hVerificacion'), promedioEntrega: prom('hEntrega') } };
    },
  },
  'F-06': {
    titulo: 'Rendimiento por fórmula (teórico vs. real)', permiso: 'produccion.ver', costos: true,
    columnas: [{ key: 'formula', label: 'Fórmula' }, { key: 'preparaciones', label: 'Preparaciones', tipo: 'num' }, { key: 'valorTeorico', label: 'Insumos teóricos', tipo: 'dinero' },
      { key: 'valorReal', label: 'Insumos reales', tipo: 'dinero' }, { key: 'valorMerma', label: 'Merma', tipo: 'dinero' }, { key: 'desviacion', label: 'Desviación', tipo: 'pct' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        SELECT fm.nombre formula, count(DISTINCT o.id) preparaciones, coalesce(sum(c.cantidad_teorica * c.costo_unitario), 0) v_teorico, coalesce(sum(coalesce(c.cantidad_real, c.cantidad_teorica) * c.costo_unitario), 0) v_real
          FROM core.orden_preparacion o JOIN core.formula_maestra fm ON fm.id = o.formula_id LEFT JOIN core.orden_preparacion_consumo c ON c.orden_id = o.id
         WHERE o.estado IN ('PREPARADA','VERIFICADA','ENTREGADA','RECHAZADA') AND o.creado_en >= $1::date AND o.creado_en < $2::date + 1 AND ($3::uuid IS NULL OR o.agencia_id = $3)
         GROUP BY fm.nombre ORDER BY 4 - 3 DESC`, [f.desde, f.hasta, ag(f)]);
      return { filas: filas.map((r) => ({ formula: r.formula, preparaciones: num(r.preparaciones), valorTeorico: num(r.v_teorico), valorReal: num(r.v_real),
        valorMerma: Math.round((num(r.v_real) - num(r.v_teorico)) * 100) / 100, desviacion: num(r.v_teorico) ? (num(r.v_real) - num(r.v_teorico)) / num(r.v_teorico) : 0 })) };
    },
  },
  'F-07': {
    titulo: 'Costo y margen de preparaciones vendidas', permiso: 'costos.ver', costos: true,
    columnas: [{ key: 'fecha', label: 'Fecha', tipo: 'fecha' }, { key: 'preparacion', label: 'Preparación' }, { key: 'formula', label: 'Fórmula' }, { key: 'agencia', label: 'Agencia' },
      { key: 'venta', label: 'Venta neta (sin IGV)', tipo: 'dinero' }, { key: 'costo', label: 'Costo', tipo: 'dinero' }, { key: 'utilidad', label: 'Utilidad', tipo: 'dinero' }, { key: 'margen', label: 'Margen', tipo: 'pct' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        SELECT v.creado_en::text fecha, o.codigo preparacion, fm.nombre formula, a.nombre agencia, d.precio_neto * d.cantidad venta, d.costo_unitario * d.cantidad costo
          FROM core.venta_detalle d JOIN core.venta v ON v.id = d.venta_id JOIN core.orden_preparacion o ON o.id = d.orden_preparacion_id
          JOIN core.formula_maestra fm ON fm.id = o.formula_id JOIN core.agencia a ON a.id = v.agencia_id
         WHERE ${PERIODO_VENTA} ORDER BY v.creado_en DESC LIMIT 2000`, [f.desde, f.hasta, ag(f)]);
      const lista = filas.map((r) => { const venta = num(r.venta), costo = num(r.costo); return { fecha: r.fecha, preparacion: r.preparacion, formula: r.formula, agencia: r.agencia,
        venta, costo, utilidad: Math.round((venta - costo) * 100) / 100, margen: venta ? (venta - costo) / venta : 0 }; });
      const v = lista.reduce((s, x) => s + x.venta, 0), c = lista.reduce((s, x) => s + x.costo, 0);
      return { filas: lista, resumen: { venta: v, costo: c, margen: v ? (v - c) / v : 0 } };
    },
  },
  'F-11': {
    titulo: 'Lotes vencidos y por vencer (30/60/90 días)', permiso: 'inventario.ver',
    columnas: [{ key: 'tramo', label: 'Tramo' }, { key: 'tipo', label: 'Tipo' }, { key: 'item', label: 'Ítem' }, { key: 'lote', label: 'Lote' }, { key: 'almacen', label: 'Almacén' },
      { key: 'agencia', label: 'Agencia' }, { key: 'venceEn', label: 'Vence', tipo: 'fecha' }, { key: 'dias', label: 'Días', tipo: 'num' }, { key: 'saldo', label: 'Saldo', tipo: 'num' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        SELECT * FROM (
          SELECT 'Insumo' tipo, i.nombre item, l.lote, al.nombre almacen, a.nombre agencia, l.vence_en, sum(l.saldo) saldo, al.agencia_id
            FROM core.lote_insumo l JOIN core.insumo i ON i.id = l.insumo_id JOIN core.almacen al ON al.id = l.almacen_id LEFT JOIN core.agencia a ON a.id = al.agencia_id
           WHERE l.saldo > 0 AND l.vence_en IS NOT NULL GROUP BY 1, 2, 3, 4, 5, 6, 8
          UNION ALL
          SELECT 'Producto', p.nombre, l.lote, al.nombre, a.nombre, l.vence_en, sum(l.saldo), al.agencia_id
            FROM core.lote_producto l JOIN core.producto p ON p.id = l.producto_id JOIN core.almacen al ON al.id = l.almacen_id LEFT JOIN core.agencia a ON a.id = al.agencia_id
           WHERE l.saldo > 0 AND l.vence_en IS NOT NULL GROUP BY 1, 2, 3, 4, 5, 6, 8) x
         WHERE vence_en <= core.hoy_lima() + 90 AND ($1::uuid IS NULL OR agencia_id = $1) ORDER BY vence_en, item`, [ag(f)]);
      const lista = filas.map((r) => {
        const d = Math.round((Date.parse(r.vence_en) - Date.parse(new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 10))) / 864e5);
        return { tramo: d < 0 ? 'Vencido' : d <= 30 ? 'Hasta 30 días' : d <= 60 ? '31 a 60 días' : '61 a 90 días', tipo: r.tipo, item: r.item, lote: r.lote, almacen: r.almacen,
          agencia: r.agencia ?? '—', venceEn: String(r.vence_en).slice(0, 10), dias: d, saldo: num(r.saldo) };
      });
      return { filas: lista, resumen: { vencidos: lista.filter((x) => x.dias < 0).length, en30: lista.filter((x) => x.dias >= 0 && x.dias <= 30).length } };
    },
  },
  'F-13': {
    titulo: 'Compras por proveedor', permiso: 'compras.ver',
    columnas: [{ key: 'proveedor', label: 'Proveedor' }, { key: 'ruc', label: 'RUC' }, { key: 'compras', label: 'Compras', tipo: 'num' }, { key: 'total', label: 'Total comprado', tipo: 'dinero' },
      { key: 'plazo', label: 'Plazo promedio (días)', tipo: 'num' }, { key: 'ultima', label: 'Última compra', tipo: 'fecha' }],
    async calcular(f) {
      const filas = await q<Record<string, string | null>>(`
        SELECT p.razon_social proveedor, p.ruc, count(*) compras, sum(c.total) total, avg(c.vence_pago - c.fecha_compra) plazo, max(c.fecha_compra)::text ultima
          FROM core.compra c JOIN core.proveedor p ON p.id = c.proveedor_id
         WHERE c.estado <> 'ANULADA' AND c.fecha_compra BETWEEN $1::date AND $2::date GROUP BY p.id ORDER BY total DESC`, [f.desde, f.hasta]);
      return { filas: filas.map((r) => ({ ...r, compras: num(r.compras), total: num(r.total), plazo: r.plazo === null ? null : Math.round(num(r.plazo)) })) };
    },
  },
  'F-14': {
    titulo: 'Cierres de caja por turno', permiso: 'caja.turnos.ver',
    columnas: [{ key: 'turno', label: 'Turno' }, { key: 'agencia', label: 'Agencia' }, { key: 'caja', label: 'Caja' }, { key: 'cajero', label: 'Cajero' }, { key: 'apertura', label: 'Apertura', tipo: 'fecha' },
      { key: 'cierre', label: 'Cierre', tipo: 'fecha' }, { key: 'esperado', label: 'Esperado', tipo: 'dinero' }, { key: 'contado', label: 'Contado', tipo: 'dinero' },
      { key: 'diferencia', label: 'Diferencia', tipo: 'dinero' }, { key: 'observacion', label: 'Observación' }],
    async calcular(f) {
      const filas = await q<Record<string, string | null>>(`
        SELECT t.codigo turno, a.nombre agencia, k.nombre caja, u.nombre cajero, t.abierto_en::text apertura, t.cerrado_en::text cierre,
               (SELECT sum(value::numeric) FROM jsonb_each_text(coalesce(t.esperado, '{}'))) esperado, (SELECT sum(value::numeric) FROM jsonb_each_text(coalesce(t.contado, '{}'))) contado,
               t.diferencia, t.observacion
          FROM core.turno_caja t JOIN core.agencia a ON a.id = t.agencia_id JOIN core.caja k ON k.id = t.caja_id JOIN core.usuario u ON u.id = t.usuario_id
         WHERE t.estado = 'CERRADO' AND t.cerrado_en >= $1::date AND t.cerrado_en < $2::date + 1 AND ($3::uuid IS NULL OR t.agencia_id = $3) ORDER BY t.cerrado_en DESC`, [f.desde, f.hasta, ag(f)]);
      const lista = filas.map((r) => ({ ...r, esperado: num(r.esperado), contado: num(r.contado), diferencia: num(r.diferencia) }));
      return { filas: lista, resumen: { turnos: lista.length, conDiferencia: lista.filter((x) => Math.abs(x.diferencia) > 0.005).length, diferencia: lista.reduce((s, x) => s + x.diferencia, 0) } };
    },
  },
  'F-15': {
    titulo: 'Registro de ventas SUNAT (libro de ventas)', permiso: 'comprobantes.ver',
    columnas: [{ key: 'fecha', label: 'Fecha', tipo: 'fecha' }, { key: 'tipo', label: 'Tipo' }, { key: 'comprobante', label: 'Serie-número' }, { key: 'documento', label: 'Doc. cliente' },
      { key: 'cliente', label: 'Cliente' }, { key: 'gravada', label: 'Op. gravada', tipo: 'dinero' }, { key: 'exonerada', label: 'Op. exonerada', tipo: 'dinero' },
      { key: 'inafecta', label: 'Op. inafecta', tipo: 'dinero' }, { key: 'igv', label: 'IGV', tipo: 'dinero' }, { key: 'total', label: 'Total', tipo: 'dinero' },
      { key: 'estado', label: 'Estado' }, { key: 'sunat', label: 'SUNAT' }],
    async calcular(f) {
      // Las notas de crédito restan; las anuladas por nota de crédito se informan con su importe (la NC lo revierte);
      // las dadas de baja sin nota de crédito y las canjeadas por otro comprobante, en cero.
      const filas = await q<Record<string, string>>(`
        SELECT c.fecha_emision::text fecha, c.tipo, c.serie || '-' || c.numero comprobante, c.cliente_tipo_doc || ' ' || c.cliente_nro_doc documento, c.cliente_nombre cliente,
               c.op_gravada, c.op_exonerada, c.op_inafecta, c.igv, c.total, c.estado, c.estado_sunat
          FROM core.comprobante c WHERE c.codigo_sunat IS NOT NULL AND c.fecha_emision BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR c.agencia_id = $3)
         ORDER BY c.fecha_emision, c.serie, c.numero`, [f.desde, f.hasta, ag(f)]);
      const lista = filas.map((r) => { const s = r.estado !== 'EMITIDO' ? 0 : r.tipo.startsWith('NC_') ? -1 : 1; return { fecha: r.fecha, tipo: TIPO_COMP[r.tipo] ?? r.tipo, comprobante: r.comprobante,
        documento: r.documento.trim() === '-' ? '' : r.documento, cliente: r.cliente, gravada: s * num(r.op_gravada), exonerada: s * num(r.op_exonerada), inafecta: s * num(r.op_inafecta),
        igv: s * num(r.igv), total: s * num(r.total), estado: r.estado, sunat: r.estado_sunat }; });
      const suma = (k: 'gravada' | 'igv' | 'total') => Math.round(lista.reduce((t, x) => t + x[k], 0) * 100) / 100;
      return { filas: lista, resumen: { documentos: lista.length, gravada: suma('gravada'), igv: suma('igv'), total: suma('total') } };
    },
  },
  'F-16': {
    titulo: 'Comprobantes pendientes o rechazados por SUNAT', permiso: 'comprobantes.ver',
    columnas: [{ key: 'fecha', label: 'Fecha', tipo: 'fecha' }, { key: 'comprobante', label: 'Comprobante' }, { key: 'agencia', label: 'Agencia' }, { key: 'total', label: 'Total', tipo: 'dinero' },
      { key: 'sunat', label: 'Estado SUNAT' }, { key: 'intentos', label: 'Intentos', tipo: 'num' }, { key: 'mensaje', label: 'Causa' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        SELECT c.fecha_emision::text fecha, c.tipo, c.serie || '-' || c.numero comprobante, a.nombre agencia, c.total,
               CASE WHEN c.estado_sunat = 'ACEPTADO' THEN 'BAJA ' || c.baja_estado ELSE c.estado_sunat END sunat, c.intentos,
               CASE WHEN c.estado_sunat = 'ACEPTADO' THEN c.baja_mensaje ELSE c.sunat_mensaje END mensaje
          FROM core.comprobante c JOIN core.agencia a ON a.id = c.agencia_id
         WHERE (c.estado_sunat IN ('PENDIENTE','RECHAZADO','OBSERVADO') OR (c.estado_sunat = 'ACEPTADO' AND c.baja_estado IN ('PENDIENTE','RECHAZADO'))) AND ($1::uuid IS NULL OR c.agencia_id = $1) ORDER BY c.fecha_emision, c.serie, c.numero`, [ag(f)]);
      return { filas: filas.map((r) => ({ ...r, comprobante: `${TIPO_COMP[r.tipo] ?? r.tipo} ${r.comprobante}`, total: num(r.total), intentos: num(r.intentos) })) };
    },
  },
  'F-17': {
    titulo: 'Conciliación bancaria: pagos conciliados y pendientes', permiso: 'conciliacion.ver',
    columnas: [{ key: 'fecha', label: 'Fecha', tipo: 'fecha' }, { key: 'cuenta', label: 'Cuenta' }, { key: 'medio', label: 'Medio' }, { key: 'venta', label: 'Venta' },
      { key: 'referencia', label: 'Operación' }, { key: 'monto', label: 'Monto', tipo: 'dinero' }, { key: 'estado', label: 'Estado' }, { key: 'agencia', label: 'Agencia' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        SELECT (p.creado_en AT TIME ZONE 'America/Lima')::date::text fecha, cb.nombre cuenta, p.medio, v.codigo venta, p.referencia, p.monto, a.nombre agencia,
               CASE WHEN e.id IS NULL THEN 'Pendiente' WHEN e.automatico THEN 'Conciliado (automático)' ELSE 'Conciliado (manual)' END estado
          FROM core.venta_pago p JOIN core.venta v ON v.id = p.venta_id AND v.estado = 'CONFIRMADA' JOIN core.medio_pago mp ON mp.codigo = p.medio
          JOIN core.cuenta_bancaria cb ON cb.id = mp.cuenta_bancaria_id LEFT JOIN core.extracto_movimiento e ON e.venta_pago_id = p.id LEFT JOIN core.agencia a ON a.id = v.agencia_id
         WHERE p.creado_en >= $1::date AND p.creado_en < $2::date + 1 AND ($3::uuid IS NULL OR v.agencia_id = $3) ORDER BY e.id IS NOT NULL, p.creado_en DESC LIMIT 3000`, [f.desde, f.hasta, ag(f)]);
      const lista = filas.map((r) => ({ ...r, estado: r.estado, monto: num(r.monto) }));
      const pend = lista.filter((x) => x.estado === 'Pendiente');
      return { filas: lista, resumen: { pagos: lista.length, pendientes: pend.length, montoPendiente: pend.reduce((s, x) => s + x.monto, 0) } };
    },
  },
  'F-19': {
    titulo: 'Historial de recetas por paciente', permiso: 'recetas_medicas.ver',
    columnas: [{ key: 'fecha', label: 'Fecha', tipo: 'fecha' }, { key: 'receta', label: 'Receta' }, { key: 'paciente', label: 'Paciente' }, { key: 'medico', label: 'Médico' },
      { key: 'items', label: 'Ítems', tipo: 'num' }, { key: 'preparaciones', label: 'Preparaciones', tipo: 'num' }, { key: 'estado', label: 'Estado' }, { key: 'agencia', label: 'Agencia' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        SELECT r.fecha_receta::text fecha, r.codigo receta, trim(p.apellidos || ' ' || p.nombres) paciente, coalesce(trim(m.apellidos || ' ' || m.nombres), '—') medico,
               (SELECT count(*) FROM core.receta_medica_item i WHERE i.receta_id = r.id) items,
               (SELECT count(*) FROM core.orden_preparacion o JOIN core.receta_medica_item i ON i.id = o.receta_item_id WHERE i.receta_id = r.id AND o.estado <> 'ANULADA') preparaciones,
               r.estado, a.nombre agencia
          FROM core.receta_medica r JOIN core.paciente p ON p.id = r.paciente_id LEFT JOIN core.medico m ON m.id = r.medico_id JOIN core.agencia a ON a.id = r.agencia_id
         WHERE r.creado_en >= $1::date AND r.creado_en < $2::date + 1 AND ($3::uuid IS NULL OR r.agencia_id = $3) ORDER BY paciente, r.fecha_receta DESC LIMIT 3000`, [f.desde, f.hasta, ag(f)]);
      return { filas: filas.map((r) => ({ ...r, items: num(r.items), preparaciones: num(r.preparaciones) })) };
    },
  },
  'F-20': {
    titulo: 'Frecuencia de recompra de pacientes', permiso: 'pacientes.ver',
    columnas: [{ key: 'paciente', label: 'Paciente' }, { key: 'compras', label: 'Compras', tipo: 'num' }, { key: 'primera', label: 'Primera compra', tipo: 'fecha' },
      { key: 'ultima', label: 'Última compra', tipo: 'fecha' }, { key: 'diasSinComprar', label: 'Días sin comprar', tipo: 'num' }, { key: 'frecuencia', label: 'Cada (días)', tipo: 'num' },
      { key: 'estado', label: 'Situación' }],
    async calcular(f) {
      // Hasta la fecha final del filtro: quiénes repiten y quiénes no volvieron (más de 120 días sin comprar).
      const filas = await q<Record<string, string>>(`
        SELECT trim(p.apellidos || ' ' || p.nombres) paciente, count(*) compras, min(v.creado_en)::date::text primera, max(v.creado_en)::date::text ultima,
               $1::date - max(v.creado_en)::date dias
          FROM core.venta v JOIN core.paciente p ON p.id = v.paciente_id
         WHERE v.estado = 'CONFIRMADA' AND v.creado_en < $1::date + 1 AND ($2::uuid IS NULL OR v.agencia_id = $2) GROUP BY p.id ORDER BY dias, compras DESC LIMIT 3000`, [f.hasta, ag(f)]);
      return { filas: filas.map((r) => {
        const n = num(r.compras), d = num(r.dias), lapso = (Date.parse(r.ultima) - Date.parse(r.primera)) / 864e5;
        return { paciente: r.paciente, compras: n, primera: r.primera, ultima: r.ultima, diasSinComprar: d, frecuencia: n > 1 ? Math.round(lapso / (n - 1)) : null,
          estado: d > 120 ? 'No volvió' : d > 60 ? 'En riesgo' : n > 1 ? 'Recurrente' : 'Nuevo' };
      }) };
    },
  },
  'F-21': {
    titulo: 'Ranking e incentivos de médicos', permiso: 'incentivos.ver',
    columnas: [{ key: 'posicion', label: 'N.°', tipo: 'num' }, { key: 'medico', label: 'Médico' }, { key: 'cmp', label: 'CMP' }, { key: 'recetas', label: 'Recetas', tipo: 'num' },
      { key: 'ventas', label: 'Ventas', tipo: 'num' }, { key: 'vendido', label: 'Vendido', tipo: 'dinero' }, { key: 'ticket', label: 'Ticket promedio', tipo: 'dinero' },
      { key: 'incentivo', label: 'Incentivo', tipo: 'dinero' }, { key: 'estado', label: 'Estado del incentivo' }],
    async calcular(f) {
      // Mes de la fecha final del filtro: el ranking es mensual (RF-32).
      const periodo = f.hasta.slice(0, 7);
      const [ranking, inc] = await Promise.all([rankingMedicos(periodo, ag(f)),
        q<{ medico_id: string; monto: string; estados: string }>(`SELECT medico_id, sum(monto) monto, string_agg(DISTINCT estado, ', ') estados FROM core.incentivo
          WHERE periodo = $1 AND estado <> 'ANULADO' GROUP BY 1`, [periodo])]);
      const EST: Record<string, string> = { PROPUESTO: 'Propuesto', APROBADO: 'Aprobado', ENTREGADO: 'Entregado' };
      return { filas: ranking.map((m) => { const i = inc.find((x) => x.medico_id === m.id); return { ...m, incentivo: i ? num(i.monto) : 0,
        estado: i ? i.estados.split(', ').map((e) => EST[e] ?? e).join(', ') : '—' }; }), resumen: { periodo } };
    },
  },
  'F-22': {
    titulo: 'Cotizaciones y conversión', permiso: 'cotizaciones.ver',
    columnas: [{ key: 'estado', label: 'Estado' }, { key: 'cantidad', label: 'Cotizaciones', tipo: 'num' }, { key: 'monto', label: 'Monto', tipo: 'dinero' }, { key: 'participacion', label: 'Participación', tipo: 'pct' }],
    async calcular(f) {
      const filas = await q<Record<string, string>>(`
        SELECT CASE WHEN estado IN ('EMITIDA','ENVIADA','ACEPTADA') AND vence_en < core.hoy_lima() THEN 'VENCIDA' ELSE estado END e, count(*) cantidad, sum(total) monto
          FROM core.cotizacion WHERE creado_en >= $1::date AND creado_en < $2::date + 1 AND ($3::uuid IS NULL OR agencia_id = $3) GROUP BY 1`, [f.desde, f.hasta, ag(f)]);
      const TXT: Record<string, string> = { EMITIDA: 'Emitidas', ENVIADA: 'Enviadas', ACEPTADA: 'Aceptadas', CONVERTIDA: 'Vendidas', VENCIDA: 'Vencidas', ANULADA: 'Anuladas' };
      const total = filas.reduce((s, r) => s + num(r.cantidad), 0), vendidas = num(filas.find((r) => r.e === 'CONVERTIDA')?.cantidad);
      return { filas: filas.map((r) => ({ estado: TXT[r.e] ?? r.e, cantidad: num(r.cantidad), monto: num(r.monto), participacion: total ? num(r.cantidad) / total : 0 })),
        resumen: { cotizaciones: total, conversion: total ? vendidas / total : 0 } };
    },
  },
  'F-23': {
    titulo: 'Mensajes de WhatsApp enviados', permiso: 'auditoria.ver',
    columnas: [{ key: 'fecha', label: 'Fecha y hora', tipo: 'fecha' }, { key: 'tipo', label: 'Tipo' }, { key: 'referencia', label: 'Referencia' }, { key: 'telefono', label: 'Teléfono' },
      { key: 'enviadoPor', label: 'Enviado por' }, { key: 'agencia', label: 'Agencia' }, { key: 'canal', label: 'Canal' }],
    async calcular(f) {
      // Con wa.me solo se sabe que se abrió el chat; entregado, leído y respondido llegan con la Cloud API.
      const TIPO: Record<string, string> = { PREPARACION_LISTA: 'Preparación lista', COMPROBANTE: 'Comprobante', COTIZACION: 'Cotización', RECORDATORIO: 'Recordatorio', OTRO: 'Otro' };
      const filas = await q<Record<string, string>>(`
        SELECT m.creado_en::text fecha, m.tipo, m.referencia, '•••' || right(m.telefono, 4) telefono, u.nombre "enviadoPor", coalesce(a.nombre, '—') agencia, m.canal
          FROM core.mensaje_whatsapp m LEFT JOIN core.usuario u ON u.id = m.enviado_por LEFT JOIN core.agencia a ON a.id = m.agencia_id
         WHERE m.creado_en >= $1::date AND m.creado_en < $2::date + 1 AND ($3::uuid IS NULL OR m.agencia_id = $3) ORDER BY m.creado_en DESC LIMIT 3000`, [f.desde, f.hasta, ag(f)]);
      return { filas: filas.map((r) => ({ ...r, tipo: TIPO[r.tipo] ?? r.tipo, canal: r.canal === 'WA_ME' ? 'Enlace wa.me' : 'Cloud API' })) };
    },
  },
  'F-24': {
    titulo: 'Auditoría de operaciones críticas', permiso: 'auditoria.ver',
    columnas: [{ key: 'fecha', label: 'Fecha y hora', tipo: 'fecha' }, { key: 'accion', label: 'Operación' }, { key: 'actor', label: 'Usuario' }, { key: 'rol', label: 'Rol' },
      { key: 'entidad', label: 'Sobre' }, { key: 'detalle', label: 'Detalle' }],
    async calcular(f) {
      // Anulaciones, descuentos, cortesías, ajustes de stock y precio, reimpresiones y cambios de configuración.
      const filas = await q<Record<string, string>>(`
        SELECT ocurrido_en::text fecha, accion, actor, rol, entidad, left(detalle::text, 300) detalle FROM audit.evento
         WHERE ocurrido_en >= $1::date AND ocurrido_en < $2::date + 1
           AND accion ~ '(ANUL|DESCUENTO|CORTESIA|AJUST|REIMPRES|PRECIO_|CONFIG_|PARAMETRO_|FIRMA_QF_FALLIDA|COMPRA_CORREC)'
         ORDER BY ocurrido_en DESC LIMIT 3000`, [f.desde, f.hasta]);
      return { filas };
    },
  },
};
