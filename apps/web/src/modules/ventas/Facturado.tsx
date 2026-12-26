import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { money } from '@/core/format';
import { exportarExcel } from '@/core/exportar';
import { Boton, Insignia, Tarjeta } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';

interface Mes { mes: string; boletas: number; facturas: number; total: number; sinIgv: number; nBoletas: number; nFacturas: number; nNotas: number }
interface Acumulado { tope: number; alerta: number; nivel: 'SIN_TOPE' | 'NORMAL' | 'CERCA' | 'SUPERADO'; pruebas: boolean; meses: Mes[] }

const nombreMes = (m: string, anio = false) => { const t = new Date(`${m}-15T12:00:00`).toLocaleDateString('es-PE', { month: 'long', ...(anio ? { year: 'numeric' } : {}) }); return t[0].toUpperCase() + t.slice(1); };
const pct = (a: number, b: number) => Math.floor((a / b) * 100);

function Barra({ d }: { d: Acumulado }) {
  const p = pct(d.meses[0].total, d.tope);
  return <div className={`facturado__barra is-${d.nivel.toLowerCase()}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(p, 100)} aria-label="Avance hacia el tope del mes"><span style={{ width: `${Math.max(0, Math.min(p, 100))}%` }} /></div>;
}

/** Una línea en el punto de venta: cuánto va facturado en el mes. `clave` cambia con cada venta para volver a consultar. */
export function FacturadoPos({ clave }: { clave: unknown }) {
  const { puede } = useApp();
  const ve = puede('facturado.ver');
  const [d, setD] = useState<Acumulado | null>(null);
  useEffect(() => { if (ve) api<Acumulado>('/facturacion/acumulado').then(setD).catch(() => {}); }, [ve, clave]);
  if (!ve || !d) return null;
  const m = d.meses[0];
  return (
    <div className={`facturado-pos is-${d.nivel.toLowerCase()}`} title={`Boletas ${money(m.boletas)} · Facturas ${money(m.facturas)}`}>
      <span>Facturado en {nombreMes(m.mes).toLowerCase()}</span><b>{money(m.total)}</b>{d.tope > 0 && <span>de {money(d.tope)} · {pct(m.total, d.tope)} %</span>}
      {d.tope > 0 && <Barra d={d} />}
    </div>
  );
}

/** Cuadro de lo facturado en el mes (boletas, facturas y total) frente al tope de la empresa, con historial de 12 meses. */
export function Facturado({ clave }: { clave: unknown }) {
  const { puede } = useApp();
  const ve = puede('facturado.ver'), edita = puede('parametros.gestionar');
  const [d, setD] = useState<Acumulado | null>(null);
  const [vista, setVista] = useState<'' | 'historial' | 'tope'>('');
  const [f, setF] = useState({ tope: '', alerta: '' });
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const cargar = () => api<Acumulado>('/facturacion/acumulado').then(setD);
  useEffect(() => { if (ve) void cargar().catch(() => {}); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [ve, clave]);
  if (!ve || !d) return null;
  const m = d.meses[0], anio = m.mes.slice(0, 4);
  const valido = Number(f.tope) >= 0 && f.tope !== '' && Number(f.alerta) >= 1 && Number(f.alerta) <= 100;
  const guardar = async () => {
    setGuardando(true); setError(null);
    try {
      await api('/parametros/facturacion_tope_mensual', { method: 'PATCH', body: { valor: String(Number(f.tope)) } });
      await api('/parametros/facturacion_alerta', { method: 'PATCH', body: { valor: String(Number(f.alerta) / 100) } });
      await cargar(); setVista('');
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); } finally { setGuardando(false); }
  };
  return (
    <Tarjeta className="facturado">
      <div className="facturado__cab">
        <h3 className="card__title">Facturado en {nombreMes(m.mes).toLowerCase()}</h3>
        {d.nivel === 'SUPERADO' ? <Insignia tono="danger" punto>Tope superado</Insignia> : d.nivel === 'CERCA' ? <Insignia tono="warn" punto>Cerca del tope</Insignia> : null}
        {d.pruebas && <Insignia tono="info">Comprobantes de prueba</Insignia>}
        <div className="acciones-fila">
          <Boton size="sm" icono="chart" onClick={() => setVista('historial')}>Por mes</Boton>
          {edita && <Boton size="sm" icono="settings" onClick={() => { setF({ tope: String(d.tope || ''), alerta: String(Math.round(d.alerta * 100)) }); setError(null); setVista('tope'); }}>{d.tope ? 'Cambiar tope' : 'Poner tope'}</Boton>}
        </div>
      </div>
      <dl className="facturado__cifras">
        <div><dt>Boletas</dt><dd>{money(m.boletas)}</dd></div>
        <div><dt>Facturas</dt><dd>{money(m.facturas)}</dd></div>
        <div className="is-total"><dt>Total</dt><dd>{money(m.total)}</dd></div>
        {d.tope > 0 && <div><dt>{m.total > d.tope ? 'Pasado por' : 'Queda hasta el tope'}</dt><dd>{money(Math.abs(d.tope - m.total))}</dd></div>}
      </dl>
      {d.tope > 0 && <div className="facturado__avance"><Barra d={d} /><span>{pct(m.total, d.tope)} % de {money(d.tope)}</span></div>}

      <Dialogo abierto={vista === 'historial'} titulo="Facturado por mes" descripcion="Toda la empresa. Resta las notas de crédito y no cuenta lo anulado ni lo rechazado por SUNAT." onCerrar={() => setVista('')}
        acciones={<><Boton icono="download" onClick={() => exportarExcel('facturado-por-mes', d.meses.map((x) => ({ Mes: nombreMes(x.mes, true), Boletas: x.boletas, Facturas: x.facturas, Total: x.total, 'Total sin IGV': x.sinIgv, 'N.º boletas': x.nBoletas, 'N.º facturas': x.nFacturas, 'N.º notas de crédito': x.nNotas })))}>Excel</Boton>
          <Boton variant="primary" onClick={() => setVista('')}>Cerrar</Boton></>}>
        <div className="table-wrap table-wrap--densa"><table className="table">
          <thead><tr><th>Mes</th><th className="t-right">Boletas</th><th className="t-right">Facturas</th><th className="t-right">Total</th><th className="t-right">Sin IGV</th></tr></thead>
          <tbody>{d.meses.map((x) => <tr key={x.mes}><td>{nombreMes(x.mes, true)}</td><td className="t-right">{money(x.boletas)}</td><td className="t-right">{money(x.facturas)}</td>
            <td className="t-right"><b className={d.tope && x.total >= d.tope ? 't-neg' : ''}>{money(x.total)}</b></td><td className="t-right">{money(x.sinIgv)}</td></tr>)}</tbody>
          <tfoot><tr><td><b>En {anio}</b></td>{(['boletas', 'facturas', 'total', 'sinIgv'] as const).map((k) => <td key={k} className="t-right"><b>{money(d.meses.filter((x) => x.mes.startsWith(anio)).reduce((s, x) => s + x[k], 0))}</b></td>)}</tr></tfoot>
        </table></div>
      </Dialogo>

      <Dialogo abierto={vista === 'tope'} titulo="Tope de facturación del mes" descripcion="Suma boletas y facturas de todas las agencias, con IGV." onCerrar={() => setVista('')}
        acciones={<><Boton onClick={() => setVista('')}>Cancelar</Boton><Boton variant="primary" icono="check" disabled={guardando || !valido} onClick={() => void guardar()}>Guardar</Boton></>}>
        <div className="form form--compacto">
          {error && <p className="form__error" role="alert">{error}</p>}
          <div className="form__fila">
            <label className="field"><span className="field__label">Tope al mes (S/) · 0 = sin tope</span>
              <input className="field__input" type="number" min="0" step="100" value={f.tope} onChange={(e) => setF({ ...f, tope: e.target.value })} placeholder="0" /></label>
            <label className="field"><span className="field__label">Avisar al llegar al (%)</span>
              <input className="field__input" type="number" min="1" max="100" value={f.alerta} onChange={(e) => setF({ ...f, alerta: e.target.value })} /></label>
          </div>
          <p className="dialogo__nota">El monto depende de tu régimen: confírmalo con tu contador. El aviso no detiene las ventas ni la emisión de comprobantes.</p>
        </div>
      </Dialogo>
    </Tarjeta>
  );
}
