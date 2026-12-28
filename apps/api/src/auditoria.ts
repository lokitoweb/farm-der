import { createHash } from 'node:crypto';
import { q, uno, tx } from './db.js';

/** Conexión fija para serializar la escritura de la cadena de auditoría. */
const LLAVE_CADENA = 880_2026;

function canonico(partes: { accion: string; entidad: string; entidadId: string | null; detalle: unknown; ocurridoEn: string }): string {
  // JSON canónico: claves ordenadas. Sin esto, `jsonb` puede reordenar y el hash no cuadra.
  const orden = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(orden);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map((k) => [k, orden(o[k])]));
    }
    return v;
  };
  return JSON.stringify({
    a: partes.accion,
    e: partes.entidad,
    i: partes.entidadId,
    d: orden(partes.detalle ?? {}),
    t: partes.ocurridoEn,
  });
}

/**
 * Registra un evento en la cadena.
 *
 * - Se toma un lock de asesoría para que dos procesos no lean el mismo "último hash"
 *   (antes, bajo carga, la cadena se partía en cientos de eslabones).
 * - El instante se decide en JavaScript y se guarda: así lo que se hashea es
 *   exactamente lo que se verifica después.
 */
export async function auditar(ev: {
  actorId?: string | null;
  actor?: string;
  rol?: string;
  accion: string;
  entidad: string;
  entidadId?: string | null;
  detalle?: Record<string, unknown>;
  ip?: string;
}): Promise<void> {
  const ocurridoEn = new Date().toISOString();

  try {
    // Se firma lo mismo que se guarda: en la base una fecha queda como texto; firmada como objeto, el hash no cuadraba.
    const detalle = JSON.parse(JSON.stringify(ev.detalle ?? {})) as unknown;
    await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock($1)', [LLAVE_CADENA]);

      const estado = await c.query<{ hash_actual: string }>(
        'SELECT hash_actual FROM audit.cadena_estado WHERE id = 1 FOR UPDATE',
      );
      const previo = estado.rows[0]?.hash_actual ?? '';
      const hashActual = createHash('sha256')
        .update(previo + canonico({
          accion: ev.accion, entidad: ev.entidad, entidadId: ev.entidadId ?? null,
          detalle, ocurridoEn,
        }))
        .digest('hex');

      await c.query(
        `INSERT INTO audit.evento
           (actor_id, actor, rol, accion, entidad, entidad_id, detalle, ip, hash_anterior, hash_actual, ocurrido_en, creado_en)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)`,
        [
          ev.actorId ?? null, ev.actor ?? '', ev.rol ?? '', ev.accion, ev.entidad,
          ev.entidadId ?? null, JSON.stringify(detalle), ev.ip ?? null,
          previo, hashActual, ocurridoEn,
        ],
      );
      await c.query('UPDATE audit.cadena_estado SET hash_actual = $1, actualizado_en = now() WHERE id = 1', [hashActual]);
    });
  } catch (e) {
    // La auditoría nunca debe tumbar la operación de negocio, pero sí dejar rastro.
    console.error('[auditoria] no se pudo registrar el evento', ev.accion, (e as Error).message);
  }
}

/** El detalle como lo firmaba el código anterior al 28/12/2026: cada fecha entraba al hash como un objeto vacío. */
function fechasVacias(v: unknown): unknown {
  if (typeof v === 'string') return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) ? {} : v;
  if (Array.isArray(v)) return v.map(fechasVacias);
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fechasVacias(x)])) : v;
}

/**
 * Verifica la cadena completa. Devuelve el primer eslabón roto, si hay; `borrados`: faltan los eventos que seguían a `roto`.
 * `antiguos`: eventos que cuadran exacto con la firma anterior; están íntegros salvo las fechas de su detalle, que esa firma no cubría.
 */
export async function verificarCadena(): Promise<{ ok: boolean; total: number; roto?: number; borrados?: true; antiguos?: number[] }> {
  // Una sola consulta: un evento que entrara entre dos lecturas parecería una manipulación.
  // Parte de cadena_estado para notar también que borraron todos los eventos.
  const leidas = await q<{
    id: string; hash_anterior: string; hash_actual: string;
    detalle: string; accion: string; entidad: string; entidad_id: string | null; ocurrido_en: string; final: string;
  }>(
    `SELECT e.id, e.hash_anterior, e.hash_actual, e.detalle::text, e.accion, e.entidad, e.entidad_id, e.ocurrido_en, s.hash_actual AS final
     FROM audit.cadena_estado s LEFT JOIN audit.evento e ON true WHERE s.id = 1 ORDER BY e.id`,
  );
  const filas = leidas.filter((f) => f.id !== null);

  const antiguos: number[] = [];
  let anterior = '';
  for (const [i, f] of filas.entries()) {
    // La marca de la migración 005 no lleva hash calculado: la cadena arranca en ella, y solo vale como primer evento.
    if (i === 0 && f.accion === 'CADENA_REINICIADA' && f.hash_anterior === '' && /^CORTE-\d+$/.test(f.hash_actual)) { anterior = f.hash_actual; continue; }
    if (f.hash_anterior !== anterior) return { ok: false, total: filas.length, roto: Number(f.id) };
    const detalle = JSON.parse(f.detalle) as unknown;
    const firma = (d: unknown) => createHash('sha256')
      .update(f.hash_anterior + canonico({
        accion: f.accion, entidad: f.entidad, entidadId: f.entidad_id, detalle: d, ocurridoEn: new Date(f.ocurrido_en).toISOString(),
      }))
      .digest('hex');
    if (firma(detalle) !== f.hash_actual) {
      if (firma(fechasVacias(detalle)) !== f.hash_actual) return { ok: false, total: filas.length, roto: Number(f.id) };
      antiguos.push(Number(f.id));
    }
    anterior = f.hash_actual;
  }
  if ((leidas[0]?.final ?? '') !== anterior) return { ok: false, total: filas.length, roto: Number(filas.at(-1)?.id ?? 0), borrados: true };
  return { ok: true, total: filas.length, ...(antiguos.length ? { antiguos } : {}) };
}

export async function ultimoEvento(): Promise<{ accion: string; ocurridoEn: string } | null> {
  const f = await uno<{ accion: string; ocurrido_en: string }>(
    'SELECT accion, ocurrido_en::text AS ocurrido_en FROM audit.evento ORDER BY id DESC LIMIT 1',
  );
  return f ? { accion: f.accion, ocurridoEn: f.ocurrido_en } : null;
}
