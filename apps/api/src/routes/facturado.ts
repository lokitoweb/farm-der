import type { FastifyInstance } from 'fastify';
import { autenticar, exigir } from '../seguridad.js';
import { num, q, uno } from '../db.js';
import { esPrueba } from '../sunat.js';
import { leerConfig } from './sistema.js';
import { notificar } from './notificaciones.js';

/**
 * Lo facturado por mes: boletas y facturas de toda la empresa (el tope es del RUC, no de cada agencia), menos sus notas de crédito.
 * No cuentan las anuladas ni las rechazadas por SUNAT. En producción tampoco las emitidas en pruebas.
 */
async function porMes(meses: number) {
  const pruebas = esPrueba(await leerConfig('facturacion'));
  const filas = await q<Record<string, string>>(
    `SELECT to_char(fecha_emision, 'YYYY-MM') AS mes,
            sum(CASE tipo WHEN 'BOLETA' THEN total WHEN 'NC_BOLETA' THEN -total ELSE 0 END) AS boletas,
            sum(CASE tipo WHEN 'FACTURA' THEN total WHEN 'NC_FACTURA' THEN -total ELSE 0 END) AS facturas,
            sum(CASE WHEN tipo LIKE 'NC_%' THEN -igv ELSE igv END) AS igv,
            count(*) FILTER (WHERE tipo = 'BOLETA') AS n_boletas, count(*) FILTER (WHERE tipo = 'FACTURA') AS n_facturas, count(*) FILTER (WHERE tipo LIKE 'NC_%') AS n_notas
       FROM core.comprobante
      WHERE codigo_sunat IS NOT NULL AND estado = 'EMITIDO' AND estado_sunat <> 'RECHAZADO' AND ($2 OR NOT prueba)
        AND fecha_emision >= (date_trunc('month', core.hoy_lima()) - make_interval(months => $1))::date
      GROUP BY 1`, [meses - 1, pruebas]);
  const { hoy } = (await uno<{ hoy: string }>("SELECT to_char(core.hoy_lima(), 'YYYY-MM') AS hoy"))!;
  const [a, m] = hoy.split('-').map(Number);
  // Todos los meses, también los que no tuvieron ventas; el primero es el actual.
  const lista = Array.from({ length: meses }, (_, i) => {
    const mes = new Date(Date.UTC(a, m - 1 - i, 1)).toISOString().slice(0, 7), f = filas.find((x) => x.mes === mes);
    const boletas = num(f?.boletas), facturas = num(f?.facturas), total = +(boletas + facturas).toFixed(2);
    return { mes, boletas, facturas, total, sinIgv: +(total - num(f?.igv)).toFixed(2), nBoletas: num(f?.n_boletas), nFacturas: num(f?.n_facturas), nNotas: num(f?.n_notas) };
  });
  const p = Object.fromEntries((await q<{ clave: string; valor: string }>("SELECT clave, valor FROM core.parametro WHERE clave IN ('facturacion_tope_mensual','facturacion_alerta')")).map((x) => [x.clave, num(x.valor)]));
  const tope = p.facturacion_tope_mensual ?? 0, alerta = p.facturacion_alerta ?? 0.8;
  const nivel = !tope ? 'SIN_TOPE' : lista[0].total >= tope ? 'SUPERADO' : lista[0].total >= tope * alerta ? 'CERCA' : 'NORMAL';
  return { tope, alerta, nivel, pruebas, meses: lista };
}

const una = (clave: string) => uno('INSERT INTO core.aviso_facturacion (clave) VALUES ($1) ON CONFLICT DO NOTHING RETURNING clave', [clave]);
const soles = (n: number) => `S/ ${n.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Avisa una vez por mes al acercarse al tope y otra al pasarlo; si el tope cambia, vuelve a avisar. Y una vez al día, lo que SUNAT aún no acepta. */
export async function despacharAvisosFacturacion(): Promise<void> {
  const r = await porMes(1), m = r.meses[0];
  if ((r.nivel === 'CERCA' || r.nivel === 'SUPERADO') && await una(`facturado:${m.mes}:${r.nivel}:${r.tope}`)) {
    await notificar([{ permiso: 'facturado.ver' }], { tipo: 'facturacion', ruta: '/ventas/comprobantes',
      titulo: r.nivel === 'SUPERADO' ? 'Se pasó el tope de facturación del mes' : `Facturación al ${Math.floor((m.total / r.tope) * 100)} % del tope del mes`,
      cuerpo: `Van ${soles(m.total)} de ${soles(r.tope)} (boletas ${soles(m.boletas)}, facturas ${soles(m.facturas)}). Coordina con tu contador.` });
  }
  // Plazos de SUNAT: factura 3 días y boleta 7, desde el siguiente a la emisión.
  const s = (await uno<{ n: string; hoy: string }>(`SELECT count(*) AS n, core.hoy_lima()::text AS hoy FROM core.comprobante
      WHERE codigo_sunat IS NOT NULL AND NOT (retenido AND estado = 'EMITIDO') AND fecha_emision BETWEEN core.hoy_lima() - 10 AND core.hoy_lima() - 1
        AND ((estado = 'EMITIDO' AND estado_sunat IN ('PENDIENTE','RECHAZADO')) OR (estado = 'ANULADO' AND baja_estado IN ('PENDIENTE','RECHAZADO')))`))!;
  if (num(s.n) > 0 && await una(`sunat:${s.hoy}`)) {
    await notificar([{ permiso: 'comprobantes.reenviar' }], { tipo: 'facturacion', ruta: '/ventas/comprobantes', titulo: 'Comprobantes sin aceptar por SUNAT',
      cuerpo: `${s.n} de días anteriores siguen pendientes o rechazados. Plazo: facturas 3 días, boletas y bajas 7 días.` });
  }
}

export async function rutasFacturado(app: FastifyInstance) {
  app.get('/facturacion/acumulado', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'facturado.ver')) return;
    return porMes(12);
  });
}
