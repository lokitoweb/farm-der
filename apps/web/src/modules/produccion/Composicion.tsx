import { useMemo } from 'react';
import { useApp } from '@/core/app-state';
import { Boton } from '@/ui/primitives';
import { Autocompletar, type OpcionAuto } from '@/ui/Autocompletar';
import type { Insumo } from '@/core/types';

/**
 * Preparación al paso, como la arma el Q.F.: base c.s.p. con su cantidad → 1 a 4 sustancias con su % → envase → precio.
 * Las listas salen de Maestros → Insumos por tipo (Envase, Base / vehículo; el resto son sustancias).
 */
export interface ComposicionForm {
  envaseId: string; sustancias: Array<{ insumoId: string; porcentaje: string }>; baseId: string; cantidad: string; unidad: 'G' | 'ML' | 'UNIDAD'; precio: string;
}
export const composicionVacia = (cantidad = ''): ComposicionForm => ({ envaseId: '', sustancias: [{ insumoId: '', porcentaje: '' }], baseId: '', cantidad, unidad: 'G', precio: '' });

const MAX_SUSTANCIAS = 4;
const aOpcion = (i: Insumo): OpcionAuto => ({ id: i.id, texto: i.nombre, detalle: i.codigo ?? '' });

export function useListasComposicion() {
  const { dataset } = useApp();
  return useMemo(() => {
    const activos = dataset.insumos.filter((i) => i.activo !== false);
    const envases = activos.filter((i) => i.tipo === 'ENVASE'), bases = activos.filter((i) => i.tipo === 'BASE');
    const sustancias = activos.filter((i) => i.tipo !== 'ENVASE' && i.tipo !== 'BASE' && i.tipo !== 'ROTULO');
    return { envases: envases.map(aOpcion), bases: bases.map(aOpcion), sustancias: sustancias.map(aOpcion), porId: (x: string) => activos.find((i) => i.id === x) ?? null };
  }, [dataset.insumos]);
}

/** Cuerpo para POST /preparaciones (composicion) o el mensaje de lo que falta. */
export function aCuerpo(f: ComposicionForm, l: ReturnType<typeof useListasComposicion>): { error: string } | { composicion: unknown } {
  if (!f.baseId) return { error: 'Elige la base.' };
  const sustancias = f.sustancias.filter((s) => s.insumoId || s.porcentaje.trim());
  if (!sustancias.length) return { error: 'Agrega al menos una sustancia.' };
  for (const s of sustancias) {
    if (!s.insumoId) return { error: 'Elige cada sustancia de la lista.' };
    if (!(Number(s.porcentaje) > 0)) return { error: `Indica el porcentaje de ${l.porId(s.insumoId)?.nombre ?? 'la sustancia'}.` };
  }
  if (!(Number(f.cantidad) > 0)) return { error: 'Indica la cantidad de la base.' };
  return { composicion: { envaseId: f.envaseId || null, sustancias: sustancias.map((s) => ({ insumoId: s.insumoId, porcentaje: Number(s.porcentaje) })),
    baseId: f.baseId, cantidad: Number(f.cantidad), unidad: f.unidad, precio: f.precio.trim() === '' ? null : Number(f.precio) } };
}

