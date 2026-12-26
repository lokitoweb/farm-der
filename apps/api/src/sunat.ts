import { q, uno, num } from './db.js';
import { leerConfig } from './routes/sistema.js';
import { bajaEfactura, emitirEfactura, type CfgEfactura, type Doc, type Emisor, type Item } from './efactura.js';

/**
 * Facturación electrónica detrás de un adaptador (informe §7: cambiar de proveedor sin tocar el POS).
 *
 *   SIMULADO  acepta todo. Solo para pruebas: nunca envía nada a SUNAT.
 *   NUBEFACT  API JSON de Nubefact (OSE/PSE). Implementado según su documentación pública; se debe
 *             validar con la cuenta y el ambiente de pruebas del cliente antes de producción.
 *   EFACTURA  servicio SOAP EfacturaWs (efactura.ts), el proveedor contratado por el cliente.
 *
 * Las boletas esperan el cierre de la caja (Configuración → Envío de boletas; retenido = true): si el cliente desiste antes, se anulan
 * sin nota de crédito y a SUNAT solo se le informa su baja. Facturas y notas de crédito salen al momento.
 *
 * Un comprobante electrónico nace PENDIENTE; se envía al emitir (o al cerrar la caja) y, si falla la conexión, la tarea en
 * segundo plano lo reintenta con espera creciente (contingencia del informe). RECHAZADO muestra la causa.
 */

export interface Resultado { estado: 'ACEPTADO' | 'RECHAZADO' | 'PENDIENTE'; codigo: string; mensaje: string; hash?: string; pdf?: string }

interface Fila {
  id: string; tipo: string; codigo_sunat: string; serie: string; numero: number; fecha_emision: string;
  cliente_tipo_doc: string; cliente_nro_doc: string; cliente_nombre: string; cliente_direccion: string;
  op_gravada: string; op_exonerada: string; op_inafecta: string; op_gratuita: string; igv: string; igv_tasa: string; total: string;
  motivo: string; ref_tipo: string | null; ref_serie: string | null; ref_numero: number | null; venta_id: string;
}
interface Linea { producto: string; codigo: string | null; cantidad: string; precio_con_igv: string; descuento: string; afectacion_igv: string }

async function datos(id: string) {
  const c = await uno<Fila>(
    `SELECT c.id, c.tipo, c.codigo_sunat, c.serie, c.numero, c.fecha_emision::text, c.cliente_tipo_doc, c.cliente_nro_doc, c.cliente_nombre, c.cliente_direccion,
            c.op_gravada, c.op_exonerada, c.op_inafecta, c.op_gratuita, c.igv, c.igv_tasa, c.total, c.motivo, c.venta_id,
            r.codigo_sunat AS ref_tipo, r.serie AS ref_serie, r.numero AS ref_numero
       FROM core.comprobante c LEFT JOIN core.comprobante r ON r.id = c.referencia_id WHERE c.id = $1`, [id]);
  if (!c) throw new Error('Comprobante inexistente');
  const lineas = await q<Linea>(
    `SELECT d.producto, p.codigo, d.cantidad, d.precio_con_igv, d.descuento, d.afectacion_igv
       FROM core.venta_detalle d LEFT JOIN core.producto p ON p.id = d.producto_id WHERE d.venta_id = $1 ORDER BY d.id`, [c.venta_id]);
  return { c, lineas };
}

/** Los mismos datos, como los pide EFACTURA. */
async function paraEfactura(id: string): Promise<{ emisor: Emisor; doc: Doc; items: Item[] }> {
  const { c, lineas } = await datos(id);
  const emisor = await uno<Emisor>("SELECT coalesce(ruc, '') AS ruc, nombre FROM core.negocio LIMIT 1") ?? { ruc: '', nombre: '' };
  return {
    emisor, items: lineas.map((l) => ({ producto: l.producto, codigo: l.codigo ?? 'FM001', cantidad: num(l.cantidad), precioConIgv: num(l.precio_con_igv), descuento: num(l.descuento), afectacion: l.afectacion_igv })),
    doc: { tipo: c.tipo, serie: c.serie, numero: Number(c.numero), fecha: c.fecha_emision, clienteTipoDoc: c.cliente_tipo_doc, clienteNroDoc: c.cliente_nro_doc, clienteNombre: c.cliente_nombre, clienteDireccion: c.cliente_direccion,
      gravada: num(c.op_gravada), exonerada: num(c.op_exonerada), inafecta: num(c.op_inafecta), igv: num(c.igv), igvTasa: num(c.igv_tasa), total: num(c.total), motivo: c.motivo, refTipo: c.ref_tipo, refSerie: c.ref_serie, refNumero: c.ref_numero },
  };
}
const cfgEfactura = (cfg: Record<string, unknown>) => Object.fromEntries(['url', 'ambiente', 'rucPruebas', 'razonSocial', 'nombreComercial', 'direccion', 'ubigeo', 'departamento', 'provincia', 'distrito', 'usuarioSol', 'claveSol']
  .map((k) => [k, String(cfg[k] ?? '')])) as unknown as CfgEfactura;

