import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { money } from '@/core/format';
import { exportarExcel } from '@/core/exportar';
import { Boton, Insignia, Kpi } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';

interface Mes { mes: string; boletas: number; facturas: number; total: number; sinIgv: number; nBoletas: number; nFacturas: number; nNotas: number }
type Nivel = 'SIN_TOPE' | 'NORMAL' | 'CERCA' | 'SUPERADO';
interface Acumulado { regimen: string; tope: number; alerta: number; nivel: Nivel; pruebas: boolean; meses: Mes[]; anual: { anio: number; tope: number; total: number; nivel: Nivel } }
/** Límites oficiales por régimen (gob.pe/280, revisado el 26/12/2026). Son la propuesta: los montos se pueden cambiar. 1 700 UIT = S/ 9 350 000 con la UIT 2026 de S/ 5 500. */
const REGIMENES: Record<string, { nombre: string; mes: number; anio: number; nota: string }> = {
  SIN_DEFINIR: { nombre: 'Sin definir', mes: 0, anio: 0, nota: 'Elige el que figura en la Ficha RUC.' },
  NRUS: { nombre: 'Nuevo RUS', mes: 8000, anio: 96000, nota: 'Hasta S/ 8,000 al mes o S/ 96,000 al año. Solo personas naturales y no permite emitir facturas.' },
  RER: { nombre: 'Régimen Especial (RER)', mes: 0, anio: 525000, nota: 'Hasta S/ 525,000 al año, sin IGV. No tiene tope mensual.' },
  RMT: { nombre: 'Régimen MYPE Tributario', mes: 0, anio: 9350000, nota: 'Hasta 1,700 UIT al año, sin IGV. La UIT cambia cada año. No tiene tope mensual.' },
  GENERAL: { nombre: 'Régimen General', mes: 0, anio: 0, nota: 'Sin límite de ingresos.' },
};

const nombreMes = (m: string, anio = false) => { const t = new Date(`${m}-15T12:00:00`).toLocaleDateString('es-PE', { month: 'long', ...(anio ? { year: 'numeric' } : {}) }); return t[0].toUpperCase() + t.slice(1); };
const pct = (a: number, b: number) => Math.floor((a / b) * 100);

