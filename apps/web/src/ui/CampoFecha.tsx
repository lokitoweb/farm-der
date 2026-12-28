import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import { deIso, dmy, iso, Mes } from './Calendario';
import { useFlotante } from './useFlotante';

/** Alto del panel: si no entra ni debajo ni encima del campo, se corre lo justo para verse completo. */
const ALTO = 330;

/** "16122026", "16/12/2026" o "16-12-26" → "2026-12-16"; null si no es una fecha real. */
function leer(t: string): string | null {
  const m = t.trim().match(/^(\d{1,2})\D?(\d{1,2})\D?(\d{2}|\d{4})$/);
  if (!m) return null;
  const a = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(a, Number(m[2]) - 1, Number(m[1]));
  return d.getDate() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 ? iso(d) : null;
}

/**
 * Campo de fecha de escritorio (reemplaza al calendario del navegador): se escribe dd/mm/aaaa
 * (las barras se ponen solas) o se elige en el calendario (botón, Alt+↓ o F4). Valor en ISO, como <input type="date">.
 */
export function CampoFecha({ value, onChange, min, max, required, 'aria-label': ariaLabel }: {
  value: string; onChange: (v: string) => void; min?: string; max?: string; required?: boolean; 'aria-label'?: string;
}) {
  const [texto, setTexto] = useState<string | null>(null); // null = mostrar el valor
  const [abierto, setAbierto] = useState(false);
  const [mes, setMes] = useState(() => { const d = value ? deIso(value) : new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const { caja, capa, pos } = useFlotante(abierto, () => setAbierto(false), ALTO);

  const abrir = () => { const d = value ? deIso(value) : new Date(); setMes(new Date(d.getFullYear(), d.getMonth(), 1)); setAbierto(true); };
  const elegir = (s: string) => { onChange(s); setTexto(null); setAbierto(false); caja.current?.querySelector('input')?.focus(); };
  const confirmar = () => {
    if (texto === null) return;
    if (texto.trim() === '') onChange('');
    else { const v = leer(texto); if (v) onChange(v); }
    setTexto(null);
  };
  // Al escribir solo dígitos, las barras aparecen solas: 16 → 16/ → 16/12/ → 16/12/2026
  const escribir = (t: string) => {
    const dig = t.replace(/\D/g, '').slice(0, 8);
    setTexto(t.length < (texto ?? '').length ? t : dig.replace(/^(\d{2})(\d{0,2})?(\d{0,4})?.*$/, (_, d, m, a) => [d, m, a].filter((x) => x !== undefined && x !== '').join('/')) || dig);
  };
  const invalido = texto !== null && texto.trim() !== '' && !leer(texto);

  return (
    <div className="campofecha" ref={caja}>
      <input className={`field__input campofecha__input ${invalido ? 'is-invalido' : ''}`} inputMode="numeric" placeholder="dd/mm/aaaa"
        aria-label={ariaLabel} required={required} value={texto ?? (value ? dmy(value) : '')}
        onChange={(e) => escribir(e.target.value)} onBlur={confirmar}
        onKeyDown={(e) => {
          if (e.key === 'Enter') confirmar();
          else if (e.key === 'F4' || (e.altKey && e.key === 'ArrowDown')) { e.preventDefault(); abrir(); }
          else if (e.key === 'Escape' && abierto) { e.stopPropagation(); setAbierto(false); }
        }} />
      <button type="button" className="campofecha__boton" tabIndex={-1} aria-label="Abrir calendario" title="Calendario (F4)"
        onClick={() => (abierto ? setAbierto(false) : abrir())}><Icon name="calendar" size={15} /></button>
      {abierto && pos && createPortal(
        <div ref={capa} className={`campofecha__panel ${pos.arriba ? 'campofecha__panel--arriba' : ''}`} style={{ left: Math.min(pos.left, window.innerWidth - 290), top: pos.arriba ? Math.max(pos.top, ALTO + 8) : Math.max(8, Math.min(pos.top, window.innerHeight - ALTO - 8)) }} role="dialog" aria-label="Calendario">
          <Mes mes={mes} onMes={setMes} onElegir={elegir} min={min} max={max} clase={(s) => (s === value ? 'is-borde' : '')} />
          <div className="campofecha__pie">
            <button type="button" onClick={() => elegir(iso(new Date()))} disabled={(!!min && iso(new Date()) < min) || (!!max && iso(new Date()) > max)}>Hoy</button>
            {!required && value && <button type="button" onClick={() => elegir('')}>Borrar</button>}
          </div>
        </div>, document.body)}
    </div>
  );
}