/** Baja (anulación sin nota de crédito). Nubefact: generar_anulacion y luego consultar_anulacion hasta que SUNAT responda. */
async function bajaNubefact(c: Fila, ticket: string, url: string, token: string): Promise<Resultado & { ticket?: string }> {
  if (!url || !token) return { estado: 'PENDIENTE', codigo: 'CONFIG', mensaje: 'Falta la URL o el token de Nubefact (Configuración → Facturación electrónica).' };
  const cuerpo = { operacion: ticket ? 'consultar_anulacion' : 'generar_anulacion', tipo_de_comprobante: c.tipo === 'FACTURA' ? 1 : 2, serie: c.serie, numero: c.numero,
    ...(ticket ? {} : { motivo: c.motivo.slice(0, 100) }) };
  let r: Response;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token }, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    return { estado: 'PENDIENTE', codigo: 'RED', mensaje: `Sin conexión con el proveedor: ${(e as Error).message}` };
  }
  const j = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (r.status >= 500) return { estado: 'PENDIENTE', codigo: String(r.status), mensaje: 'El proveedor no respondió correctamente; se reintentará.' };
  if (!r.ok || j.errors) return { estado: 'RECHAZADO', codigo: String(j.codigo ?? r.status), mensaje: String(j.errors ?? 'Baja rechazada por el proveedor') };
  return {
    estado: j.aceptada_por_sunat ? 'ACEPTADO' : j.sunat_responsecode && String(j.sunat_responsecode) !== '0' ? 'RECHAZADO' : 'PENDIENTE',
    codigo: String(j.sunat_responsecode ?? ''), mensaje: String(j.sunat_description ?? j.sunat_note ?? ''), ticket: String(j.sunat_ticket_numero ?? '') || ticket || 'ENVIADA',
  };
}