function Barra({ total, tope, nivel, de = 'mes' }: { total: number; tope: number; nivel: Nivel; de?: string }) {
  const p = pct(total, tope);
  return <div className={`facturado__barra is-${nivel.toLowerCase()}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, Math.min(p, 100))} aria-label={`Avance hacia el tope del ${de}`}><span style={{ width: `${Math.max(0, Math.min(p, 100))}%` }} /></div>;
}

const emitidas = (n: number) => `${n} ${n === 1 ? 'emitida' : 'emitidas'}`;
function KpiTope({ label, total, tope, nivel, de }: { label: string; total: number; tope: number; nivel: Nivel; de: string }) {
  return (
    <Kpi className={`is-${nivel.toLowerCase()}`} label={label} valor={money(tope)} icono="chart" nota={`${pct(total, tope)} % · ${total > tope ? 'pasado por' : 'quedan'} ${money(Math.abs(tope - total))}`}>
      <Barra total={total} tope={tope} nivel={nivel} de={de} />
    </Kpi>
  );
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
      <span>Facturado en {nombreMes(m.mes).toLowerCase()}</span><b>{money(m.total)}</b>{d.tope > 0 && <small>{pct(m.total, d.tope)} % del tope de {money(d.tope)}</small>}
      {d.tope > 0 && <Barra total={m.total} tope={d.tope} nivel={d.nivel} />}
    </div>
  );
}

/** Cuadro de lo facturado en el mes (boletas, facturas y total) frente al tope de la empresa, con historial de 12 meses. */
export function Facturado({ clave }: { clave: unknown }) {
  const { puede } = useApp();
  const ve = puede('facturado.ver'), edita = puede('parametros.gestionar');
  const [d, setD] = useState<Acumulado | null>(null);
  const [vista, setVista] = useState<'' | 'historial' | 'tope'>('');
  const [f, setF] = useState({ regimen: '', tope: '', anual: '', alerta: '' });
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const cargar = () => api<Acumulado>('/facturacion/acumulado').then(setD);
  useEffect(() => { if (ve) void cargar().catch(() => {}); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [ve, clave]);
  if (!ve || !d) return null;
  const m = d.meses[0], anio = m.mes.slice(0, 4), y = d.anual, reg = REGIMENES[f.regimen] ?? REGIMENES.SIN_DEFINIR;
  const valido = Number(f.tope) >= 0 && f.tope !== '' && Number(f.anual) >= 0 && f.anual !== '' && Number(f.alerta) >= 1 && Number(f.alerta) <= 100;
  const guardar = async () => {
    setGuardando(true); setError(null);
    try {
      const cambios: Array<[string, string, boolean]> = [['facturacion_regimen', f.regimen, f.regimen !== d.regimen], ['facturacion_tope_mensual', String(Number(f.tope)), Number(f.tope) !== d.tope],
        ['facturacion_tope_anual', String(Number(f.anual)), Number(f.anual) !== y.tope], ['facturacion_alerta', String(Number(f.alerta) / 100), Number(f.alerta) / 100 !== d.alerta]];
      for (const [clave, valor, cambio] of cambios) if (cambio) await api(`/parametros/${clave}`, { method: 'PATCH', body: { valor } });
      await cargar(); setVista('');
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); } finally { setGuardando(false); }
  };
  return (
    <section className="facturado">
      <div className="facturado__cab">
        <h3 className="card__title">Facturado en {nombreMes(m.mes).toLowerCase()}</h3>
        {d.nivel === 'SUPERADO' ? <Insignia tono="danger" punto>Tope superado</Insignia> : d.nivel === 'CERCA' ? <Insignia tono="warn" punto>Cerca del tope</Insignia> : null}
        {y.nivel === 'SUPERADO' ? <Insignia tono="danger" punto>Tope del año superado</Insignia> : y.nivel === 'CERCA' ? <Insignia tono="warn" punto>Cerca del tope del año</Insignia> : null}
        {d.regimen === 'NRUS' && m.nFacturas > 0 && <Insignia tono="danger" punto>El Nuevo RUS no permite facturas</Insignia>}
        {d.pruebas && <Insignia tono="info">Comprobantes de prueba</Insignia>}
        <div className="acciones-fila">
          <Boton size="sm" icono="chart" onClick={() => setVista('historial')}>Por mes</Boton>
          {edita && <Boton size="sm" icono="settings" onClick={() => { setF({ regimen: d.regimen, tope: String(d.tope), anual: String(y.tope), alerta: String(Math.round(d.alerta * 100)) }); setError(null); setVista('tope'); }}>Régimen y tope</Boton>}
        </div>
      </div>
      <div className="facturado__kpis">
        <Kpi label="Boletas" valor={money(m.boletas)} nota={emitidas(m.nBoletas)} icono="report" />
        <Kpi label="Facturas" valor={money(m.facturas)} nota={emitidas(m.nFacturas)} icono="clipboard" />
        <Kpi className="is-total" label="Total" valor={money(m.total)} nota={`${money(m.sinIgv)} sin IGV`} icono="wallet" />
        {d.tope > 0 && <KpiTope label="Tope del mes" total={m.total} tope={d.tope} nivel={d.nivel} de="mes" />}
        {y.tope > 0 && <KpiTope label={`Tope ${y.anio} sin IGV`} total={y.total} tope={y.tope} nivel={y.nivel} de="año" />}
        {!d.tope && !y.tope && <Kpi label="Régimen y tope" valor={(REGIMENES[d.regimen] ?? REGIMENES.SIN_DEFINIR).nombre} nota={d.regimen === 'SIN_DEFINIR' ? 'Elígelo para recibir la alerta' : 'Sin tope'} icono="shield" />}
      </div>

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

      <Dialogo abierto={vista === 'tope'} titulo="Régimen y tope de facturación" descripcion="Suma boletas y facturas de todas las agencias." onCerrar={() => setVista('')}
        acciones={<><Boton onClick={() => setVista('')}>Cancelar</Boton><Boton variant="primary" icono="check" disabled={guardando || !valido} onClick={() => void guardar()}>Guardar</Boton></>}>
        <div className="form form--compacto">
          {error && <p className="form__error" role="alert">{error}</p>}
          <label className="field"><span className="field__label">Régimen tributario</span>
            <select className="field__input" value={f.regimen} onChange={(e) => { const r = REGIMENES[e.target.value]; setF({ ...f, regimen: e.target.value, tope: String(r.mes), anual: String(r.anio) }); }}>
              {Object.entries(REGIMENES).map(([k, r]) => <option key={k} value={k}>{r.nombre}</option>)}</select>
            <span className="field__ayuda">{reg.nota}</span></label>
          <div className="form__fila">
            <label className="field"><span className="field__label">Tope al mes (S/), con IGV</span>
              <input className="field__input" type="number" min="0" step="100" value={f.tope} onChange={(e) => setF({ ...f, tope: e.target.value })} placeholder="0" /></label>
            <label className="field"><span className="field__label">Tope al año (S/), sin IGV</span>
              <input className="field__input" type="number" min="0" step="1000" value={f.anual} onChange={(e) => setF({ ...f, anual: e.target.value })} placeholder="0" /></label>
            <label className="field"><span className="field__label">Avisar al llegar al (%)</span>
              <input className="field__input" type="number" min="1" max="100" value={f.alerta} onChange={(e) => setF({ ...f, alerta: e.target.value })} /></label>
          </div>
          <p className="dialogo__nota">Con 0 no hay tope. Al elegir el régimen se proponen sus límites y puedes cambiarlos. El aviso no detiene las ventas ni la emisión de comprobantes.</p>
        </div>
      </Dialogo>
    </section>
  );
}
