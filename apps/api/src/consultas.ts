import { q, uno } from './db.js';
import { leerConfig } from './routes/sistema.js';

/**
 * Consulta de DNI (RENIEC) y RUC (SUNAT) para autocompletar (RF-31), detrás de un adaptador con caché local.
 *
 *   NINGUNO   solo la caché (lo ya consultado o registrado); si no está, el usuario digita los datos.
 *   SIMULADO  datos ficticios y marcados como tales, solo fuera de producción (pruebas y demos).
 *   HTTP      proveedor externo: GET {url}?tipo=dni|ruc&numero=… con «Authorization: Bearer token».
 *             Se aceptan los nombres de campo habituales (nombres/apellidoPaterno, razonSocial/razon_social…).
 *
 * Si el proveedor falla, responde lo que haya en caché o null: la venta sigue en modo manual.
 */

export interface Documento { tipo: 'DNI' | 'RUC'; numero: string; nombre: string; direccion: string; estado: string; condicion: string; fuente: string; simulado?: boolean }

function normalizar(tipo: 'DNI' | 'RUC', numero: string, j: Record<string, unknown>): Documento | null {
  const d = (j.data && typeof j.data === 'object' ? j.data : j) as Record<string, unknown>;
  const s = (k: string[]) => { for (const x of k) if (d[x]) return String(d[x]).trim(); return ''; };
  const nombre = tipo === 'DNI'
    ? (s(['nombre_completo', 'nombreCompleto', 'full_name']) || [s(['nombres', 'first_name']), s(['apellidoPaterno', 'apellido_paterno', 'first_last_name']), s(['apellidoMaterno', 'apellido_materno', 'second_last_name'])].filter(Boolean).join(' '))
    : s(['razonSocial', 'razon_social', 'nombre', 'nombre_o_razon_social']);
  if (!nombre) return null;
  return { tipo, numero, nombre: nombre.toUpperCase(), direccion: s(['direccion', 'direccion_completa', 'domicilio_fiscal']), estado: s(['estado']).toUpperCase(),
    condicion: s(['condicion']).toUpperCase(), fuente: 'HTTP' };
}

export async function consultarDocumento(tipo: 'DNI' | 'RUC', numero: string): Promise<Documento | null> {
  const cfg = await leerConfig('consultas') as { proveedor?: string; url?: string; token?: string; diasCache?: number };
  const dias = Number(cfg.diasCache) || 30;
  const cache = await uno<{ datos: Documento; vigente: boolean }>(
    `SELECT datos, consultado_en > now() - make_interval(days => $3) AS vigente FROM core.consulta_documento WHERE tipo = $1 AND numero = $2`, [tipo, numero, dias]);
  if (cache?.vigente) return { ...cache.datos, fuente: `${cache.datos.fuente} (caché)` };

  let doc: Documento | null = null;
  if (cfg.proveedor === 'SIMULADO' && process.env.NODE_ENV !== 'production') {
    doc = tipo === 'DNI'
      ? { tipo, numero, nombre: `PACIENTE DE PRUEBA ${numero.slice(-4)}`, direccion: '', estado: '', condicion: '', fuente: 'SIMULADO', simulado: true }
      : { tipo, numero, nombre: `EMPRESA DE PRUEBA ${numero.slice(-4)} S.A.C.`, direccion: 'AV. DE PRUEBA 123, LIMA', estado: 'ACTIVO', condicion: 'HABIDO', fuente: 'SIMULADO', simulado: true };
  } else if (cfg.proveedor === 'HTTP' && cfg.url) {
    try {
      const u = new URL(String(cfg.url));
      u.searchParams.set('tipo', tipo.toLowerCase()); u.searchParams.set('numero', numero);
      const r = await fetch(u, { headers: { Accept: 'application/json', ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}) }, signal: AbortSignal.timeout(3000) });
      if (r.ok) doc = normalizar(tipo, numero, await r.json() as Record<string, unknown>);
    } catch { /* sin servicio: se sigue con la caché o en modo manual */ }
  }
  if (doc) {
    await q(`INSERT INTO core.consulta_documento (tipo, numero, datos, fuente) VALUES ($1,$2,$3,$4)
             ON CONFLICT (tipo, numero) DO UPDATE SET datos = EXCLUDED.datos, fuente = EXCLUDED.fuente, consultado_en = now()`,
      [tipo, numero, JSON.stringify(doc), doc.fuente]);
    return doc;
  }
  return cache ? { ...cache.datos, fuente: `${cache.datos.fuente} (caché vencida)` } : null;
}
