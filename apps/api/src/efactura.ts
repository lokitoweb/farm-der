/**
 * Proveedor EFACTURA (servicio SOAP «EfacturaWs», Imagina). Construido desde su ejemplo PHP y su WSDL.
 * Aquí no hay base de datos: arma los mensajes y lee las respuestas. El estado lo lleva sunat.ts.
 *
 * La empresa se identifica por su RUC, que el proveedor habilita antes. Respuestas conocidas:
 *   [Cod: IMA01] aceptado (o ticket) · [Cod: IMA02] error de SUNAT · [Cod: IMAEX…] el servicio no lo procesó.
 */
import type { Resultado } from './sunat.js';

const NS = 'http://www.imagina.facturasunat.com/';
type Valor = string | number | Array<Array<string | number>>;

export interface CfgEfactura {
  url: string; ambiente: string; rucPruebas: string; razonSocial: string; nombreComercial: string; direccion: string; ubigeo: string;
  departamento: string; provincia: string; distrito: string; usuarioSol: string; claveSol: string;
}
export interface Emisor { ruc: string; nombre: string }
export interface Doc {
  tipo: string; serie: string; numero: number; fecha: string; clienteTipoDoc: string; clienteNroDoc: string; clienteNombre: string; clienteDireccion: string;
  gravada: number; exonerada: number; inafecta: number; igv: number; igvTasa: number; total: number; motivo: string; refTipo: string | null; refSerie: string | null; refNumero: number | null;
}
export interface Item { producto: string; codigo: string; cantidad: number; precioConIgv: number; descuento: number; afectacion: string }

/* ---------------------------------------------------------------- importe en letras */
const UNI = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE',
  'VEINTIUN', 'VEINTIDOS', 'VEINTITRES', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISEIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
const DEC = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
const CEN = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];
function letras(n: number): string {
  if (n >= 1e6) { const m = Math.floor(n / 1e6); return `${m === 1 ? 'UN MILLON' : `${letras(m)} MILLONES`} ${letras(n % 1e6)}`.trim(); }
  if (n >= 1000) { const m = Math.floor(n / 1000); return `${m === 1 ? 'MIL' : `${letras(m)} MIL`} ${letras(n % 1000)}`.trim(); }
  if (n === 100) return 'CIEN';
  if (n > 100) return `${CEN[Math.floor(n / 100)]} ${letras(n % 100)}`.trim();
  if (n < 30) return UNI[n];
  return DEC[Math.floor(n / 10)] + (n % 10 ? ` Y ${UNI[n % 10]}` : '');
}
export function montoEnLetras(total: number): string {
  const cent = Math.round(total * 100), soles = Math.floor(cent / 100);
  return `${soles === 0 ? 'CERO' : letras(soles).replace(/UN$/, 'UNO')} CON ${String(cent % 100).padStart(2, '0')}/100 SOLES`;
}

/* ---------------------------------------------------------------- mensajes */
// El servicio lee los campos en el orden de su WSDL: no reordenar.
const EMISOR = ['emisorNroDocumento', 'emisorTipoDocumento', 'emisorUbigeo', 'emisorDireccion', 'emisorUrbanizacion', 'emisorDepartamento', 'emisorProvincia', 'emisorDistrito', 'emisorNombreLegal', 'emisorNombreComercial'];
const COMPROBANTE = [...EMISOR, 'emisorNroTelefono', 'receptorNroDocumento', 'receptorTipoDocumento', 'receptorNombreLegal', 'receptorUbigeo', 'receptorDireccion', 'receptorUrbanizacion', 'receptorDepartamento', 'receptorProvincia',
  'receptorDistrito', 'receptorEmail', 'docSerie', 'docNumero', 'docFechaEmision', 'docMoneda', 'docMontoEnLetras', 'docTotalIgv', 'docTotalVenta', 'docGravadas', 'docExoneradas', 'docInafectas', 'docGratuitas', 'docDescuentoGlobal', 'items'];
