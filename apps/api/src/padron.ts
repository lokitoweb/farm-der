import { createReadStream, createWriteStream } from 'node:fs';
import { open, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { from as copyFrom } from 'pg-copy-streams';
import { pool } from './db.js';

/**
 * Padrón reducido del RUC de SUNAT, local (RF-31): descarga oficial y gratuita, actualizada a diario por SUNAT.
 * Vive UNA sola vez en la base matriz (esquema «padron») y lo consultan todas las empresas: son ~15 millones de RUC.
 *
 *  - La carga va a una tabla de paso; al terminar se cambia de golpe, así las consultas nunca ven una tabla a medias.
 *  - Si SUNAT no publicó una versión nueva (misma Last-Modified que la última carga buena), no se descarga.
 *  - Un candado de la base evita dos cargas a la vez (varias instancias de la API).
 *  - Las personas con RUC 10 llevan su DNI dentro (10 + DNI + dígito): así el padrón también responde esos DNI.
 */
export const URL_PADRON = 'http://www2.sunat.gob.pe/padron_reducido_ruc.zip';
const CANDADO = 815_031; // pg_advisory_lock propio de esta tarea

export interface FilaPadron { ruc: string; nombre: string; estado: string; condicion: string; ubigeo: string; direccion: string }

let esquemaListo = false;
async function asegurarEsquema(): Promise<void> {
  if (esquemaListo) return;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS padron;
    CREATE TABLE IF NOT EXISTS padron.ruc (
      ruc text PRIMARY KEY, nombre text NOT NULL, estado text NOT NULL DEFAULT '', condicion text NOT NULL DEFAULT '',
      ubigeo text NOT NULL DEFAULT '', direccion text NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS padron.carga (
      id bigserial PRIMARY KEY, iniciada_en timestamptz NOT NULL DEFAULT now(), terminada_en timestamptz,
      estado text NOT NULL DEFAULT 'EN_CURSO' CHECK (estado IN ('EN_CURSO','OK','ERROR','SIN_CAMBIOS')),
      filas bigint NOT NULL DEFAULT 0, version_sunat text NOT NULL DEFAULT '', mensaje text NOT NULL DEFAULT '', origen text NOT NULL DEFAULT '');
    ALTER TABLE padron.ruc ADD COLUMN IF NOT EXISTS actualizado_en timestamptz NOT NULL DEFAULT now();
    ALTER TABLE padron.carga ADD COLUMN IF NOT EXISTS nuevos bigint NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS actualizados bigint NOT NULL DEFAULT 0;
    -- Ajustes del padrón (administrables en Configuración): uno solo para todas las empresas, como el padrón.
    CREATE TABLE IF NOT EXISTS padron.ajuste (id boolean PRIMARY KEY DEFAULT true CHECK (id), automatico boolean NOT NULL DEFAULT true,
      hora smallint NOT NULL DEFAULT 3 CHECK (hora BETWEEN 0 AND 23));
    INSERT INTO padron.ajuste DEFAULT VALUES ON CONFLICT DO NOTHING;`);
  esquemaListo = true;
}

/** Dígito verificador del RUC (módulo 11). */
export function digitoRuc(diez: string): number {
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const r = 11 - ([...diez].reduce((s, d, i) => s + Number(d) * pesos[i], 0) % 11);
  return r === 10 ? 0 : r === 11 ? 1 : r;
}
/** RUC 10 de una persona a partir de su DNI. */
export const rucDeDni = (dni: string) => `10${dni}${digitoRuc(`10${dni}`)}`;

/** Un renglón del TXT de SUNAT → fila, o null si no es un RUC válido. «-» significa vacío. */
export function leerRenglon(linea: string): FilaPadron | null {
  const p = linea.replace(/\r$/, '').split('|');
  if (p.length < 15 || !/^\d{11}$/.test(p[0])) return null;
  // Una razón social con «|» adentro corre las columnas: el nombre es todo lo que sobra entre el RUC y las 13 columnas finales.
  const extra = p[p.length - 1] === '' ? 1 : 0;
  const cola = p.slice(p.length - extra - 13, p.length - extra);
  const nombre = p.slice(1, p.length - extra - 13).join('|');
  const v = (s: string | undefined) => { const t = (s ?? '').trim(); return t === '-' || t === '----' ? '' : t; };
  const [estado, condicion, ubigeo, tipoVia, nombreVia, codZona, tipoZona, numero, interior, lote, dpto, manzana, km] = cola.map(v);
  const partes = [
    [tipoVia, nombreVia].filter(Boolean).join(' '), numero && `NRO. ${numero}`, interior && `INT. ${interior}`, dpto && `DPTO. ${dpto}`,
    manzana && `MZA. ${manzana}`, lote && `LOTE ${lote}`, km && `KM. ${km}`, [codZona, tipoZona].filter(Boolean).join(' '),
  ].filter(Boolean);
  const n = v(nombre);
  if (!n) return null;
  return { ruc: p[0], nombre: n.replace(/\s+/g, ' '), estado, condicion, ubigeo, direccion: partes.join(' ').replace(/\s+/g, ' ').trim() };
}

/**
 * Lee el único archivo de un .zip de SUNAT como texto, renglón por renglón (sin librerías: cabecera local del ZIP + inflate de Node).
 * ponytail: un solo archivo «deflate» en el ZIP (así lo publica SUNAT); si algún día cambia el formato, falla con un error claro.
 */
export async function* renglonesDelZip(ruta: string): AsyncGenerator<string> {
  const fh = await open(ruta, 'r');
  const cab = Buffer.alloc(30);
  await fh.read(cab, 0, 30, 0);
  await fh.close();
  if (cab.readUInt32LE(0) !== 0x04034b50) throw new Error('El archivo de SUNAT no es un ZIP válido.');
  const metodo = cab.readUInt16LE(8);
  if (metodo !== 8) throw new Error(`ZIP con compresión ${metodo}: se esperaba deflate.`);
  const inicio = 30 + cab.readUInt16LE(26) + cab.readUInt16LE(28);
  const texto = createReadStream(ruta, { start: inicio }).pipe(createInflateRaw());
  let resto = '';
  for await (const trozo of texto) {
    // SUNAT publica en Latin-1 (ISO-8859-1): un byte por letra, así que cortar en cualquier byte es seguro.
    const t = resto + (trozo as Buffer).toString('latin1');
    const lineas = t.split('\n');
    resto = lineas.pop() ?? '';
    for (const l of lineas) yield l;
  }
  if (resto) yield resto;
}

/** Texto de COPY (formato text de PostgreSQL): tabuladores entre columnas y \\, tab y saltos escapados. */
const celda = (v: string) => v.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
export const renglonCopy = (f: FilaPadron) => `${[f.ruc, f.nombre, f.estado, f.condicion, f.ubigeo, f.direccion].map(celda).join('\t')}\n`;

export interface AjustePadron { automatico: boolean; hora: number }
export interface EstadoPadron { registros: number; ultima: { estado: string; iniciadaEn: string; terminadaEn: string | null; filas: number; versionSunat: string; mensaje: string; nuevos: number; actualizados: number } | null;
  ultimaBuena: string | null; ultimaRevision: string | null; enCurso: boolean; ajuste: AjustePadron }

export async function estadoPadron(): Promise<EstadoPadron> {
  await asegurarEsquema();
  const [{ rows: [n] }, { rows: [u] }, { rows: [b] }, { rows: [a] }] = await Promise.all([
    // Conteo estimado de la estadística (instantáneo); exacto sería contar 15 millones de filas.
    pool.query<{ n: string }>("SELECT greatest(reltuples, 0)::bigint AS n FROM pg_class WHERE oid = 'padron.ruc'::regclass"),
    pool.query("SELECT estado, iniciada_en, terminada_en, filas, version_sunat, mensaje, nuevos, actualizados FROM padron.carga ORDER BY id DESC LIMIT 1"),
    // Última carga buena y última revisión (una revisión sin cambios en SUNAT también cuenta como «al día»).
    pool.query("SELECT max(terminada_en) FILTER (WHERE estado = 'OK') AS t, max(terminada_en) FILTER (WHERE estado IN ('OK','SIN_CAMBIOS')) AS r FROM padron.carga"),
    pool.query<AjustePadron>('SELECT automatico, hora FROM padron.ajuste'),
  ]);
  return {
    registros: Number(n?.n ?? 0),
    ultima: u ? { estado: u.estado, iniciadaEn: u.iniciada_en, terminadaEn: u.terminada_en, filas: Number(u.filas), versionSunat: u.version_sunat, mensaje: u.mensaje,
      nuevos: Number(u.nuevos), actualizados: Number(u.actualizados) } : null,
    ultimaBuena: b?.t ?? null,
    ultimaRevision: b?.r ?? null,
    ajuste: a ?? { automatico: true, hora: 3 },
    enCurso: u?.estado === 'EN_CURSO',
  };
}

/**
 * Descarga y carga el padrón. Devuelve el estado final. forzar = cargar aunque SUNAT no haya cambiado la versión.
 * Corre en segundo plano (minutos): quien la llama no la espera.
 */
export async function actualizarPadron({ origen = 'AUTOMATICO', forzar = false, url = URL_PADRON, log = console as Pick<Console, 'info' | 'error'> } = {}): Promise<string> {
  await asegurarEsquema();
  const conexion = await pool.connect();
  let cargaId = 0;
  const zip = join(tmpdir(), `padron-sunat-${process.pid}.zip`);
  try {
    const { rows: [l] } = await conexion.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [CANDADO]);
    if (!l.ok) return 'EN_CURSO';
    // Una carga «EN_CURSO» sin candado es de un proceso que murió: se cierra como error.
    await conexion.query("UPDATE padron.carga SET estado = 'ERROR', terminada_en = now(), mensaje = 'Interrumpida (el proceso se detuvo).' WHERE estado = 'EN_CURSO'");
    cargaId = (await conexion.query<{ id: string }>('INSERT INTO padron.carga (origen) VALUES ($1) RETURNING id', [origen])).rows[0].id as unknown as number;

    const r = await fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
    if (!r.ok || !r.body) throw new Error(`SUNAT respondió ${r.status} al descargar el padrón.`);
    const version = r.headers.get('last-modified') ?? '';
    const anterior = (await conexion.query<{ v: string }>("SELECT version_sunat AS v FROM padron.carga WHERE estado = 'OK' ORDER BY id DESC LIMIT 1")).rows[0]?.v;
    if (!forzar && version && version === anterior) {
      await r.body.cancel();
      await conexion.query("UPDATE padron.carga SET estado = 'SIN_CAMBIOS', terminada_en = now(), version_sunat = $2, mensaje = 'SUNAT no publicó una versión nueva.' WHERE id = $1", [cargaId, version]);
      return 'SIN_CAMBIOS';
    }
    log.info(`padrón SUNAT: descargando (${version || 'sin fecha'})`);
    await pipeline(Readable.fromWeb(r.body as import('node:stream/web').ReadableStream), createWriteStream(zip));
    const esperado = Number(r.headers.get('content-length') ?? 0);
    const real = (await stat(zip)).size;
    if (esperado && real !== esperado) throw new Error(`Descarga incompleta: ${real} de ${esperado} bytes.`);

    log.info('padrón SUNAT: cargando en la base');
    await conexion.query('DROP TABLE IF EXISTS padron.ruc_carga; CREATE UNLOGGED TABLE padron.ruc_carga (ruc text, nombre text, estado text, condicion text, ubigeo text, direccion text) WITH (autovacuum_enabled = false)');
    // COPY: la vía nativa de PostgreSQL para cargas masivas (más rápida y liviana que miles de INSERT). Los renglones
    // salen del ZIP en bloques de ~1 000 y el flujo respeta la contrapresión: la base marca el ritmo, sin llenar la memoria.
    let filas = 0;
    const id = cargaId;
    async function* bloques(): AsyncGenerator<string> {
      let primera = true, b = '', n = 0;
      for await (const linea of renglonesDelZip(zip)) {
        if (primera) { primera = false; if (!/^\d{11}\|/.test(linea)) continue; } // encabezado
        const f = leerRenglon(linea);
        if (!f) continue;
        b += renglonCopy(f); n++; filas++;
        if (n >= 1_000) { yield b; b = ''; n = 0; }
        if (filas % 500_000 === 0) void pool.query('UPDATE padron.carga SET filas = $2 WHERE id = $1', [id, filas]).catch(() => {});
      }
      if (b) yield b;
    }
    await pipeline(Readable.from(bloques()), conexion.query(copyFrom('COPY padron.ruc_carga (ruc, nombre, estado, condicion, ubigeo, direccion) FROM STDIN')));
    // Un padrón casi vacío es un archivo malo: no reemplaza al bueno.
    if (filas < 1_000_000 && url === URL_PADRON) throw new Error(`El archivo trajo solo ${filas} RUC: no se reemplaza el padrón actual.`);

    log.info(`padrón SUNAT: ${filas} renglones leídos`);
    // Lo normal: SUNAT no repite RUC y la clave única se crea sobre la misma tabla cargada (ordena solo las claves).
    try {
      await conexion.query('ALTER TABLE padron.ruc_carga ADD CONSTRAINT ruc_carga_pkey PRIMARY KEY (ruc)');
    } catch (e) {
      if ((e as { code?: string }).code !== '23505') throw e;
      // ponytail: camino lento solo si SUNAT repitiera un RUC. Queda el renglón activo (o el último, si empatan).
      log.info('padrón SUNAT: hay RUC repetidos, depurando');
      await conexion.query(`DELETE FROM padron.ruc_carga c USING padron.ruc_carga d WHERE c.ruc = d.ruc AND c.ctid <> d.ctid
        AND ((d.estado = 'ACTIVO' AND c.estado <> 'ACTIVO') OR ((d.estado = 'ACTIVO') = (c.estado = 'ACTIVO') AND c.ctid < d.ctid))`);
      await conexion.query('ALTER TABLE padron.ruc_carga ADD CONSTRAINT ruc_carga_pkey PRIMARY KEY (ruc)');
    }

    let nuevos = 0, actualizados = 0;
    const vacio = !(await conexion.query('SELECT 1 FROM padron.ruc LIMIT 1')).rowCount;
    if (vacio) {
      // Primera carga: la tabla cargada pasa a ser el padrón, de golpe (sin reescribir 18 millones de filas).
      log.info('padrón SUNAT: primera carga, armando el padrón');
      await conexion.query('ALTER TABLE padron.ruc_carga SET LOGGED, ADD COLUMN actualizado_en timestamptz NOT NULL DEFAULT now(); ANALYZE padron.ruc_carga');
      await conexion.query(`BEGIN; DROP TABLE padron.ruc; ALTER TABLE padron.ruc_carga RENAME TO ruc;
        ALTER INDEX padron.ruc_carga_pkey RENAME TO ruc_pkey; COMMIT;`);
      nuevos = filas;
    } else {
      // Actualización: solo lo que cambió. RUC nuevos se agregan; los existentes se tocan solo si cambió algún dato
      // (estado, condición, dirección…). Nada se borra: un RUC dado de baja queda con su estado. Todo en una transacción:
      // quien consulta ve el padrón de antes o el de después, nunca uno a medias.
      log.info('padrón SUNAT: comparando con el padrón guardado');
      await conexion.query('BEGIN');
      nuevos = (await conexion.query(`INSERT INTO padron.ruc (ruc, nombre, estado, condicion, ubigeo, direccion)
        SELECT c.ruc, c.nombre, c.estado, c.condicion, c.ubigeo, c.direccion FROM padron.ruc_carga c
        WHERE NOT EXISTS (SELECT 1 FROM padron.ruc r WHERE r.ruc = c.ruc)`)).rowCount ?? 0;
      actualizados = (await conexion.query(`UPDATE padron.ruc r SET nombre = c.nombre, estado = c.estado, condicion = c.condicion,
          ubigeo = c.ubigeo, direccion = c.direccion, actualizado_en = now()
        FROM padron.ruc_carga c WHERE r.ruc = c.ruc
          AND (r.nombre, r.estado, r.condicion, r.ubigeo, r.direccion) IS DISTINCT FROM (c.nombre, c.estado, c.condicion, c.ubigeo, c.direccion)`)).rowCount ?? 0;
      await conexion.query('COMMIT');
      await conexion.query('DROP TABLE padron.ruc_carga');
      // Limpia lo que dejaron las filas cambiadas (pocas: recorre solo esas páginas) y actualiza la estadística.
      await conexion.query('VACUUM (ANALYZE) padron.ruc');
    }
    const finales = Number((await conexion.query<{ n: string }>("SELECT reltuples::bigint AS n FROM pg_class WHERE oid = 'padron.ruc'::regclass")).rows[0].n);
    await conexion.query("UPDATE padron.carga SET estado = 'OK', terminada_en = now(), filas = $2, version_sunat = $3, nuevos = $4, actualizados = $5, mensaje = $6 WHERE id = $1",
      [cargaId, finales, version, nuevos, actualizados,
        vacio ? `Primera carga: ${filas.toLocaleString('es-PE')} RUC` : `${nuevos.toLocaleString('es-PE')} RUC nuevos · ${actualizados.toLocaleString('es-PE')} actualizados · ${filas.toLocaleString('es-PE')} revisados`]);
    log.info(`padrón SUNAT: listo (${finales} RUC · ${nuevos} nuevos · ${actualizados} actualizados)`);
    return 'OK';
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    log.error(`padrón SUNAT: ${m}`);
    await conexion.query('ROLLBACK').catch(() => {});
    await conexion.query('DROP TABLE IF EXISTS padron.ruc_carga').catch(() => {});
    if (cargaId) await conexion.query("UPDATE padron.carga SET estado = 'ERROR', terminada_en = now(), mensaje = $2 WHERE id = $1", [cargaId, m.slice(0, 500)]).catch(() => {});
    return 'ERROR';
  } finally {
    await unlink(zip).catch(() => {});
    await conexion.query('SELECT pg_advisory_unlock($1)', [CANDADO]).catch(() => {});
    conexion.release();
  }
}

/** Busca un RUC en el padrón local; null si no está o el padrón aún no se cargó. */
export async function buscarRuc(ruc: string): Promise<FilaPadron | null> {
  try {
    await asegurarEsquema();
    return (await pool.query<FilaPadron>('SELECT ruc, nombre, estado, condicion, ubigeo, direccion FROM padron.ruc WHERE ruc = $1', [ruc])).rows[0] ?? null;
  } catch { return null; }
}

/** Guarda los ajustes del padrón (automático sí/no y hora de la revisión diaria). */
export async function guardarAjustePadron(a: AjustePadron): Promise<void> {
  await asegurarEsquema();
  await pool.query('UPDATE padron.ajuste SET automatico = $1, hora = $2', [a.automatico, a.hora]);
}

/**
 * Tarea diaria (ajustable en Configuración): si está en automático, a partir de la hora elegida (hora de Lima, con tres horas
 * de margen) revisa si SUNAT publicó una versión nueva, una vez al día. Sin versión nueva no descarga nada.
 */
export async function tocaActualizar(ahora = new Date()): Promise<boolean> {
  const e = await estadoPadron();
  if (!e.ajuste.automatico || e.enCurso) return false;
  const h = Number(new Intl.DateTimeFormat('es-PE', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Lima' }).format(ahora));
  if ((h - e.ajuste.hora + 24) % 24 >= 3) return false;
  const ultimoIntento = e.ultima ? new Date(e.ultima.iniciadaEn).getTime() : 0;
  // Un intento fallido se reintenta a la hora siguiente, no en cada vuelta.
  if (ahora.getTime() - ultimoIntento < 55 * 60_000) return false;
  return !e.ultimaRevision || ahora.getTime() - new Date(e.ultimaRevision).getTime() > 20 * 3_600_000;
}
