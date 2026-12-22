/**
 * Motor de cálculo de fórmulas magistrales (RF-16). Función pura: no toca la base.
 *
 *   PORCENTAJE  valor % del total (en la unidad del total).          Azufre 2 % de 30 g = 0.6 g
 *   CANTIDAD    valor por cada «cantidad base» de la fórmula.         5 g por 100 g → 1.5 g en 30 g
 *   FIJO        valor por preparación, sin escalar (envase, etiqueta). 1 frasco
 *   CSP         lo que falta para completar el total (cantidad suficiente para).
 *
 * Peso y volumen solo se mezclan con la densidad del insumo (g/mL); sin ella la fórmula se rechaza
 * (riesgo R05 del informe: un error de unidades llega al paciente).
 */

export interface Unidad { familia: string; factor: number }          // factor a la unidad patrón (KG o L)
/** manejaStock = false: sustancias, bases y envases que no se inventarían; su cantidad queda en la unidad de la fórmula. */
export interface InsumoCalc { id: string; nombre: string; unidadInventario: string; densidad: number | null; manejaStock?: boolean }
export interface ComponenteCalc { insumo: InsumoCalc; modo: 'PORCENTAJE' | 'CANTIDAD' | 'FIJO' | 'CSP'; valor: number; unidad: string; esActivo: boolean }
export interface FormulaCalc { unidadTotal: string; cantidadBase: number }
export interface LineaCalculada {
  insumoId: string; nombre: string; modo: ComponenteCalc['modo']; esActivo: boolean;
  /** Cantidad en la unidad en que se expresó (la del total para % y CSP). */
  cantidadFormula: number; unidadFormula: string;
  /** Cantidad a descontar del inventario, en la unidad de stock del insumo. */
  cantidad: number; unidad: string;
}

export class ErrorFormula extends Error {}

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Convierte entre unidades; peso ↔ volumen solo con densidad (g/mL = kg/L). */
export function convertir(cantidad: number, de: string, a: string, unidades: Record<string, Unidad>, densidad: number | null, nombre: string): number {
  if (de === a) return cantidad;
  const u1 = unidades[de], u2 = unidades[a];
  if (!u1 || !u2) throw new ErrorFormula(`${nombre}: unidad desconocida (${de} → ${a}).`);
  const patron = cantidad * u1.factor; // a KG, L o unidades
  if (u1.familia === u2.familia) return patron / u2.factor;
  const masaVol = new Set(['MASA', 'VOLUMEN']);
  if (masaVol.has(u1.familia) && masaVol.has(u2.familia)) {
    if (!densidad || densidad <= 0) {
      throw new ErrorFormula(`${nombre}: la fórmula está en ${de.toLowerCase()} y el insumo se lleva en ${a.toLowerCase()}. Registra su densidad (g/mL) en Insumos.`);
    }
    const convertido = u1.familia === 'VOLUMEN' ? patron * densidad : patron / densidad;
    return convertido / u2.factor;
  }
  throw new ErrorFormula(`${nombre}: no se puede convertir ${de.toLowerCase()} en ${a.toLowerCase()}.`);
}