export function Composicion({ valor, onChange }: { valor: ComposicionForm; onChange: (v: ComposicionForm) => void }) {
  const l = useListasComposicion();
  const set = (p: Partial<ComposicionForm>) => onChange({ ...valor, ...p });
  const setSust = (i: number, p: Partial<ComposicionForm['sustancias'][number]>) => set({ sustancias: valor.sustancias.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  const elegirBase = (id: string) => {
    const b = l.porId(id);
    // El precio de la base se propone una vez; el Q.F. puede cambiarlo.
    set({ baseId: id, ...(b && valor.precio === '' && b.precioVenta ? { precio: String(b.precioVenta) } : {}) });
  };
  const base = l.porId(valor.baseId);
  const forma = base ? base.nombre.replace(/\s+c\.?\s?s\.?\s?p\.?\s*$/i, '').toUpperCase() : 'BASE';
  const activos = valor.sustancias.filter((s) => s.insumoId).map((s) => `${(l.porId(s.insumoId)?.nombre ?? '').toUpperCase()}${s.porcentaje ? ` ${s.porcentaje}%` : ''}`);
  const u = valor.unidad === 'UNIDAD' ? ' unid.' : valor.unidad.toLowerCase();
  // Una sustancia ya elegida no se ofrece otra vez en las demás filas.
  const libres = (propia: string) => l.sustancias.filter((o) => o.id === propia || !valor.sustancias.some((s) => s.insumoId === o.id));

  return (
    <div className="composicion">
      <div className="field"><span className="field__label">1 · Base y cantidad <small className="t-muted">(lo que sale en grande en la etiqueta)</small></span>
        <div className="form__fila">
          <Autocompletar opciones={l.bases} valor={valor.baseId} onChange={elegirBase} ariaLabel="Base" placeholder="Loción, crema, gel, champú…" vacio="Ninguna base coincide" />
          <input className="field__input composicion__pct" type="number" min="0" step="any" value={valor.cantidad} onChange={(e) => set({ cantidad: e.target.value })} placeholder="Cantidad" aria-label="Cantidad" />
          <select className="field__input composicion__pct" value={valor.unidad} onChange={(e) => set({ unidad: e.target.value as ComposicionForm['unidad'] })} aria-label="Unidad">
            <option value="G">g</option><option value="ML">ml</option><option value="UNIDAD">unid.</option></select>
        </div></div>

      <div className="field"><span className="field__label">2 · Sustancias y su porcentaje <small className="t-muted">(de 1 a {MAX_SUSTANCIAS})</small></span>
        {valor.sustancias.map((s, i) => (
          <div className="form__fila composicion__sustancia" key={i}>
            <Autocompletar opciones={libres(s.insumoId)} valor={s.insumoId} onChange={(id) => setSust(i, { insumoId: id })} ariaLabel={`Sustancia ${i + 1}`}
              placeholder="Busca la sustancia" vacio="Ninguna sustancia coincide" />
            <input className="field__input composicion__pct" type="number" min="0" max="99.99" step="any" value={s.porcentaje} onChange={(e) => setSust(i, { porcentaje: e.target.value })} placeholder="%" aria-label={`Porcentaje de la sustancia ${i + 1}`} />
            {valor.sustancias.length > 1 && <Boton size="sm" variant="ghost" icono="close" title="Quitar sustancia" onClick={() => set({ sustancias: valor.sustancias.filter((_, j) => j !== i) })}>Quitar</Boton>}
          </div>
        ))}
        {valor.sustancias.length < MAX_SUSTANCIAS && <Boton size="sm" variant="ghost" icono="plus" onClick={() => set({ sustancias: [...valor.sustancias, { insumoId: '', porcentaje: '' }] })}>Agregar sustancia</Boton>}
      </div>

      <div className="form__fila composicion__cierre">
        <div className="field"><span className="field__label">3 · Envase <small className="t-muted">(no sale en la etiqueta)</small></span>
          <Autocompletar opciones={l.envases} valor={valor.envaseId} onChange={(id) => set({ envaseId: id })} ariaLabel="Envase"
            placeholder="Tubo, frasco, pote…" vacio="Ningún envase coincide" /></div>
        <label className="field composicion__precio"><span className="field__label">4 · Precio (S/)</span>
          <input className="field__input" type="number" min="0" step="0.01" value={valor.precio} onFocus={(e) => e.currentTarget.select()} onChange={(e) => set({ precio: e.target.value })} placeholder="0.00" aria-label="Precio de la receta" /></label>
      </div>

      <div className="composicion__vista" aria-label="Así sale en la etiqueta">
        <strong>{forma} csp {valor.cantidad || '—'}{u}</strong>
        <span>{activos.join(' + ') || 'Sustancias…'}</span>
        <small>APLICACIÓN: {base?.viaAplicacion ?? 'USO EXTERNO'}</small>
      </div>
    </div>
  );
}
