import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Encabezado, Insignia, Kpi, Tarjeta, TarjetaTitulo, TablaEsqueleto } from '@/ui/primitives';
import { Icon } from '@/ui/icons';
import { fechaHora, money } from '@/core/format';

interface Turno { id: string; codigo: string; estado: string; usuario: string; agencia: string; abiertoEn: string; montoInicial: number; ventas: number;
  porMedio: Array<{ medio: string; monto: number }>; movimientos: Array<{ tipo: string; monto: number; concepto: string; creado_en: string }>; esperado: Record<string, number> }
interface Fila { id: string; codigo: string; estado: string; abiertoEn: string; cerradoEn: string | null; montoInicial: string; diferencia: string | null; observacion: string; cajero: string; agencia: string; cobrado: string; ventas: number }

/** Caja por turno (RF-30): apertura, ingresos y egresos, arqueo por medio de pago y cierre con diferencias. */
export function CajaTurno() {
  const { puede, agencia } = useApp();
  const [turno, setTurno] = useState<Turno | null | undefined>(undefined);
  const [inicial, setInicial] = useState('0');
  const [mov, setMov] = useState({ tipo: 'EGRESO', monto: '', concepto: '' });
  const [contado, setContado] = useState<Record<string, string>>({});
  const [obs, setObs] = useState('');
  const [cierre, setCierre] = useState<{ diferencia: number; detalle: Array<{ medio: string; esperado: number; contado: number; diferencia: number }> } | null>(null);
  const [historial, setHistorial] = useState<Fila[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);

  const cargar = () => api<Turno | null>('/caja/turno').then((t) => { setTurno(t); if (t) setContado(Object.fromEntries(Object.keys(t.esperado).map((k) => [k, '']))); }).catch((e: Error) => setError(e.message));
  useEffect(() => { void cargar(); if (puede('caja.turnos.ver')) api<Fila[]>('/caja/turnos').then(setHistorial).catch(() => {}); }, [puede]);
  const hacer = async (fn: () => Promise<unknown>) => {
    setTrabajando(true); setError(null);
    try { await fn(); await cargar(); if (puede('caja.turnos.ver')) setHistorial(await api<Fila[]>('/caja/turnos')); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar.'); } finally { setTrabajando(false); }
  };
  const totalEsperado = turno ? Object.values(turno.esperado).reduce((s, v) => s + v, 0) : 0;
  const totalContado = Object.values(contado).reduce((s, v) => s + (Number(v) || 0), 0);

  return (
    <>
      <Encabezado titulo="Caja por turno" descripcion={`Tu turno en ${agencia?.nombre ?? 'tu agencia'}: cada venta del punto de venta suma aquí por medio de pago.`} />
      {error && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}
      {cierre && <div className={`aviso ${Math.abs(cierre.diferencia) < 0.005 ? 'aviso--ok' : 'aviso--warn'}`}><span className="aviso__icono">✓</span><div>
        <p>Turno cerrado. {Math.abs(cierre.diferencia) < 0.005 ? 'Cuadró exacto.' : `Diferencia: ${money(cierre.diferencia)}.`}</p></div></div>}

      {turno === undefined ? <TablaEsqueleto columnas={3} /> : !turno ? (
        puede('caja.turno') && <Tarjeta><TarjetaTitulo titulo="No tienes un turno abierto" subtitulo="Indica el sencillo con el que empiezas" />
          <div className="acciones-fila acciones-fila--campo">
            <label className="field field--fijo"><span className="field__label">Sencillo inicial (S/)</span>
              <input className="field__input" style={{ width: 160, textAlign: 'right' }} type="number" min="0" step="0.1" value={inicial} onChange={(e) => setInicial(e.target.value)} placeholder="0.00" /></label>
            <Boton variant="primary" icono="check" disabled={trabajando} onClick={() => void hacer(() => api('/caja/turno/abrir', { method: 'POST', body: { montoInicial: Number(inicial) || 0 } }))}>Abrir turno</Boton>
          </div></Tarjeta>
      ) : (
        <>
          <div className="grid grid--12" style={{ marginBottom: 16 }}>
            <div className="col-3"><Kpi label="Turno" valor={turno.codigo} nota={`desde ${fechaHora(turno.abiertoEn)}`} icono="clock" /></div>
            <div className="col-3"><Kpi label="Ventas" valor={String(turno.ventas)} icono="wallet" /></div>
            <div className="col-3"><Kpi label="Efectivo esperado" valor={money(turno.esperado.EFECTIVO ?? 0)} nota={`inicial ${money(turno.montoInicial)}`} icono="wallet" /></div>
            <div className="col-3"><Kpi label="Total esperado" valor={money(totalEsperado)} icono="chart" /></div>
          </div>
          <div className="grid grid--12">
            <Tarjeta className="col-6">
              <TarjetaTitulo titulo="Ingresos y egresos" subtitulo="Sencillo, retiro a bóveda, gasto menor" />
              <div className="form form--compacto">
                <div className="form__fila">
                  <label className="field"><span className="field__label">Movimiento</span>
                    <select className="field__input" value={mov.tipo} onChange={(e) => setMov({ ...mov, tipo: e.target.value })}><option value="EGRESO">Egreso</option><option value="INGRESO">Ingreso</option></select></label>
                  <label className="field"><span className="field__label">Monto (S/)</span>
                    <input className="field__input" type="number" min="0" step="0.1" value={mov.monto} onChange={(e) => setMov({ ...mov, monto: e.target.value })} placeholder="0.00" /></label>
                </div>
                <label className="field"><span className="field__label">Concepto</span>
                  <input className="field__input" maxLength={150} value={mov.concepto} onChange={(e) => setMov({ ...mov, concepto: e.target.value })} placeholder="Sencillo, retiro a bóveda, gasto menor…" /></label>
                <Boton disabled={trabajando || !(Number(mov.monto) > 0) || mov.concepto.trim().length < 3}
                  onClick={() => void hacer(async () => { await api('/caja/turno/movimientos', { method: 'POST', body: { tipo: mov.tipo, monto: Number(mov.monto), concepto: mov.concepto } }); setMov({ tipo: 'EGRESO', monto: '', concepto: '' }); })}>Registrar</Boton>
              </div>
              {turno.movimientos.length > 0 && <ul className="receta-items" style={{ marginTop: 10 }}>{turno.movimientos.map((m, i) => (
                <li key={i}><div><b>{m.concepto}</b><small>{fechaHora(m.creado_en)}</small></div><b className={m.tipo === 'EGRESO' ? 't-neg' : 't-pos'}>{m.tipo === 'EGRESO' ? '−' : '+'}{money(m.monto)}</b></li>))}</ul>}
            </Tarjeta>
            <Tarjeta className="col-6">
              <TarjetaTitulo titulo="Arqueo y cierre" subtitulo="Cuenta lo que tienes por medio de pago" />
              <div className="table-wrap table-wrap--densa"><table className="table">
                <thead><tr><th>Medio</th><th className="t-right">Esperado</th><th className="t-right">Contado</th><th className="t-right">Diferencia</th></tr></thead>
                <tbody>{Object.entries(turno.esperado).map(([m, v]) => {
                  const dif = (Number(contado[m]) || 0) - v;
                  return (<tr key={m}><td>{m}</td><td className="t-right">{money(v)}</td>
                    <td className="t-right"><input className="field__input" style={{ width: 100, textAlign: 'right' }} type="number" min="0" step="0.1" value={contado[m] ?? ''} onChange={(e) => setContado((c) => ({ ...c, [m]: e.target.value }))} aria-label={`Contado ${m}`} /></td>
                    <td className={`t-right ${contado[m] !== '' && Math.abs(dif) > 0.005 ? 't-neg' : ''}`}>{contado[m] === '' ? '—' : money(dif)}</td></tr>);
                })}</tbody>
              </table></div>
              <label className="field" style={{ marginTop: 8 }}><span className="field__label">Observación {Math.abs(totalContado - totalEsperado) > 0.005 && '(obligatoria: hay diferencia)'}</span>
                <input className="field__input" maxLength={300} value={obs} onChange={(e) => setObs(e.target.value)} /></label>
              <div className="acciones-fila" style={{ marginTop: 8 }}>
                <Boton variant="primary" icono="check" disabled={trabajando || Object.values(contado).some((v) => v === '')}
                  onClick={() => void hacer(async () => { setCierre(await api('/caja/turno/cerrar', { method: 'POST', body: { observacion: obs, contado: Object.fromEntries(Object.entries(contado).map(([k, v]) => [k, Number(v) || 0])) } })); setObs(''); })}>Cerrar turno</Boton>
              </div>
            </Tarjeta>
          </div>
        </>
      )}

      {historial && (
        <Tarjeta padding="none" className="mt-16">
          <div className="card__head card__head--padded"><div><h3 className="card__title">Turnos</h3><p className="card__sub">De tu agencia (todas con consolidado)</p></div></div>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Turno</th><th>Cajero</th><th>Apertura</th><th>Cierre</th><th className="t-right">Ventas</th><th className="t-right">Cobrado</th><th className="t-right">Diferencia</th></tr></thead>
            <tbody>{historial.map((t) => (
              <tr key={t.id}><td className="mono">{t.codigo}<br /><small className="t-muted">{t.agencia}</small></td><td>{t.cajero}</td><td>{fechaHora(t.abiertoEn)}</td>
                <td>{t.cerradoEn ? fechaHora(t.cerradoEn) : <Insignia tono="info">Abierto</Insignia>}</td><td className="t-right">{t.ventas}</td><td className="t-right">{money(Number(t.cobrado))}</td>
                <td className="t-right">{t.diferencia === null ? '—' : <span className={Math.abs(Number(t.diferencia)) > 0.005 ? 't-neg' : ''} title={t.observacion}>{money(Number(t.diferencia))}</span>}</td></tr>))}</tbody>
          </table></div>
        </Tarjeta>
      )}
      <p className="field__ayuda" style={{ marginTop: 10 }}><Icon name="shield" size={12} /> Apertura, movimientos y cierre quedan en la auditoría.</p>
    </>
  );
}
