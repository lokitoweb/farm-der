import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';

const { Pool } = pg;

// En producción la clave de la base nunca cae en el valor de desarrollo.
if (process.env.NODE_ENV === 'production' && !process.env.PGPASSWORD) throw new Error('Falta PGPASSWORD en producción.');

/** Base de la empresa principal (matriz): guarda el registro de empresas. */
export const BASE_MATRIZ = process.env.PGDATABASE ?? 'dermofarm';

function nuevoPool(database: string, max: number) {
  const p = new Pool({
    host: process.env.PGHOST ?? '127.0.0.1',
    port: Number(process.env.PGPORT ?? 5435),
    user: process.env.PGUSER ?? 'dermofarm',
    password: process.env.PGPASSWORD ?? 'dermofarm_dev_2026',
    database,
    max,
    // La matriz deja sus conexiones abiertas: abrirlas en frío, todas juntas al entrar, pasaba del límite con la máquina cargada.
    min: database === BASE_MATRIZ ? max : 0,
    keepAlive: true,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 20_000,
    application_name: 'dermofarm-api',
    // Fechas del negocio en hora de Lima: current_date, ::date y los rangos de los reportes cuadran con el cierre del día.
    options: '-c TimeZone=America/Lima',
    // pg ya devuelve `numeric` como string: el dinero nunca pasa por un float.
  });
  // Si PostgreSQL se reinicia, pg emite 'error' en las conexiones abiertas: sin estos oyentes,
  // ese evento cierra todo el proceso. El pool abre conexiones nuevas cuando la base vuelve.
  const conexionPerdida = (e: Error) => console.error(`Conexión con PostgreSQL (${database}) perdida:`, e.message);
  p.on('error', conexionPerdida); // la conexión estaba libre
  p.on('connect', (c) => c.on('error', conexionPerdida)); // la conexión estaba en uso (transacción)
  return p;
}

/** Pool de la matriz. 15 conexiones siempre abiertas cubren la operación con margen; PostgreSQL admite 100. */
export const pool = nuevoPool(BASE_MATRIZ, Number(process.env.PGPOOL ?? 15));

/* ------------------------------------------------------------------ */
/*  Multiempresa: una base por empresa                                 */
/*                                                                     */
/*  Cada petición corre dentro de un contexto (AsyncLocalStorage) que  */
/*  dice en qué base trabajar. autenticar() lo fija con la empresa del */
/*  token; sin contexto se usa la matriz. q/uno/tx leen el contexto,   */
/*  así ninguna ruta tiene que pasar la empresa a mano.                */
/* ------------------------------------------------------------------ */

interface Contexto { baseDatos?: string }
const contexto = new AsyncLocalStorage<Contexto>();
const pools = new Map<string, pg.Pool>([[BASE_MATRIZ, pool]]);
// ponytail: un pool por empresa en este proceso; con decenas de empresas, pasar a PgBouncer.
const MAX_POR_EMPRESA = Number(process.env.PGPOOL_EMPRESA ?? 10);

export function poolDe(baseDatos: string): pg.Pool {
  let p = pools.get(baseDatos);
  if (!p) { p = nuevoPool(baseDatos, MAX_POR_EMPRESA); pools.set(baseDatos, p); }
  return p;
}

/** Pool de la empresa de la petición en curso (matriz si no hay contexto). */
function actual(): pg.Pool {
  const base = contexto.getStore()?.baseDatos;
  return base ? poolDe(base) : pool;
}

/** Base de la petición en curso: la usa la caché para no mezclar empresas. */
export function baseActual(): string {
  return contexto.getStore()?.baseDatos ?? BASE_MATRIZ;
}

/** Abre un contexto vacío para una petición. El hook de Fastify lo llama al recibirla. */
export function abrirContexto<T>(fn: () => T): T {
  return contexto.run({}, fn);
}

/** Fija la empresa de la petición en curso (después de validar el token o el login). */
export function fijarBase(baseDatos: string): void {
  const s = contexto.getStore();
  if (!s) throw new Error('fijarBase fuera de una petición');
  s.baseDatos = baseDatos;
}

/** Ejecuta fn contra la base indicada (tareas en segundo plano, alta de empresas). */
export function enBase<T>(baseDatos: string, fn: () => Promise<T>): Promise<T> {
  return contexto.run({ baseDatos }, fn);
}

export async function cerrarPools(): Promise<void> {
  await Promise.all([...pools.values()].map((p) => p.end().catch(() => undefined)));
}

export type Cliente = pg.PoolClient;

/** Ejecuta una consulta y devuelve las filas ya tipadas. */
export async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await actual().query(sql, params as never[]);
  return r.rows as T[];
}

export async function uno<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
  const filas = await q<T>(sql, params);
  return filas[0] ?? null;
}

/** Transacción con rollback automático. Todo lo que mueve dinero va aquí dentro. */
export async function tx<T>(fn: (c: Cliente) => Promise<T>): Promise<T> {
  const c = await actual().connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {}); // sin conexión ya no hay qué revertir: importa el error original
    throw e;
  } finally {
    c.release();
  }
}

/** La base no atendió (caída, reiniciando, llena o sin responder): el pedido está bien y reintentar sirve. */
export function baseNoDisponible(e: { code?: string; message?: string }): boolean {
  return /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|53300|57P0[1-3]|08\w{3})$/.test(e.code ?? '')
    || /timeout exceeded when trying to connect|Connection terminated|connection error and is not queryable/.test(e.message ?? '');
}

/** numeric de PostgreSQL llega como string: se convierte solo en la frontera de la API. */
export function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  return typeof v === 'number' ? v : Number(v);
}
