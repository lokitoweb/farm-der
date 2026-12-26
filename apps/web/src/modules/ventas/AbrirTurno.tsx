import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { Boton } from '@/ui/primitives';

interface CajaLibre { id: string; nombre: string; ocupadaPor: string | null }

/** Apertura de turno: qué caja se abre y con cuánto sencillo. Con una sola caja no hay nada que elegir. */
export function AbrirTurno({ onAbierto, disabled }: { onAbierto: () => unknown; disabled?: boolean }) {
  const [cajas, setCajas] = useState<CajaLibre[] | null>(null);
  const [caja, setCaja] = useState('');
  const [inicial, setInicial] = useState('0');
  const [error, setError] = useState<string | null>(null);
  const [abriendo, setAbriendo] = useState(false);
  const cargar = () => api<CajaLibre[]>('/caja/cajas').then((l) => {
    setCajas(l);
    // Con varias cajas la persona elige la suya; no se marca una al azar.
    setCaja((c) => (l.some((x) => x.id === c && !x.ocupadaPor) ? c : l.length === 1 && !l[0].ocupadaPor ? l[0].id : ''));
  }).catch((e: Error) => setError(e.message));
  useEffect(() => { if (!disabled) void cargar(); }, [disabled]);
  const abrir = async () => {
    setAbriendo(true); setError(null);
    try { await api('/caja/turno/abrir', { method: 'POST', body: { montoInicial: Number(inicial) || 0, cajaId: caja } }); await onAbierto(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir el turno.'); void cargar(); }
    finally { setAbriendo(false); }
  };
  const ocupadas = cajas !== null && cajas.length > 0 && cajas.every((c) => c.ocupadaPor);
  return (
    <form className="abrir-turno" onSubmit={(e) => { e.preventDefault(); if (caja && !abriendo) void abrir(); }}>
      <label className="field"><span className="field__label">Caja</span>
        <select className="field__input" value={caja} disabled={disabled || !cajas} onChange={(e) => setCaja(e.target.value)}>
          {!caja && <option value="">{cajas ? 'Elige tu caja' : 'Cargando…'}</option>}
          {cajas?.map((c) => <option key={c.id} value={c.id} disabled={!!c.ocupadaPor}>{c.nombre}{c.ocupadaPor ? ` · la tiene ${c.ocupadaPor}` : ''}</option>)}</select></label>
      <label className="field"><span className="field__label">Sencillo inicial (S/)</span>
        <input className="field__input t-right" type="number" min="0" step="0.1" value={inicial} onChange={(e) => setInicial(e.target.value)} /></label>
      <Boton type="submit" variant="primary" icono="check" disabled={disabled || abriendo || !caja}>Abrir turno</Boton>
      {ocupadas && <p className="field__ayuda">{cajas.map((c) => `${c.nombre} la tiene abierta ${c.ocupadaPor}`).join(' · ')}. Espera a que cierre su turno o pide al administrador otra caja (Agencias → Cajas y series).</p>}
      {error && <p className="form__error" role="alert">{error}</p>}
    </form>
  );
}