/** Comunica a SUNAT la baja de un comprobante anulado: el que ya fue aceptado o la boleta anulada antes de enviarse. Nunca lanza: si falla, queda PENDIENTE y se reintenta. */
export async function comunicarBaja(id: string): Promise<Resultado> {
  const tomado = (await q<{ baja_ticket: string; retenido: boolean; vencida: boolean }>(`UPDATE core.comprobante SET enviando_hasta = now() + interval '2 minutes'
      WHERE id = $1 AND estado = 'ANULADO' AND (estado_sunat = 'ACEPTADO' OR retenido) AND baja_estado IN ('PENDIENTE','RECHAZADO') AND (enviando_hasta IS NULL OR enviando_hasta < now())
      RETURNING CASE WHEN baja_estado = 'RECHAZADO' THEN '' ELSE baja_ticket END AS baja_ticket, retenido, core.hoy_lima() - fecha_emision > 7 AS vencida`, [id]))[0];
  if (!tomado) return { estado: 'PENDIENTE', codigo: 'EN_CURSO', mensaje: 'La baja se comunica cuando SUNAT acepte el comprobante.' };
  let res: Resultado & { ticket?: string | null };
  if (tomado.vencida && !tomado.baja_ticket) res = { estado: 'RECHAZADO', codigo: 'PLAZO', mensaje: 'Pasaron los 7 días que da SUNAT para comunicar la baja: consulta con tu contador.' };
  else try {
    const cfg = await leerConfig('facturacion') as { proveedor?: string; url?: string; token?: string };
    const { c } = await datos(id);
    const ef = cfg.proveedor === 'EFACTURA' ? await paraEfactura(id) : null;
    res = ef ? await bajaEfactura(cfgEfactura(cfg), ef.emisor, ef.doc, tomado.baja_ticket)
      : cfg.proveedor === 'NUBEFACT' ? await bajaNubefact(c, tomado.baja_ticket, String(cfg.url ?? ''), String(cfg.token ?? ''))
      : { estado: 'ACEPTADO', codigo: '0', mensaje: `Baja de ${c.serie}-${c.numero} aceptada (SIMULADO: no se envió a SUNAT)` };
  } catch (e) {
    res = { estado: 'PENDIENTE', codigo: 'ERROR', mensaje: (e as Error).message.slice(0, 300) };
  }
  // 2105: SUNAT exige que la boleta esté registrada antes de su baja. Se libera: se envía y enseguida se da de baja.
  const primeroEnviar = tomado.retenido && res.estado === 'RECHAZADO' && /\b2105\b/.test(`${res.codigo} ${res.mensaje}`);
  if (primeroEnviar) res = { estado: 'PENDIENTE', codigo: '2105', mensaje: 'SUNAT pide registrar la boleta antes de su baja: se envía y luego se da de baja.', ticket: null };
  await q(`UPDATE core.comprobante SET baja_estado = $2, baja_mensaje = $3, baja_ticket = CASE WHEN $5 THEN '' ELSE coalesce(nullif($4, ''), baja_ticket) END, retenido = retenido AND NOT $6, intentos = intentos + 1,
             proximo_intento = CASE WHEN $2 = 'PENDIENTE' THEN now() + least(interval '1 hour', interval '1 minute' * power(2, least(intentos, 10))) END,
             actualizado_en = now(), enviando_hasta = NULL WHERE id = $1`, [id, res.estado, res.mensaje.slice(0, 500), res.ticket ?? '', res.ticket === null, primeroEnviar]);
  return { ...res, ticket: undefined } as Resultado;
}

/** Lo emitido así no tiene validez tributaria. */
export const esPrueba = (cfg: Record<string, unknown>) => !['EFACTURA', 'NUBEFACT'].includes(String(cfg.proveedor)) || cfg.ambiente !== 'PRODUCCION';

async function simulado(id: string): Promise<Resultado> {
  const { c } = await datos(id);
  const doc = c.tipo === 'FACTURA' ? 'Factura' : c.tipo === 'BOLETA' ? 'Boleta' : 'Nota de crédito';
  return { estado: 'ACEPTADO', codigo: '0', mensaje: `${doc} ${c.serie}-${c.numero} aceptada (SIMULADO: no se envió a SUNAT)` };
}

