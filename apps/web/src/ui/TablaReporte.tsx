import { Paginador, filtrarTexto, usePaginado } from './Paginador';
import { Buscador } from './primitives';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { money, moneyUnit, num2, pct } from '@/core/format';
import { Insignia } from './primitives';
import { Icon, type NombreIcono } from './icons';

/** Botón de una fila (Anular, Ajustar precio…): no abre la edición. visible decide si aplica a esa fila. */
export interface AccionFila { etiqueta: string | ((f: Fila) => string); icono: NombreIcono | ((f: Fila) => NombreIcono); onClick: (f: Fila) => void; visible?: (f: Fila) => boolean; peligro?: boolean | ((f: Fila) => boolean) }
const valorDe = <T,>(v: T | ((f: Fila) => T), f: Fila): T => (typeof v === 'function' ? (v as (f: Fila) => T)(f) : v);

/** secundaria: dato de consulta que se oculta cuando la tabla no tiene ancho para todo (sigue en la ficha y en el Excel). */
export interface ColRep { key: string; label: string; tipo?: 'dinero' | 'dinero4' | 'pct' | 'num' | 'texto' | 'fecha' | 'semaforo'; secundaria?: boolean }
const NUMERICAS = ['dinero', 'dinero4', 'pct', 'num'];
type Fila = Record<string, unknown>;

const SEMAFORO: Record<string, { tono: 'ok' | 'warn' | 'danger'; txt: string }> = {
  verde: { tono: 'ok', txt: 'En objetivo' }, ambar: { tono: 'warn', txt: 'Cerca' }, rojo: { tono: 'danger', txt: 'Bajo objetivo' },
};

export function formatear(v: unknown, tipo?: ColRep['tipo'], fila?: Fila): React.ReactNode {
  if (v === null || v === undefined || v === '') return <span className="t-muted">—</span>;
  if (typeof v === 'boolean') return <Insignia tono={v ? 'ok' : 'neutral'} punto>{v ? 'Sí' : 'No'}</Insignia>;
  // Un texto en una columna numérica («Sin costo») se muestra tal cual.
  if (typeof v === 'string' && tipo && NUMERICAS.includes(tipo) && !Number.isFinite(Number(v))) return <span className="t-muted">{v}</span>;
  // Filas de reporte que traen su propio formato (G-01, G-09); un campo «tipo» de negocio (tipo de insumo) no cuenta.
  const t = (tipo === 'dinero' && ['dinero', 'pct', 'num'].includes(String(fila?.tipo))) ? fila!.tipo as ColRep['tipo'] : tipo;
  if (t === 'dinero') return money(v as number);
  if (t === 'dinero4') return moneyUnit(v as number);
  if (t === 'pct') return pct(v as number);
  if (t === 'num') return Number.isInteger(v) ? (v as number).toLocaleString('es-PE') : num2(v as number);
  // Fecha como en Perú (25/11/2026), con la hora si la trae; en una sola línea.
  if (t === 'fecha') {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(String(v));
    return <span className="t-nowrap">{m ? `${m[3]}/${m[2]}/${m[1]}${m[4] ? ` ${m[4]}` : ''}` : String(v)}</span>;
  }
  if (t === 'semaforo') { const s = SEMAFORO[String(v)]; return s ? <Insignia tono={s.tono} punto>{s.txt}</Insignia> : String(v); }
  return String(v);
}

/**
 * Acciones de una fila en un solo botón «⋯» (como el menú contextual de un programa de escritorio):
 * se abre con clic, Enter o flecha abajo; flechas para moverse, Enter elige, Esc o clic fuera cierra.
 */
