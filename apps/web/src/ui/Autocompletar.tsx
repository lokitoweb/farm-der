import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';

/**
 * Buscador con lista propia (reemplaza al <datalist> del navegador, que no se puede estilizar):
 * escribe para filtrar (sin tildes, por palabras, nombre o código), flechas para moverse, Enter elige,
 * Esc cierra. La lista se dibuja sobre todo (portal) para que un diálogo no la recorte.
 */
export interface OpcionAuto { id: string; texto: string; detalle?: string }

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const MAX = 60;

export function Autocompletar({ opciones, valor, onChange, placeholder, ariaLabel, vacio = 'Sin resultados' }: {
  opciones: OpcionAuto[]; valor: string; onChange: (id: string) => void; placeholder?: string; ariaLabel: string; vacio?: string;
}) {
  const elegido = opciones.find((o) => o.id === valor) ?? null;
  const [texto, setTexto] = useState<string | null>(null); // null = mostrar el elegido
  const [abierto, setAbierto] = useState(false);
  const [activo, setActivo] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; arriba: boolean } | null>(null);
  const caja = useRef<HTMLDivElement>(null), lista = useRef<HTMLUListElement>(null);

  const filtradas = useMemo(() => {
    const palabras = norm(texto ?? '').split(/\s+/).filter(Boolean);
    if (!palabras.length) return opciones.slice(0, MAX);
    const r: OpcionAuto[] = [];
    for (const o of opciones) {
      const h = norm(`${o.texto} ${o.detalle ?? ''}`);
      if (palabras.every((p) => h.includes(p))) { r.push(o); if (r.length >= MAX) break; }
    }
    return r;
  }, [opciones, texto]);

  // Posición fija junto al campo; se abre hacia arriba si abajo no hay espacio.
  const ubicar = () => {
    const r = caja.current?.getBoundingClientRect();
    if (!r) return;
    const abajo = window.innerHeight - r.bottom, arriba = abajo < 240 && r.top > abajo;
    setPos({ left: r.left, width: r.width, top: arriba ? r.top - 6 : r.bottom + 6, arriba });
  };
  useLayoutEffect(() => { if (abierto) ubicar(); }, [abierto]);
  useEffect(() => {
    if (!abierto) return;
    const mover = () => ubicar();
    const fuera = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!caja.current?.contains(t) && !lista.current?.contains(t)) cerrar();
    };
    window.addEventListener('scroll', mover, true); window.addEventListener('resize', mover);
    document.addEventListener('pointerdown', fuera);
    return () => { window.removeEventListener('scroll', mover, true); window.removeEventListener('resize', mover); document.removeEventListener('pointerdown', fuera); };
  });
  useEffect(() => { lista.current?.querySelector('.auto__op--activa')?.scrollIntoView({ block: 'nearest' }); }, [activo, abierto]);

  const cerrar = () => { setAbierto(false); setTexto(null); };
  const elegir = (o: OpcionAuto) => { onChange(o.id); cerrar(); };
  const tecla = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAbierto(true); setActivo((a) => Math.min(a + 1, filtradas.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActivo((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter' && abierto && filtradas[activo]) { e.preventDefault(); elegir(filtradas[activo]); }
    else if (e.key === 'Escape' && abierto) { e.stopPropagation(); cerrar(); }
  };

  return (
    <div className="auto" ref={caja}>
      <Icon name="search" size={15} />
      <input className="field__input auto__input" role="combobox" aria-label={ariaLabel} aria-expanded={abierto} aria-autocomplete="list"
        placeholder={placeholder} value={texto ?? (elegido ? elegido.texto : '')}
        onFocus={(e) => { setAbierto(true); setActivo(0); e.currentTarget.select(); }}
        onChange={(e) => { setTexto(e.target.value); setAbierto(true); setActivo(0); if (valor) onChange(''); }}
        onKeyDown={tecla} />
      {elegido?.detalle && texto === null && <span className="auto__codigo">{elegido.detalle}</span>}
      {valor && <button type="button" className="auto__limpiar" title="Quitar" onClick={() => { onChange(''); setTexto(''); }}><Icon name="close" size={13} /></button>}
      {abierto && pos && createPortal(
        <ul className={`auto__lista ${pos.arriba ? 'auto__lista--arriba' : ''}`} role="listbox" ref={lista}
          style={{ left: pos.left, top: pos.top, width: Math.max(pos.width, 280) }}>
          {filtradas.length === 0 ? <li className="auto__vacio">{vacio}</li> : filtradas.map((o, i) => (
            <li key={o.id} role="option" aria-selected={o.id === valor}
              className={`auto__op ${i === activo ? 'auto__op--activa' : ''} ${o.id === valor ? 'auto__op--elegida' : ''}`}
              onPointerDown={(e) => { e.preventDefault(); elegir(o); }} onPointerEnter={() => setActivo(i)}>
              <span className="auto__texto">{o.texto}</span>
              {o.detalle && <span className="auto__det">{o.detalle}</span>}
            </li>
          ))}
          {filtradas.length >= MAX && <li className="auto__vacio">Escribe más para afinar la búsqueda…</li>}
        </ul>, document.body)}
    </div>
  );
}
