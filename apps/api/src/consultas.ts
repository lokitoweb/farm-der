import { q, uno } from './db.js';
import { leerConfig } from './routes/sistema.js';
import { buscarRuc, rucDeDni } from './padron.js';

/**
 * Consulta de DNI (RENIEC) y RUC (SUNAT) para autocompletar (RF-31). Busca de lo propio y gratis a lo externo,
 * y todo lo que encuentra queda guardado (core.consulta_documento) para no volver a buscarlo:
 *
 *   RUC  padrón SUNAT local (oficial, al día) → caché → proveedores externos.
 *   DNI  caché (para siempre: el nombre de una persona no cambia) → clientes y pacientes propios
 *        → padrón SUNAT (personas con RUC 10, que lleva el DNI adentro) → proveedores externos.
 *
 * Proveedores externos (Configuración → Consulta de DNI y RUC): el principal y hasta dos de respaldo, en ese orden;
 * si uno falla o se quedó sin cuota, pasa al siguiente. La URL acepta {tipo} y {numero}
 * (https://api…/v2/reniec/{tipo}?numero={numero}); sin ellos se envía ?tipo=dni|ruc&numero=….
 *   SIMULADO  datos ficticios y marcados como tales, solo fuera de producción (pruebas y demos).
 *
 * Si nada responde, devuelve null y la venta sigue en modo manual: lo escrito queda en el cliente o paciente,
 * y la próxima consulta de ese DNI lo encuentra ahí.
 */

export interface Documento { tipo: 'DNI' | 'RUC'; numero: string; nombre: string; direccion: string; estado: string; condicion: string; fuente: string; simulado?: boolean }

function normalizar(tipo: 'DNI' | 'RUC', numero: string, j: Record<string, unknown>, fuente: string): Documento | null {
  const d = (j.data && typeof j.data === 'object' ? j.data : j) as Record<string, unknown>;
  const s = (k: string[]) => { for (const x of k) if (d[x]) return String(d[x]).trim(); return ''; };
  const nombre = tipo === 'DNI'
    ? (s(['nombre_completo', 'nombreCompleto', 'full_name']) || [s(['nombres', 'first_name']), s(['apellidoPaterno', 'apellido_paterno', 'first_last_name']), s(['apellidoMaterno', 'apellido_materno', 'second_last_name'])].filter(Boolean).join(' '))
    : s(['razonSocial', 'razon_social', 'nombre', 'nombre_o_razon_social']);
  if (!nombre) return null;
  return { tipo, numero, nombre: nombre.toUpperCase(), direccion: s(['direccion', 'direccion_completa', 'domicilio_fiscal']), estado: s(['estado']).toUpperCase(),
    condicion: s(['condicion']).toUpperCase(), fuente };
}

/** Proveedores HTTP configurados, en orden: principal y respaldos. */
function proveedores(cfg: Record<string, unknown>): Array<{ url: string; token: string; nombre: string }> {
  const lista = [
    { url: cfg.proveedor === 'HTTP' ? String(cfg.url ?? '') : '', token: String(cfg.token ?? ''), nombre: 'Proveedor principal' },
    { url: String(cfg.url2 ?? ''), token: String(cfg.token2 ?? ''), nombre: 'Respaldo 1' },
    { url: String(cfg.url3 ?? ''), token: String(cfg.token3 ?? ''), nombre: 'Respaldo 2' },
  ];
  return lista.filter((p) => p.url);
}

async function preguntar(p: { url: string; token: string; nombre: string }, tipo: 'DNI' | 'RUC', numero: string): Promise<Documento | null> {
  try {
    const plantilla = /\{(tipo|numero)\}/.test(p.url);
    const u = new URL(p.url.replaceAll('{tipo}', tipo.toLowerCase()).replaceAll('{numero}', numero));
    if (!plantilla) { u.searchParams.set('tipo', tipo.toLowerCase()); u.searchParams.set('numero', numero); }
    const r = await fetch(u, { headers: { Accept: 'application/json', ...(p.token ? { Authorization: `Bearer ${p.token}` } : {}) }, signal: AbortSignal.timeout(3000) });
    return r.ok ? normalizar(tipo, numero, await r.json() as Record<string, unknown>, p.nombre) : null;
  } catch { return null; /* sin servicio o sin cuota: se prueba el siguiente */ }
}