function MenuFila({ opciones, nombre }: { opciones: Array<{ etiqueta: string; icono: NombreIcono; peligro: boolean; hacer: () => void }>; nombre: string }) {
  const [pos, setPos] = useState<{ top: number; left: number; arriba: boolean } | null>(null);
  const boton = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const cerrar = (volver = true) => { setPos(null); if (volver) boton.current?.focus(); };
  const abrir = () => {
    const r = boton.current!.getBoundingClientRect();
    const alto = opciones.length * 34 + 12, arriba = window.innerHeight - r.bottom < alto + 40;
    setPos({ top: arriba ? r.top - 4 : r.bottom + 4, left: r.right, arriba });
  };
  useEffect(() => {
    if (!pos) return;
    menu.current?.querySelector<HTMLElement>('button')?.focus();
    const fuera = (e: PointerEvent) => { if (!menu.current?.contains(e.target as Node) && !boton.current?.contains(e.target as Node)) cerrar(false); };
    const mover = () => cerrar(false);
    document.addEventListener('pointerdown', fuera); window.addEventListener('scroll', mover, true); window.addEventListener('resize', mover);
    return () => { document.removeEventListener('pointerdown', fuera); window.removeEventListener('scroll', mover, true); window.removeEventListener('resize', mover); };
  }, [pos]);
  const teclas = (e: React.KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('button') ?? [])], i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); items[e.key === 'Home' ? 0 : items.length - 1]?.focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); cerrar(); }
  };
  return (
    <>
      <button ref={boton} type="button" className={`btn-icono menu-fila__boton ${pos ? 'is-abierto' : ''}`} title="Acciones" aria-label={`Acciones de ${nombre}`}
        aria-haspopup="menu" aria-expanded={!!pos}
        onClick={(e) => { e.stopPropagation(); if (pos) cerrar(); else abrir(); }}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' && !pos) { e.preventDefault(); e.stopPropagation(); abrir(); } }}>
        <Icon name="more" size={18} />
      </button>
      {pos && createPortal(
        <div ref={menu} className={`menu-fila ${pos.arriba ? 'menu-fila--arriba' : ''}`} role="menu" aria-label={`Acciones de ${nombre}`}
          style={{ top: pos.top, left: pos.left }} onKeyDown={teclas} onClick={(e) => e.stopPropagation()}>
          {opciones.map((o) => (
            <button key={o.etiqueta} type="button" role="menuitem" className={o.peligro ? 'is-peligro' : ''} onClick={() => { cerrar(false); o.hacer(); }}>
              <Icon name={o.icono} size={15} />{o.etiqueta}
            </button>
          ))}
        </div>, document.body)}
    </>
  );
}