const CAMPOS: Record<string, string[]> = {
  procesarBoleta: [...COMPROBANTE, 'extras', 'icbper'],
  procesarFactura: [...COMPROBANTE, 'extras', 'formaPago', 'icbper'],
  procesarNotaCredito: [...COMPROBANTE, 'discrepancias', 'docRelacionados'],
  procesarResumenDiarioNuevo: [...EMISOR, 'docFechaEmision', 'docFechaReferencia', 'docSecuencial', 'resumenes', 'usuarioSunatSOL', 'claveSunatSOL'],
  procesarComunicacionBaja: [...EMISOR, 'docFechaEmision', 'docFechaReferencia', 'docSecuencial', 'bajas', 'usuarioSunatSOL', 'claveSunatSOL'],
  probarConexion: [],
  procesarConsultaTicket: ['emisorNroDocumento', 'docNroTicket', 'usuarioSunatSOL', 'claveSunatSOL'],
};
const esc = (v: unknown) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const desesc = (t: string) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export function sobre(op: string, datos: Record<string, Valor>): string {
  const cuerpo = CAMPOS[op].filter((k) => datos[k] !== undefined).map((k) => {
    const v = datos[k];
    return `<${k}>${Array.isArray(v) ? v.map((f) => `<ArrayOfString>${f.map((x) => `<string>${esc(x)}</string>`).join('')}</ArrayOfString>`).join('') : esc(v)}</${k}>`;
  }).join('');
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${op} xmlns="${NS}">${cuerpo}</${op}></soap:Body></soap:Envelope>`;
}

/** Lo que falta en la configuración para poder emitir; vacío si está completa. */
export function faltaConfig(cfg: CfgEfactura, e: Emisor): string {
  const falta = ([['url', 'URL del servicio'], ['direccion', 'dirección fiscal'], ['ubigeo', 'ubigeo'], ['departamento', 'departamento'], ['provincia', 'provincia'], ['distrito', 'distrito']] as const)
    .filter(([k]) => !cfg[k]).map(([, n]) => n as string);
  if (!rucDe(cfg, e)) falta.push('RUC');
  return falta.length ? `Falta completar en Configuración → Facturación electrónica: ${falta.join(', ')}.` : '';
}
const rucDe = (cfg: CfgEfactura, e: Emisor) => (cfg.ambiente === 'PRUEBAS' && cfg.rucPruebas) || e.ruc;
const datosEmisor = (cfg: CfgEfactura, e: Emisor): Record<string, Valor> => ({
  emisorNroDocumento: rucDe(cfg, e), emisorTipoDocumento: '6', emisorUbigeo: cfg.ubigeo, emisorDireccion: cfg.direccion, emisorUrbanizacion: '', emisorDepartamento: cfg.departamento, emisorProvincia: cfg.provincia,
  emisorDistrito: cfg.distrito, emisorNombreLegal: cfg.razonSocial || e.nombre, emisorNombreComercial: cfg.nombreComercial || e.nombre,
});
// La clave SOL nunca viaja sin cifrar: por http (ambiente de pruebas) no se manda.
const sol = (cfg: CfgEfactura): Record<string, Valor> => (cfg.url.startsWith('https://') ? { usuarioSunatSOL: cfg.usuarioSol, claveSunatSOL: cfg.claveSol } : {});
const cliente = (d: Doc) => (d.clienteNroDoc ? [d.clienteNroDoc, d.clienteTipoDoc] : ['00000000', '1']); // boleta sin identificar: «clientes varios»

export function armarComprobante(cfg: CfgEfactura, e: Emisor, d: Doc, lineas: Item[]): { op: string; datos: Record<string, Valor> } {
  const nota = d.tipo.startsWith('NC_');
  const items = lineas.map((l, i) => {
    const bruto = l.precioConIgv * l.cantidad - l.descuento, grav = l.afectacion === '10';
    const valor = grav ? bruto / (1 + d.igvTasa) : bruto;
    return [i + 1, l.cantidad, +(valor / l.cantidad).toFixed(6), nota ? 0 : +(bruto / l.cantidad).toFixed(6), '01', l.codigo, l.producto, 'NIU', +(bruto - valor).toFixed(2), l.afectacion, +valor.toFixed(2), 0,
      +((grav ? d.igvTasa : 0) * 100).toFixed(2), ...(nota ? [] : ['', 0])];
  });
  const [nro, tipoDoc] = cliente(d), ref = `${d.refSerie}-${d.refNumero}`;
  return {
    op: nota ? 'procesarNotaCredito' : d.tipo === 'FACTURA' ? 'procesarFactura' : 'procesarBoleta',
    datos: {
      ...datosEmisor(cfg, e), emisorNroTelefono: '', receptorNroDocumento: nro, receptorTipoDocumento: tipoDoc, receptorNombreLegal: d.clienteNombre, receptorUbigeo: '', receptorDireccion: d.clienteDireccion, receptorUrbanizacion: '',
      receptorDepartamento: '', receptorProvincia: '', receptorDistrito: '', receptorEmail: '', docSerie: d.serie, docNumero: d.numero, docFechaEmision: d.fecha, docMoneda: 'PEN', docMontoEnLetras: montoEnLetras(d.total),
      docTotalIgv: d.igv, docTotalVenta: d.total, docGravadas: d.gravada, docExoneradas: d.exonerada, docInafectas: d.inafecta, docGratuitas: 0, docDescuentoGlobal: 0, items, icbper: 0,
      ...(nota ? { discrepancias: [[d.motivo.replace(/^01 · /, ''), ref, '01']], docRelacionados: [[ref, d.refTipo ?? '']] } : { extras: [['Forma pago', 'Contado']] }),
      ...(d.tipo === 'FACTURA' ? { formaPago: [['Contado', 0]] } : {}),
    },
  };
}

/** Secuencial del resumen: el segundo del día en Lima (cabe en 5 dígitos), sin repetirse aunque salgan varias bajas juntas. */
let ultimo = { dia: '', n: 0 };
function secuencial(ahora: Date) {
  const dia = ahora.toISOString().slice(0, 10), s = ahora.getUTCHours() * 3600 + ahora.getUTCMinutes() * 60 + ahora.getUTCSeconds() + 1;
  ultimo = { dia, n: ultimo.dia === dia ? Math.max(ultimo.n + 1, s) : s };
  return ultimo.n;
}

/** Baja: la factura por comunicación de baja; la boleta, por resumen diario con el ítem en estado 3 (anulado). `ahora` en hora de Lima. */
export function armarBaja(cfg: CfgEfactura, e: Emisor, d: Doc, ahora: Date): { op: string; datos: Record<string, Valor> } {
  const [nro, tipoDoc] = cliente(d), factura = d.tipo === 'FACTURA';
  return {
    op: factura ? 'procesarComunicacionBaja' : 'procesarResumenDiarioNuevo',
    datos: {
      ...datosEmisor(cfg, e), docFechaEmision: ahora.toISOString().slice(0, 10), docFechaReferencia: d.fecha,
      docSecuencial: secuencial(ahora),
      ...(factura ? { bajas: [[1, '01', d.serie, d.numero, d.motivo.slice(0, 100)]] } : { resumenes: [[1, `${d.serie}-${d.numero}`, '03', 'PEN', nro, tipoDoc, 3, d.total, d.gravada, d.exonerada, d.inafecta, 0, d.igv, '', '']] }), ...sol(cfg),
    },
  };
}

/* ---------------------------------------------------------------- envío y respuesta */
export function leerRespuesta(texto: string): Resultado & { ticket?: string } {
  const codigo = /\[Cod:\s*(\w+)\]/i.exec(texto)?.[1]?.toUpperCase() ?? '';
  const mensaje = texto.replace(/^Resultado EFACT:\s*/i, '').replace(/\[Cod:[^\]]*\]\s*\|?\s*/i, '').replace(/\|?\s*\[(FN|IDComunicacion):[^\]]*\]/gi, '').trim();
  if (!texto.trim()) return { estado: 'PENDIENTE', codigo: 'VACIO', mensaje: 'El proveedor no devolvió respuesta; se reintentará.' };
  if (codigo === 'IMA01') return { estado: 'ACEPTADO', codigo, mensaje, ticket: /ticket\D*(\d{6,})/i.exec(texto)?.[1] };
  // IMAEX: el servicio no llegó a procesarlo (p. ej. RUC sin habilitar): queda pendiente y se reintenta solo.
  if (codigo.startsWith('IMAEX')) return { estado: 'PENDIENTE', codigo, mensaje };
  return { estado: 'RECHAZADO', codigo: codigo || 'SIN_CODIGO', mensaje };
}

async function llamar(url: string, op: string, datos: Record<string, Valor>): Promise<Resultado & { ticket?: string }> {
  let r: Response, t: string;
  try {
    r = await fetch(url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${NS}${op}"` }, body: sobre(op, datos), signal: AbortSignal.timeout(30_000) });
    t = await r.text();
  } catch (e) {
    return { estado: 'PENDIENTE', codigo: 'RED', mensaje: `Sin conexión con el proveedor: ${(e as Error).message}` };
  }
  const res = new RegExp(`<${op}Result>([\\s\\S]*?)</${op}Result>`).exec(t)?.[1];
  if (!r.ok || res === undefined) {
    const f = /<faultstring[^>]*>([\s\S]*?)<\/faultstring>/.exec(t)?.[1];
    return { estado: 'PENDIENTE', codigo: String(r.status), mensaje: f ? `Error del servicio: ${desesc(f).split('\n')[0].slice(0, 250)}` : 'El proveedor no respondió correctamente; se reintentará.' };
  }
  return leerRespuesta(desesc(res));
}