/** Lo que la propia empresa ya registró con ese DNI (cliente o paciente). */
async function propio(numero: string): Promise<Documento | null> {
  const c = await uno<{ nombre: string; direccion: string | null }>(
    "SELECT nombre, direccion FROM core.cliente WHERE doc_tipo = 'DNI' AND doc_numero = $1 AND length(trim(nombre)) > 2 LIMIT 1", [numero]);
  if (c) return { tipo: 'DNI', numero, nombre: c.nombre.toUpperCase(), direccion: c.direccion ?? '', estado: '', condicion: '', fuente: 'Clientes' };
  const p = await uno<{ nombre: string; direccion: string }>(
    "SELECT trim(nombres || ' ' || apellidos) AS nombre, direccion FROM core.paciente WHERE tipo_doc = 'DNI' AND nro_doc = $1 LIMIT 1", [numero]);
  return p ? { tipo: 'DNI', numero, nombre: p.nombre.toUpperCase(), direccion: p.direccion, estado: '', condicion: '', fuente: 'Pacientes' } : null;
}

async function delPadron(tipo: 'DNI' | 'RUC', numero: string): Promise<Documento | null> {
  const f = await buscarRuc(tipo === 'RUC' ? numero : rucDeDni(numero));
  if (!f) return null;
  return { tipo, numero, nombre: f.nombre.toUpperCase(), direccion: f.direccion, estado: f.estado, condicion: f.condicion, fuente: 'Padrón SUNAT' };
}

export async function consultarDocumento(tipo: 'DNI' | 'RUC', numero: string): Promise<Documento | null> {
  const cfg = await leerConfig('consultas') as Record<string, unknown>;
  const dias = Number(cfg.diasCache) || 30;
  const cache = await uno<{ datos: Documento; vigente: boolean }>(
    `SELECT datos, consultado_en > now() - make_interval(days => $3) AS vigente FROM core.consulta_documento WHERE tipo = $1 AND numero = $2`, [tipo, numero, dias]);
  // Un dato simulado nunca vale como caché en producción.
  const cacheUtil = cache && (!cache.datos.simulado || process.env.NODE_ENV !== 'production') ? cache : null;

  let doc: Documento | null = null;
  if (tipo === 'RUC') {
    // El padrón se renueva a diario: manda sobre la caché (el estado y la condición cambian).
    doc = await delPadron('RUC', numero);
    if (!doc && cacheUtil?.vigente) return { ...cacheUtil.datos, fuente: `${cacheUtil.datos.fuente} (caché)` };
  } else {
    if (cacheUtil) return { ...cacheUtil.datos, fuente: `${cacheUtil.datos.fuente} (caché)` };
    doc = await propio(numero) ?? await delPadron('DNI', numero);
  }

  if (!doc && cfg.proveedor === 'SIMULADO' && process.env.NODE_ENV !== 'production') {
    doc = tipo === 'DNI'
      ? { tipo, numero, nombre: `PACIENTE DE PRUEBA ${numero.slice(-4)}`, direccion: '', estado: '', condicion: '', fuente: 'SIMULADO', simulado: true }
      : { tipo, numero, nombre: `EMPRESA DE PRUEBA ${numero.slice(-4)} S.A.C.`, direccion: 'AV. DE PRUEBA 123, LIMA', estado: 'ACTIVO', condicion: 'HABIDO', fuente: 'SIMULADO', simulado: true };
  }
  for (const p of doc ? [] : proveedores(cfg)) {
    doc = await preguntar(p, tipo, numero);
    if (doc) break;
  }

  // Lo de clientes y pacientes ya está en la base: no se copia a la caché (así un nombre corregido allí manda).
  if (doc && (doc.fuente === 'Clientes' || doc.fuente === 'Pacientes')) return doc;
  if (doc) {
    await q(`INSERT INTO core.consulta_documento (tipo, numero, datos, fuente) VALUES ($1,$2,$3,$4)
             ON CONFLICT (tipo, numero) DO UPDATE SET datos = EXCLUDED.datos, fuente = EXCLUDED.fuente, consultado_en = now()`,
      [tipo, numero, JSON.stringify(doc), doc.fuente]);
    return doc;
  }
  return cacheUtil ? { ...cacheUtil.datos, fuente: `${cacheUtil.datos.fuente} (caché vencida)` } : null;
}

/** Estado y condición de un RUC para facturar: el padrón al día y, si no está, lo último guardado. */
export async function estadoRuc(ruc: string): Promise<{ estado?: string; condicion?: string } | null> {
  const f = await buscarRuc(ruc);
  if (f) return { estado: f.estado, condicion: f.condicion };
  return (await uno<{ datos: { estado?: string; condicion?: string } }>("SELECT datos FROM core.consulta_documento WHERE tipo = 'RUC' AND numero = $1", [ruc]))?.datos ?? null;
}
