import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';

/** Primer campo editable de un contenedor (para poner el cursor ahí al abrir, como una ventana de escritorio). */
/** Esc con una lista desplegable abierta cierra solo la lista, no la ventana. */
const listaAbierta = (t: EventTarget) => { try { return !!(t instanceof Element && t.closest('select')?.matches(':open')); } catch { return false; } };

export const CAMPOS = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled]):not([readonly])';

/**
 * Ventana modal de escritorio: barra de título (se arrastra para moverla; doble clic o el botón la maximiza), cerrar con la X o Escape,
 * el cursor entra solo al primer campo y los botones quedan en la barra inferior.
 * Un clic en el fondo no la cierra, así no se pierde un formulario a medio llenar.
 */
export function Dialogo({ abierto, titulo, descripcion, children, onCerrar, acciones }: {
  abierto: boolean;
  titulo: string;
  descripcion?: string;
  children: ReactNode;
  onCerrar: () => void;
  acciones?: ReactNode;
}) {
  const ventana = useRef<HTMLDivElement>(null);
  const [desplazo, setDesplazo] = useState({ x: 0, y: 0 });
  const [maxima, setMaxima] = useState(false);

  useEffect(() => {
    if (!abierto) return;
    setDesplazo({ x: 0, y: 0 }); setMaxima(false);
    // Si el contenido ya enfocó algo (autoFocus), se respeta.
    const t = setTimeout(() => {
      const v = ventana.current;
      // Sin campos, el teclado queda en la ventana: así Escape la cierra.
      if (v && !v.contains(document.activeElement)) (v.querySelector<HTMLElement>(`.dialogo__cuerpo :is(${CAMPOS})`) ?? v.parentElement)?.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [abierto]);

  if (!abierto) return null;

  const arrastrar = (e: React.PointerEvent) => {
    if (e.button !== 0 || maxima || (e.target as HTMLElement).closest('button') || window.innerWidth < 640) return;
    const x0 = e.clientX - desplazo.x, y0 = e.clientY - desplazo.y;
    const mover = (m: PointerEvent) => setDesplazo({ x: m.clientX - x0, y: Math.max(m.clientY - y0, -window.innerHeight / 2 + 40) });
    const soltar = () => { window.removeEventListener('pointermove', mover); window.removeEventListener('pointerup', soltar); };
    window.addEventListener('pointermove', mover); window.addEventListener('pointerup', soltar);
  };

  // Sobre el body: ninguna tarjeta, animación o tabla con capa propia puede taparla ni recortarla.
  return createPortal(
    <div
      className="dialogo__fondo"
      role="dialog"
      aria-modal="true"
      aria-label={titulo}
      onKeyDown={(e) => { if (e.key === 'Escape' && !listaAbierta(e.target)) onCerrar(); }}
      tabIndex={-1}
    >
      <div className={`dialogo ${maxima ? 'dialogo--max' : ''}`} ref={ventana} style={!maxima && (desplazo.x || desplazo.y) ? { transform: `translate(${desplazo.x}px, ${desplazo.y}px)` } : undefined}>
        <header className="dialogo__head" onPointerDown={arrastrar} onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('button')) { setMaxima((m) => !m); setDesplazo({ x: 0, y: 0 }); } }}>
          <span className="dialogo__icono" aria-hidden><Icon name="panel" size={14} /></span>
          <h2 className="dialogo__titulo">{titulo}</h2>
          <button type="button" className="dialogo__ctrl" onClick={() => { setMaxima((m) => !m); setDesplazo({ x: 0, y: 0 }); }}
            aria-label={maxima ? 'Restaurar' : 'Maximizar'} title={maxima ? 'Restaurar' : 'Maximizar'}>
            <i className={maxima ? 'dialogo__restaurar' : 'dialogo__maximizar'} aria-hidden />
          </button>
          <button type="button" className="dialogo__cerrar" onClick={onCerrar} aria-label="Cerrar" title="Cerrar (Esc)">
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="dialogo__cuerpo">
          {descripcion && <p className="dialogo__desc">{descripcion}</p>}
          {children}
        </div>
        {acciones && <footer className="dialogo__pie">{acciones}</footer>}
      </div>
    </div>,
    document.body,
  );
}