/** Pregunta al servicio si está en pie. No envía datos de la empresa ni emite nada. */
export async function probarEfactura(url: string): Promise<{ ok: boolean; mensaje: string }> {
  const r = await llamar(url, 'probarConexion', {});
  return r.codigo === 'SIN_CODIGO' ? { ok: /conectado/i.test(r.mensaje), mensaje: `El servicio respondió: «${r.mensaje}»` } : { ok: false, mensaje: r.mensaje };
}

export async function emitirEfactura(cfg: CfgEfactura, e: Emisor, d: Doc, lineas: Item[]): Promise<Resultado> {
  const falta = faltaConfig(cfg, e);
  if (falta) return { estado: 'PENDIENTE', codigo: 'CONFIG', mensaje: falta };
  const { op, datos } = armarComprobante(cfg, e, d, lineas);
  return llamar(cfg.url, op, datos);
}

export async function bajaEfactura(cfg: CfgEfactura, e: Emisor, d: Doc, ticket: string): Promise<Resultado & { ticket?: string | null }> {
  const r = await pedirBaja(cfg, e, d, ticket);
  // 2992: al XML que arma el proveedor le falta la tasa del impuesto. No depende de la boleta: se vuelve a pedir hasta que lo corrijan.
  return r.estado === 'RECHAZADO' && /\b2992\b/.test(`${r.codigo} ${r.mensaje}`)
    ? { estado: 'PENDIENTE', codigo: '2992', mensaje: 'El proveedor debe corregir su resumen de bajas (error 2992: falta la tasa del impuesto). Se reintenta solo.', ticket: null } : r;
}

async function pedirBaja(cfg: CfgEfactura, e: Emisor, d: Doc, ticket: string): Promise<Resultado & { ticket?: string }> {
  const falta = faltaConfig(cfg, e);
  if (falta) return { estado: 'PENDIENTE', codigo: 'CONFIG', mensaje: falta };
  if (ticket) return llamar(cfg.url, 'procesarConsultaTicket', { emisorNroDocumento: rucDe(cfg, e), docNroTicket: ticket, ...sol(cfg) });
  const { op, datos } = armarBaja(cfg, e, d, new Date(Date.now() - 5 * 3_600_000));
  const r = await llamar(cfg.url, op, datos);
  // Aceptar el resumen solo da un ticket: la baja se confirma al consultarlo.
  return r.estado === 'ACEPTADO' && r.ticket ? { ...r, estado: 'PENDIENTE' } : r;
}
