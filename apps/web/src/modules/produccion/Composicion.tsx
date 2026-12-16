import { useMemo } from 'react';
import { useApp } from '@/core/app-state';
import { Boton } from '@/ui/primitives';
import type { Insumo } from '@/core/types';

/**
 * Preparación al paso, como la arma el Q.F.: envase → 1 a 4 sustancias con su % → base c.s.p. con cantidad y precio.
 * Las listas salen de Maestros → Insumos por tipo (Envase, Base / vehículo; el resto son sustancias).
 */
export interface ComposicionForm {
  envase: string; sustancias: Array<{ insumo: string; porcentaje: string }>; base: string; cantidad: string; unidad: 'G' | 'ML' | 'UNIDAD'; precio: string;
}
export const composicionVacia = (cantidad = ''): ComposicionForm => ({ envase: '', sustancias: [{ insumo: '', porcentaje: '' }], base: '', cantidad, unidad: 'G', precio: '' });

const etiqueta = (i: Insumo) => `${i.nombre} [${i.codigo ?? ''}]`;
const MAX_SUSTANCIAS = 4;

export function useListasComposicion() {
  const { dataset } = useApp();
  return useMemo(() => {
    const activos = dataset.insumos.filter((i) => i.activo !== false);
    const porTipo = (f: (i: Insumo) => boolean) => activos.filter(f);
    const envases = porTipo((i) => i.tipo === 'ENVASE'), bases = porTipo((i) => i.tipo === 'BASE');
    const sustancias = porTipo((i) => i.tipo !== 'ENVASE' && i.tipo !== 'BASE' && i.tipo !== 'ROTULO');
    const id = (lista: Insumo[], texto: string) => lista.find((i) => etiqueta(i) === texto.trim())?.id ?? null;
    return { envases, bases, sustancias, id, porId: (x: string | null) => activos.find((i) => i.id === x) ?? null };
  }, [dataset.insumos]);
}

/** Cuerpo para POST /preparaciones (composicion) o el mensaje de lo que falta. */
export function aCuerpo(f: ComposicionForm, l: ReturnType<typeof useListasComposicion>): { error: string } | { composicion: unknown } {
  const baseId = l.id(l.bases, f.base);
  if (!baseId) return { error: 'Elige la base de la lista.' };
  const envaseId = f.envase.trim() ? l.id(l.envases, f.envase) : null;
  if (f.envase.trim() && !envaseId) return { error: 'Elige el envase de la lista (o déjalo vacío).' };
  const sustancias = f.sustancias.filter((s) => s.insumo.trim() || s.porcentaje.trim());
  if (!sustancias.length) return { error: 'Agrega al menos una sustancia.' };
  const lineas = [];
  for (const s of sustancias) {
    const insumoId = l.id(l.sustancias, s.insumo);
    if (!insumoId) return { error: `Elige «${s.insumo || 'la sustancia'}» de la lista.` };
    if (!(Number(s.porcentaje) > 0)) return { error: `Indica el porcentaje de ${s.insumo}.` };
    lineas.push({ insumoId, porcentaje: Number(s.porcentaje) });
  }
  if (!(Number(f.cantidad) > 0)) return { error: 'Indica la cantidad de la base.' };
  return { composicion: { envaseId, sustancias: lineas, baseId, cantidad: Number(f.cantidad), unidad: f.unidad, precio: f.precio.trim() === '' ? null : Number(f.precio) } };
}