/** Nubefact: tipo_de_comprobante 1 factura, 2 boleta, 3 nota de crédito; tipo_de_igv 1 gravado, 8 exonerado, 9 inafecto. */
async function nubefact(id: string, url: string, token: string): Promise<Resultado> {
  if (!url || !token) return { estado: 'PENDIENTE', codigo: 'CONFIG', mensaje: 'Falta la URL o el token de Nubefact (Configuración → Facturación electrónica).' };
  const { c, lineas } = await datos(id);
  const tipo = c.tipo === 'FACTURA' ? 1 : c.tipo === 'BOLETA' ? 2 : 3;
  const tipoIgv: Record<string, number> = { '10': 1, '20': 8, '30': 9 };
  const items = lineas.map((l) => {
    const cant = num(l.cantidad), bruto = num(l.precio_con_igv) * cant - num(l.descuento);
    const grav = l.afectacion_igv === '10';
    const sub = grav ? bruto / (1 + num(c.igv_tasa)) : bruto;
    return {
      unidad_de_medida: 'NIU', codigo: l.codigo ?? '', descripcion: l.producto, cantidad: cant,
      valor_unitario: +(sub / cant).toFixed(10), precio_unitario: +(bruto / cant).toFixed(10), descuento: '',
      subtotal: +sub.toFixed(2), tipo_de_igv: tipoIgv[l.afectacion_igv] ?? 1, igv: +(bruto - sub).toFixed(2), total: +bruto.toFixed(2), anticipo_regularizacion: false,
    };
  });
  const docCliente: Record<string, string> = { '1': '1', '6': '6', '4': '4', '-': '-' };
  const cuerpo = {
    operacion: 'generar_comprobante', tipo_de_comprobante: tipo, serie: c.serie, numero: c.numero, sunat_transaction: 1,
    cliente_tipo_de_documento: docCliente[c.cliente_tipo_doc] ?? '-', cliente_numero_de_documento: c.cliente_nro_doc || '00000000',
    cliente_denominacion: c.cliente_nombre, cliente_direccion: c.cliente_direccion, fecha_de_emision: c.fecha_emision.split('-').reverse().join('-'),
    moneda: 1, porcentaje_de_igv: +(num(c.igv_tasa) * 100).toFixed(2) || 18, total_gravada: num(c.op_gravada) || '', total_exonerada: num(c.op_exonerada) || '', total_inafecta: num(c.op_inafecta) || '',
    total_igv: num(c.igv), total: num(c.total), enviar_automaticamente_a_la_sunat: true, enviar_automaticamente_al_cliente: false, items,
    ...(tipo === 3 ? { documento_que_se_modifica_tipo: c.ref_tipo === '01' ? 1 : 2, documento_que_se_modifica_serie: c.ref_serie,
      documento_que_se_modifica_numero: c.ref_numero, tipo_de_nota_de_credito: 1, observaciones: c.motivo } : {}),
  };
  let r: Response;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token }, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    return { estado: 'PENDIENTE', codigo: 'RED', mensaje: `Sin conexión con el proveedor: ${(e as Error).message}` };
  }
  const j = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok || j.errors) {
    // 5xx o caída: se reintenta. 4xx con errores de validación: rechazado (hay que corregir y reenviar).
    if (r.status >= 500) return { estado: 'PENDIENTE', codigo: String(r.status), mensaje: 'El proveedor no respondió correctamente; se reintentará.' };
    return { estado: 'RECHAZADO', codigo: String(j.codigo ?? r.status), mensaje: String(j.errors ?? 'Rechazado por el proveedor') };
  }
  return {
    estado: j.aceptada_por_sunat ? 'ACEPTADO' : j.sunat_responsecode && String(j.sunat_responsecode) !== '0' ? 'RECHAZADO' : 'PENDIENTE',
    codigo: String(j.sunat_responsecode ?? ''), mensaje: String(j.sunat_description ?? j.sunat_note ?? ''),
    hash: String(j.codigo_hash ?? ''), pdf: String(j.enlace_del_pdf ?? ''),
  };
}

/** Envía un comprobante electrónico y guarda el resultado. Nunca lanza: un fallo deja el comprobante PENDIENTE. */
export async function enviarComprobante(id: string): Promise<Resultado> {
  // Candado de envío: si otro proceso (POS, reenvío o reintentos) lo está enviando, no se manda dos veces
  // el mismo serie-número al proveedor (el duplicado volvería como rechazo y taparía el aceptado).
  const tomado = await q<{ id: string; sin_respuesta: boolean }>(`UPDATE core.comprobante SET enviando_hasta = now() + interval '2 minutes'
      WHERE id = $1 AND estado_sunat <> 'ACEPTADO' AND estado <> 'CONVERTIDO' AND NOT retenido AND (enviando_hasta IS NULL OR enviando_hasta < now())
        -- SUNAT rechaza la nota de crédito (2989) si aún no conoce el comprobante que modifica: espera su turno.
        AND NOT (tipo LIKE 'NC_%' AND EXISTS (SELECT 1 FROM core.comprobante r WHERE r.id = comprobante.referencia_id AND r.estado_sunat = 'PENDIENTE'))
      RETURNING id, estado_sunat = 'PENDIENTE' AND intentos > 0 AND sunat_codigo ~ '^(RED|VACIO|5\\d\\d)$' AS sin_respuesta`, [id]);
  if (!tomado.length) return { estado: 'PENDIENTE', codigo: 'EN_CURSO', mensaje: 'Ya se está enviando, fue aceptado o espera el cierre de caja o a su comprobante.' };
  let res: Resultado, prueba = false;
  try {
    const cfg = await leerConfig('facturacion') as { proveedor?: string; url?: string; token?: string };
    prueba = esPrueba(cfg);
    const ef = cfg.proveedor === 'EFACTURA' ? await paraEfactura(id) : null;
    res = ef ? await emitirEfactura(cfgEfactura(cfg), ef.emisor, ef.doc, ef.items)
      : cfg.proveedor === 'NUBEFACT' ? await nubefact(id, String(cfg.url ?? ''), String(cfg.token ?? '')) : await simulado(id);
  } catch (e) {
    res = { estado: 'PENDIENTE', codigo: 'ERROR', mensaje: (e as Error).message.slice(0, 300) };
  }
  // El envío anterior se quedó sin respuesta y ahora SUNAT dice que ya lo tiene (1033, 4000 o 2282): sí había llegado. Solo se actualiza.
  // Si no hubo un envío nuestro antes, ese número lo usó otro sistema: queda rechazado para revisarlo.
  const ya = tomado[0].sin_respuesta && res.estado === 'RECHAZADO' && /\b(1033|4000|2282)\b/.exec(`${res.codigo} ${res.mensaje}`);
  if (ya) res = { ...res, estado: 'ACEPTADO', codigo: ya[1], mensaje: 'SUNAT ya lo tenía: llegó en un envío anterior que se quedó sin respuesta.' };
  // Espera creciente entre reintentos: 1, 2, 4… minutos (tope 1 hora).
  await q(`UPDATE core.comprobante SET estado_sunat = $2, sunat_codigo = $3, sunat_mensaje = $4, hash = coalesce(nullif($5, ''), hash),
             enlace_pdf = coalesce(nullif($6, ''), enlace_pdf), intentos = intentos + 1,
             proximo_intento = CASE WHEN $2 = 'PENDIENTE' THEN now() + least(interval '1 hour', interval '1 minute' * power(2, intentos)) END,
             actualizado_en = now(), enviando_hasta = NULL, prueba = $7
           WHERE id = $1 AND estado_sunat <> 'ACEPTADO'`, [id, res.estado, res.codigo, res.mensaje.slice(0, 500), res.hash ?? '', res.pdf ?? '', prueba]);
  return res;
}