/** Tabla de reporte: columnas tipadas, orden por clic, buscador, paginación y totales de columnas de dinero. */
export function TablaReporte({ columnas, filas, onFila, onEliminar, acciones = [], totales = true, buscador = true, compacta = false }: { columnas: ColRep[]; filas: Fila[]; onFila?: (f: Fila) => void; acciones?: AccionFila[];
  /** false cuando la pantalla ya tiene su propio buscador (maestros): uno solo, no dos. */
  buscador?: boolean;
  /** Maestros: celdas ajustadas, encabezados en dos líneas y columnas secundarias que ceden cuando falta ancho. */
  compacta?: boolean;
  /** Fila Total de las columnas de dinero (reportes). En un maestro no tiene sentido: sumaría precios de productos distintos. */
  totales?: boolean;
  /** Si existe, cada fila muestra un botón de eliminar (no abre la edición). */
  onEliminar?: (f: Fila) => void }) {
  const [orden, setOrden] = useState<{ key: string; asc: boolean } | null>(null);
  const [texto, setTexto] = useState('');
  const ordenadas = useMemo(() => {
    const base = filtrarTexto(filas, texto);
    if (!orden) return base;
    return [...base].sort((a, b) => {
      const x = a[orden.key], y = b[orden.key];
      const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), 'es');
      return orden.asc ? r : -r;
    });
  }, [filas, orden, texto]);
  const pag = usePaginado(ordenadas, 50);
  // Compacta: si con todas las columnas la tabla no cabe, ceden las secundarias (exacto, sin barra lateral). Se mide tras cada dibujo y al cambiar el ancho.
  const marco = useRef<HTMLDivElement>(null);
  const medir = () => { const el = marco.current; if (!el || !compacta) return; el.classList.remove('is-cede'); el.classList.toggle('is-cede', el.scrollWidth > el.clientWidth + 1); };
  useEffect(medir);
  useEffect(() => { if (!compacta || !marco.current) return; const ro = new ResizeObserver(medir); ro.observe(marco.current); return () => ro.disconnect(); }, [compacta]);
  // El total sigue a la búsqueda: suma lo que se ve, no todo el reporte.
  // Una fila con formato propio (campo «tipo» dinero/pct/num, G-01) no se suma; un campo «tipo» de negocio sí.
  const propio = (f: Fila) => ['dinero', 'pct', 'num'].includes(String(f.tipo));
  const sumables = !totales ? [] : columnas.filter((c) => (c.tipo === 'dinero' || c.tipo === 'num') && ordenadas.length > 1
    && ordenadas.every((f) => (typeof f[c.key] === 'number' || f[c.key] === null) && !propio(f)) && ordenadas.some((f) => typeof f[c.key] === 'number'));
  const suma = (c: ColRep) => ordenadas.reduce((s, f) => s + (Number(f[c.key]) || 0), 0);

  return (
    <>
    {buscador && filas.length > 10 && <div className="tabla__barra"><Buscador valor={texto} onChange={setTexto} placeholder="Buscar en el reporte…" /><span className="t-muted">{ordenadas.length} filas</span></div>}
    <div ref={marco} className={`table-wrap ${compacta ? 'table-wrap--maestro' : ''}`}>
      <table className={`table ${compacta ? 'table--maestro' : ''}`}>
        <thead>
          <tr>{columnas.map((c) => {
            const der = NUMERICAS.includes(c.tipo ?? '');
            const activo = orden?.key === c.key;
            return (
              <th key={c.key} className={`${der ? 't-right' : ''} ${c.secundaria ? 'col-sec' : ''}`} aria-sort={activo ? (orden!.asc ? 'ascending' : 'descending') : 'none'}>
                <button className="th-orden" onClick={() => setOrden({ key: c.key, asc: activo ? !orden!.asc : false })}>
                  {c.label}{activo ? (orden!.asc ? ' ↑' : ' ↓') : ''}
                </button>
              </th>);
          })}{(onEliminar || acciones.length > 0) && <th className="t-right"><span className="sr-only">Acciones</span></th>}</tr>
        </thead>
        <tbody>
          {pag.visibles.map((f, i) => (
            <tr key={i} className={onFila ? 'is-clickable' : ''} onClick={onFila ? () => onFila(f) : undefined}>
              {columnas.map((c) => (
                <td key={c.key} className={`${c.secundaria ? 'col-sec' : ''} ${c.key === 'nombre' ? 'col-nombre' : c.key === 'codigo' ? 't-nowrap' : ''} ${NUMERICAS.includes(c.tipo ?? '') ? 't-right t-nowrap' : ''} ${c.tipo === 'pct' && typeof f[c.key] === 'number' && (f[c.key] as number) < 0 ? 't-neg' : ''}`}>
                  {formatear(f[c.key], c.tipo, f)}
                </td>))}
              {(onEliminar || acciones.length > 0) && (
                <td className="t-right t-acciones">
                  {(() => {
                    // Una sola acción va como botón; dos o más se agrupan en el menú «⋯» para no ensanchar la tabla.
                    const nombre = String(f[columnas[1]?.key] ?? f[columnas[0]?.key] ?? '');
                    const opciones = [
                      ...acciones.filter((a) => !a.visible || a.visible(f)).map((a) => ({ etiqueta: valorDe(a.etiqueta, f), icono: valorDe(a.icono, f), peligro: valorDe(a.peligro ?? false, f), hacer: () => a.onClick(f) })),
                      ...(onEliminar ? [{ etiqueta: 'Eliminar', icono: 'trash' as NombreIcono, peligro: true, hacer: () => onEliminar(f) }] : []),
                    ];
                    if (opciones.length > 1) return <MenuFila opciones={opciones} nombre={nombre} />;
                    return opciones.map((o) => (
                      <button key={o.etiqueta} type="button" className={`btn-icono ${o.peligro ? 'btn-icono--peligro' : ''}`} title={o.etiqueta}
                        aria-label={`${o.etiqueta} ${nombre}`} onClick={(e) => { e.stopPropagation(); o.hacer(); }}><Icon name={o.icono} size={16} /></button>));
                  })()}
                </td>)}
            </tr>
          ))}
        </tbody>
        {sumables.length > 0 && (
          <tfoot><tr>{columnas.map((c, i) => (
            <td key={c.key} className={sumables.includes(c) ? 't-right' : ''}>
              {i === 0 ? <strong>TOTAL GENERAL</strong> : sumables.includes(c) ? <strong>{c.tipo === 'num' ? formatear(suma(c), 'num') : money(suma(c))}</strong> : null}
            </td>))}</tr></tfoot>
        )}
      </table>
    </div>
    <Paginador {...pag} />
    </>
  );
}