export function Composicion({ valor, onChange }: { valor: ComposicionForm; onChange: (v: ComposicionForm) => void }) {
  const l = useListasComposicion();
  const set = (p: Partial<ComposicionForm>) => onChange({ ...valor, ...p });
  const setSust = (i: number, p: Partial<ComposicionForm['sustancias'][number]>) => set({ sustancias: valor.sustancias.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  const elegirBase = (texto: string) => {
    const b = l.porId(l.id(l.bases, texto));
    // El precio de la base se propone una vez; el Q.F. puede cambiarlo.
    set({ base: texto, ...(b && valor.precio === '' && b.precioVenta ? { precio: String(b.precioVenta) } : {}) });
  };
  const base = l.porId(l.id(l.bases, valor.base));
  const forma = base ? base.nombre.replace(/\s+c\.?\s?s\.?\s?p\.?\s*$/i, '').toUpperCase() : 'BASE';
  const activos = valor.sustancias.filter((s) => s.insumo.trim()).map((s) => `${(l.porId(l.id(l.sustancias, s.insumo))?.nombre ?? s.insumo).toUpperCase()}${s.porcentaje ? ` ${s.porcentaje}%` : ''}`);
  const u = valor.unidad === 'UNIDAD' ? ' unid.' : valor.unidad.toLowerCase();

  return (
    <div className="composicion">
      <datalist id="dl-envases">{l.envases.map((i) => <option key={i.id} value={etiqueta(i)} />)}</datalist>
      <datalist id="dl-sustancias">{l.sustancias.map((i) => <option key={i.id} value={etiqueta(i)} />)}</datalist>
      <datalist id="dl-bases">{l.bases.map((i) => <option key={i.id} value={etiqueta(i)} />)}</datalist>

      <label className="field"><span className="field__label">1 · Envase <small className="t-muted">(no sale en la etiqueta)</small></span>
        <input className="field__input" list="dl-envases" value={valor.envase} onChange={(e) => set({ envase: e.target.value })} placeholder="Tubo, frasco, pote… (opcional)" /></label>

      <div className="field"><span className="field__label">2 · Sustancias y su porcentaje <small className="t-muted">(de 1 a {MAX_SUSTANCIAS})</small></span>
        {valor.sustancias.map((s, i) => (
          <div className="form__fila composicion__sustancia" key={i}>
            <input className="field__input" list="dl-sustancias" value={s.insumo} onChange={(e) => setSust(i, { insumo: e.target.value })} placeholder="Escribe para buscar la sustancia" aria-label={`Sustancia ${i + 1}`} />
            <input className="field__input composicion__pct" type="number" min="0" max="99.99" step="any" value={s.porcentaje} onChange={(e) => setSust(i, { porcentaje: e.target.value })} placeholder="%" aria-label={`Porcentaje de la sustancia ${i + 1}`} />
            {valor.sustancias.length > 1 && <Boton size="sm" variant="ghost" icono="close" title="Quitar sustancia" onClick={() => set({ sustancias: valor.sustancias.filter((_, j) => j !== i) })}>Quitar</Boton>}
          </div>
        ))}
        {valor.sustancias.length < MAX_SUSTANCIAS && <Boton size="sm" variant="ghost" icono="plus" onClick={() => set({ sustancias: [...valor.sustancias, { insumo: '', porcentaje: '' }] })}>Agregar sustancia</Boton>}
      </div>

      <div className="field"><span className="field__label">3 · Base c.s.p. <small className="t-muted">(cierra la preparación)</small></span>
        <div className="form__fila">
          <input className="field__input" list="dl-bases" value={valor.base} onChange={(e) => elegirBase(e.target.value)} placeholder="Crema, loción, gel…" aria-label="Base" />
          <input className="field__input composicion__pct" type="number" min="0" step="any" value={valor.cantidad} onChange={(e) => set({ cantidad: e.target.value })} placeholder="Cantidad" aria-label="Cantidad" />
          <select className="field__input composicion__pct" value={valor.unidad} onChange={(e) => set({ unidad: e.target.value as ComposicionForm['unidad'] })} aria-label="Unidad">
            <option value="G">g</option><option value="ML">ml</option><option value="UNIDAD">unid.</option></select>
          <input className="field__input composicion__pct" type="number" min="0" step="0.01" value={valor.precio} onChange={(e) => set({ precio: e.target.value })} placeholder="S/ precio" aria-label="Precio de la preparación" />
        </div>
        {base && !base.precioVenta && valor.precio === '' && <span className="field__ayuda">Esta base no tiene precio en Insumos: escríbelo aquí o cóbralo en el punto de venta.</span>}
      </div>

      <div className="composicion__vista" aria-label="Así sale en la etiqueta">
        <strong>{forma} csp {valor.cantidad || '—'}{u}</strong>
        <span>{activos.join(' + ') || 'Sustancias…'}</span>
        <small>APLICACIÓN: {base?.viaAplicacion ?? 'USO EXTERNO'}</small>
      </div>
    </div>
  );
}