/** Para la caja: espera la respuesta un momento; si el proveedor demora, la venta se cierra y el envío termina por detrás. */
export async function enviarSinEsperar(id: string): Promise<Resultado> {
  const envio = enviarComprobante(id).catch((e): Resultado => ({ estado: 'PENDIENTE', codigo: 'ERROR', mensaje: (e as Error).message.slice(0, 300) }));
  let t: NodeJS.Timeout | undefined;
  const demora = new Promise<Resultado>((ok) => { t = setTimeout(() => ok({ estado: 'PENDIENTE', codigo: 'ENVIANDO', mensaje: 'Enviando a SUNAT: el resultado aparecerá en Comprobantes.' }), 1500); });
  return Promise.race([envio, demora]).finally(() => clearTimeout(t));
}

/** Las boletas esperan el cierre de caja salvo que la empresa elija enviarlas al cobrar. */
export const boletasAlCierre = async () => (await leerConfig('facturacion')).envioBoletas !== 'INMEDIATO';

/** Tarea en segundo plano: suelta las boletas de las cajas ya cerradas y reintenta los comprobantes pendientes cuyo turno llegó. */
export async function reintentarPendientes(): Promise<number> {
  // Una caja olvidada abierta no se come el plazo de SUNAT: a las 24 horas la boleta sale igual.
  await q(`UPDATE core.comprobante c SET retenido = false, actualizado_en = now() WHERE c.retenido AND c.estado = 'EMITIDO'
      AND (c.creado_en < now() - interval '24 hours' OR NOT EXISTS (SELECT 1 FROM core.venta v JOIN core.turno_caja t ON t.id = v.turno_id WHERE v.id = c.venta_id AND t.estado = 'ABIERTO'))`);
  const filas = await q<{ id: string }>(
    "SELECT id FROM core.comprobante WHERE estado_sunat = 'PENDIENTE' AND NOT retenido AND (proximo_intento IS NULL OR proximo_intento <= now()) ORDER BY creado_en LIMIT 20");
  for (const f of filas) await enviarComprobante(f.id);
  // Las bajas van después: lo aceptado y las boletas anuladas antes de enviarse.
  const bajas = await q<{ id: string }>(
    "SELECT id FROM core.comprobante WHERE baja_estado = 'PENDIENTE' AND (estado_sunat = 'ACEPTADO' OR retenido) AND (proximo_intento IS NULL OR proximo_intento <= now()) ORDER BY creado_en LIMIT 20");
  for (const f of bajas) await comunicarBaja(f.id);
  return filas.length + bajas.length;
}