export function calcularFormula(f: FormulaCalc, componentes: ComponenteCalc[], total: number, unidades: Record<string, Unidad>): LineaCalculada[] {
  if (!(total > 0)) throw new ErrorFormula('La cantidad a preparar debe ser mayor que cero.');
  if (!componentes.length) throw new ErrorFormula('La fórmula no tiene componentes.');
  const csps = componentes.filter((c) => c.modo === 'CSP');
  if (csps.length > 1) throw new ErrorFormula('Solo un componente puede ser c.s.p.');
  const sumaPct = componentes.filter((c) => c.modo === 'PORCENTAJE').reduce((s, c) => s + c.valor, 0);
  if (sumaPct > 100 + 1e-9 || (csps.length && sumaPct >= 100)) {
    throw new ErrorFormula(`Los porcentajes suman ${r6(sumaPct)} %: ${csps.length ? 'deben dejar espacio para el c.s.p.' : 'no pueden superar el 100 %'}.`);
  }
  const U = f.unidadTotal;
  // Lo que ocupa cada componente dentro del total (para el c.s.p.).
  const enTotal = (c: ComponenteCalc, q: number) => convertir(q, c.unidad, U, unidades, c.insumo.densidad, c.insumo.nombre);

  // Cantidad a descontar: en la unidad de stock del insumo; sin stock no se convierte (no hay kárdex que cuadrar).
  const aStock = (c: ComponenteCalc, q: number, u: string) => c.insumo.manejaStock === false
    ? { cantidad: r6(q), unidad: u }
    : { cantidad: r6(convertir(q, u, c.insumo.unidadInventario, unidades, c.insumo.densidad, c.insumo.nombre)), unidad: c.insumo.unidadInventario };

  const lineas: LineaCalculada[] = [];
  let ocupado = 0;
  for (const c of componentes) {
    if (c.modo === 'CSP') continue;
    let qForm: number, uForm: string;
    if (c.modo === 'PORCENTAJE') { qForm = total * c.valor / 100; uForm = U; ocupado += qForm; }
    else if (c.modo === 'CANTIDAD') { qForm = c.valor * total / f.cantidadBase; uForm = c.unidad; ocupado += enTotal(c, qForm); }
    else { qForm = c.valor; uForm = c.unidad; }
    lineas.push({ insumoId: c.insumo.id, nombre: c.insumo.nombre, modo: c.modo, esActivo: c.esActivo, cantidadFormula: r6(qForm), unidadFormula: uForm, ...aStock(c, qForm, uForm) });
  }
  if (csps.length) {
    const c = csps[0];
    const resto = total - ocupado;
    if (resto <= 1e-9) throw new ErrorFormula(`Los componentes ya ocupan ${r6(ocupado)} ${U.toLowerCase()} de ${total}: no queda espacio para ${c.insumo.nombre} (c.s.p.).`);
    lineas.splice(componentes.indexOf(c), 0, { insumoId: c.insumo.id, nombre: c.insumo.nombre, modo: 'CSP', esActivo: c.esActivo, cantidadFormula: r6(resto), unidadFormula: U, ...aStock(c, resto, U) });
  }
  return lineas;
}

/** Composición para la etiqueta: solo activos y su concentración, en mayúsculas («AZUFRE 2% + ÁCIDO SALICÍLICO 3%»). */
export function composicionEtiqueta(componentes: Array<{ nombre: string; modo: string; valor: number; unidad: string; esActivo: boolean }>, f: FormulaCalc): string {
  const pct = (c: { modo: string; valor: number; unidad: string }) =>
    c.modo === 'PORCENTAJE' ? c.valor : c.modo === 'CANTIDAD' && c.unidad === f.unidadTotal ? (c.valor / f.cantidadBase) * 100 : null;
  return componentes.filter((c) => c.esActivo)
    .map((c) => { const p = pct(c); return `${c.nombre.toUpperCase()}${p !== null ? ` ${Number(p.toFixed(3))}%` : ''}`; })
    .join(' + ');
}

/**
 * Precio en letras para la etiqueta (la muestra del cliente: «ABJ»). La clave son 10 letras distintas para 1 2 … 9 0.
 * S/ 20 con ABCDEFGHIJ → «BJ»; los céntimos, si los hay, van tras un punto. Clave inválida o sin precio → vacío.
 */
export function precioEnLetras(precio: number | null, clave: string): string {
  const k = clave.trim().toUpperCase();
  if (precio === null || !(precio > 0) || [...k].length !== 10 || new Set(k).size !== 10) return '';
  const letras = (n: string) => [...n].map((d) => [...k][(Number(d) + 9) % 10]).join('');
  const [soles, cent] = precio.toFixed(2).split('.');
  return letras(soles) + (cent === '00' ? '' : `.${letras(cent)}`);
}
