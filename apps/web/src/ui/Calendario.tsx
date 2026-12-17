import { Icon } from './icons';

/** Fechas en ISO (AAAA-MM-DD), sin zonas horarias. */
export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const deIso = (s: string) => { const [a, m, d] = s.split('-').map(Number); return new Date(a, m - 1, d); };
export const dmy = (s: string) => s.split('-').reverse().join('/');
export const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

/**
 * Un mes (lunes a domingo, días vecinos atenuados) con flechas de mes. Lo usan el selector de rangos
 * y el campo de fecha; cada uno decide qué clase lleva cada día y qué pasa al elegirlo.
 */
export function Mes({ mes, onMes, onElegir, clase, min, max }: {
  mes: Date; onMes: (d: Date) => void; onElegir: (s: string) => void;
  clase: (s: string) => string; min?: string; max?: string;
}) {
  const inicio = new Date(mes.getFullYear(), mes.getMonth(), 1 - ((mes.getDay() + 6) % 7));
  const dias = Array.from({ length: 42 }, (_, i) => new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate() + i));
  const hoy = iso(new Date());
  return (
    <>
      <div className="fechas__mes">
        <button type="button" aria-label="Mes anterior" onClick={() => onMes(new Date(mes.getFullYear(), mes.getMonth() - 1, 1))}><Icon name="chevron" size={16} /></button>
        <b>{MESES[mes.getMonth()]} de {mes.getFullYear()}</b>
        <button type="button" aria-label="Mes siguiente" onClick={() => onMes(new Date(mes.getFullYear(), mes.getMonth() + 1, 1))}><Icon name="chevron" size={16} /></button>
      </div>
      <div className="fechas__grilla">
        {['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((d) => <span key={d} className="fechas__dsem">{d}</span>)}
        {dias.map((d) => {
          const s = iso(d);
          const c = [d.getMonth() !== mes.getMonth() && 'is-fuera', s === hoy && 'is-hoy', clase(s)].filter(Boolean).join(' ');
          return <button key={s} type="button" className={c} disabled={(!!min && s < min) || (!!max && s > max)} onClick={() => onElegir(s)}>{d.getDate()}</button>;
        })}
      </div>
    </>
  );
}
