import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import { useFlotante } from './useFlotante';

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

  const cerrar = () => { setAbierto(false); setTexto(null); };
  const { caja, capa: lista, pos } = useFlotante<HTMLUListElement>(abierto, cerrar);

  const filtradas = useMemo(() => {
    const palabras = norm(texto ?? '').split(/\s+/).filter(Boolean);
    if (!palabras.length) return opciones.slice(0, MAX);
    // Primero la coincidencia exacta, luego las que empiezan igual y después el resto: Enter elige la primera.
    const buscado = palabras.join(' '), grupos: OpcionAuto[][] = [[], [], []];
    for (const o of opciones) {
      const t = norm(o.texto).trim();
      if (!palabras.every((p) => `${t} ${norm(o.detalle ?? '')}`.includes(p))) continue;
      grupos[t === buscado || norm(o.detalle ?? '') === buscado ? 0 : t.startsWith(buscado) ? 1 : 2].push(o);
    }
    return grupos.flat().slice(0, MAX);
  }, [opciones, texto]);

  useEffect(() => { lista.current?.querySelector('.auto__op--activa')?.scrollIntoView({ block: 'nearest' }); }, [activo, abierto]);


  const elegir = (o: OpcionAuto) => { onChange(o.id); cerrar(); };
  const tecla = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAbierto(true); setActivo((a) => Math.min(a + 1, filtradas.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActivo((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter' && abierto && activo >= 0 && filtradas[activo]) { e.preventDefault(); elegir(filtradas[activo]); }
    else if (e.key === 'Enter' || e.key === 'Tab') cerrar();
    else if (e.key === 'Escape' && abierto) { e.stopPropagation(); cerrar(); }
  };

  return (
    <div className="auto" ref={caja}>
      <Icon name="search" size={15} />
      <input className="field__input auto__input" role="combobox" aria-label={ariaLabel} aria-expanded={abierto} aria-autocomplete="list"
        placeholder={placeholder} value={texto ?? (elegido ? elegido.texto : '')}
        onFocus={(e) => { setAbierto(true); setActivo(-1); e.currentTarget.select(); }}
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
