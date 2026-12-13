import { pool, fijarBase } from './db.js';

/**
 * Registro de empresas. Vive en la base matriz (core.empresa) y dice en qué base de datos
 * trabaja cada empresa. Se lee SIEMPRE desde el pool de la matriz, nunca desde el contexto.
 */
export interface Empresa {
  id: string;
  ruc: string;
  razon_social: string;
  nombre_comercial: string;
  base_datos: string;
  color: string;
  estado: 'CREANDO' | 'ACTIVA' | 'SUSPENDIDA' | 'ERROR';
  matriz: boolean;
}

const COLUMNAS = 'id, ruc, razon_social, nombre_comercial, base_datos, color, estado, matriz';
// ponytail: 10 s en memoria; suspender una empresa tarda como máximo eso en cortar sus sesiones.
const TTL = 10_000;
let cache: { hasta: number; filas: Empresa[] } | null = null;

export function invalidarEmpresas(): void {
  cache = null;
}

export async function listarEmpresas(): Promise<Empresa[]> {
  if (cache && cache.hasta > Date.now()) return cache.filas;
  const filas = (await pool.query<Empresa>(`SELECT ${COLUMNAS} FROM core.empresa ORDER BY matriz DESC, nombre_comercial`)).rows;
  cache = { hasta: Date.now() + TTL, filas };
  return filas;
}

export async function empresaPorId(id: string): Promise<Empresa | null> {
  return (await listarEmpresas()).find((e) => e.id === id) ?? null;
}

export async function empresaMatriz(): Promise<Empresa | null> {
  return (await listarEmpresas()).find((e) => e.matriz) ?? null;
}

/**
 * Fija la base de la petición en curso para la empresa indicada (o la matriz).
 * Devuelve null si no existe o no está ACTIVA: quien llama responde sin revelar el motivo.
 */
export async function entrarEmpresa(id?: string | null): Promise<Empresa | null> {
  const e = id ? await empresaPorId(id) : await empresaMatriz();
  if (!e || e.estado !== 'ACTIVA') return null;
  fijarBase(e.base_datos);
  return e;
}

/** Identificador de empresa recibido del cliente: solo se acepta el formato del registro. */
export function idEmpresaValido(v: unknown): v is string {
  return typeof v === 'string' && /^[a-z0-9][a-z0-9_]{1,29}$/.test(v);
}

/** Cookie (no secreta) que recuerda la empresa: sirve imágenes públicas y la marca antes de iniciar sesión. */
export const COOKIE_EMPRESA = 'dermofarm_empresa';
