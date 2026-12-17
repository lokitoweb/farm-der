import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Encabezado, Insignia, Segmentado, Tarjeta, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Importar } from '@/ui/Importar';
import { Icon } from '@/ui/icons';
import { money } from '@/core/format';

interface Cuenta { id: string; banco: string; nombre: string; numero: string; cci: string; moneda: 'PEN' | 'USD'; activo: boolean; medios: string[]; pendientes: number }
interface Mov { id: string; fecha: string; descripcion: string; operacion: string; monto: number; estado: string; automatico: boolean; ventaPagoId: string | null; venta: string | null }
interface Pago { id: string; fecha: string; medio: string; monto: number; referencia: string; venta: string; agencia: string | null; conciliado: boolean }
const MEDIOS = [['YAPE', 'Yape'], ['PLIN', 'Plin'], ['TARJETA', 'Tarjeta'], ['TRANSFERENCIA', 'Transferencia'], ['OTRO', 'Otro']] as const;
const fecha = (iso: string) => iso.split('-').reverse().join('/');

/** Conciliación bancaria (RF-29): cuentas, medios asociados, extractos importados y conciliación automática o a mano. */
export function Conciliacion() {
  const { puede } = useApp();
  const gestiona = puede('conciliacion.gestionar');
  const [cuentas, setCuentas] = useState<Cuenta[] | null>(null);
  const [sel, setSel] = useState<string>('');
  const [det, setDet] = useState<{ movimientos: Mov[]; pagos: Pago[] } | null>(null);
  const [vista, setVista] = useState<'PENDIENTE' | 'TODOS'>('PENDIENTE');
  const [editando, setEditando] = useState<Partial<Cuenta> | null>(null);
  const [elegir, setElegir] = useState<Mov | null>(null);
  const [aviso, setAviso] = useState<{ tono: 'ok' | 'danger'; texto: string } | null>(null);
  const cargarCuentas = () => api<Cuenta[]>('/conciliacion/cuentas').then((c) => { setCuentas(c); setSel((s) => s || c.find((x) => x.activo)?.id || ''); }).catch((e: Error) => setAviso({ tono: 'danger', texto: e.message }));
  const cargarDet = () => (sel ? api<{ movimientos: Mov[]; pagos: Pago[] }>(`/conciliacion/cuentas/${sel}`).then(setDet).catch(() => setDet(null)) : Promise.resolve());
  useEffect(() => { void cargarCuentas(); }, []);
  useEffect(() => { setDet(null); void cargarDet(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [sel]);
  const hacer = async (fn: () => Promise<unknown>, ok: string) => { setAviso(null); try { await fn(); setAviso({ tono: 'ok', texto: ok }); await Promise.all([cargarCuentas(), cargarDet()]); } catch (e) { setAviso({ tono: 'danger', texto: e instanceof Error ? e.message : 'No se pudo.' }); } };
  const cuenta = cuentas?.find((c) => c.id === sel);
  const movs = (det?.movimientos ?? []).filter((m) => vista === 'TODOS' || m.estado === 'PENDIENTE');
  const pagosLibres = (det?.pagos ?? []).filter((p) => !p.conciliado);

  return (
    <>
      <Encabezado titulo="Conciliación bancaria" descripcion="Importa el extracto del banco o la billetera: los abonos que calzan por monto, fecha y número de operación se concilian solos."
        acciones={gestiona && <Boton icono="plus" onClick={() => setEditando({ banco: '', nombre: '', numero: '', cci: '', moneda: 'PEN', activo: true, medios: [] })}>Cuenta</Boton>} />
      {aviso && <div className={`aviso aviso--${aviso.tono}`}><span className="aviso__icono">{aviso.tono === 'ok' ? '✓' : '!'}</span><div><p>{aviso.texto}</p></div></div>}
      {cuentas?.length === 0 && <Tarjeta><Vacio titulo="Sin cuentas bancarias" detalle="Registra la cuenta y los medios de pago que se depositan en ella (Yape, Plin, tarjeta, transferencia)." icono="ledger" /></Tarjeta>}
      {cuentas && cuentas.length > 0 && (
        <div className="selrep__chips" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {cuentas.map((c) => (
            <button key={c.id} type="button" className={`chip-cuenta ${c.id === sel ? 'is-activo' : ''}`} onClick={() => setSel(c.id)}>
              <b>{c.nombre}</b><small>{c.banco} · {c.medios.join(', ') || 'sin medios'}</small>{c.pendientes > 0 && <Insignia tono="warn">{c.pendientes}</Insignia>}
            </button>))}
        </div>
      )}
      {cuenta && (
        <Tarjeta padding="none">
          <div className="card__head card__head--padded" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div><h3 className="card__title">{cuenta.nombre}</h3><p className="card__sub">{cuenta.banco} {cuenta.numero} · últimos 30 días</p></div>
            <div className="acciones-fila">
              <Segmentado valor={vista} onChange={setVista} opciones={[{ id: 'PENDIENTE', etiqueta: 'Pendientes' }, { id: 'TODOS', etiqueta: 'Todos' }]} />
              {gestiona && <>
                <Boton size="sm" onClick={() => setEditando(cuenta)}>Editar cuenta</Boton>
                <Boton size="sm" icono="sync" onClick={() => void hacer(async () => { const r = await api<{ conciliados: number }>(`/conciliacion/cuentas/${cuenta.id}/auto`, { method: 'POST', body: {} }); if (!r.conciliados) throw new Error('No hubo nuevas coincidencias seguras.'); }, 'Se conciliaron nuevas coincidencias.')}>Conciliar automático</Boton>
                <Importar boton="Importar extracto" titulo="Importar extracto" descripcion="Excel o CSV del banco con columnas Fecha, Descripción, Operación y Monto (abonos en positivo). Un movimiento repetido no entra dos veces."
                  plantilla={{ Fecha: '13/12/2026', Descripcion: 'YAPE DE CLIENTE', Operacion: '12345678', Monto: 80 }} numericas={[]}
                  enviar={async (filas) => { const r = await api<{ nuevos: number; repetidos: number; conciliados: number; errores: Array<{ fila: number; motivo: string }> }>(`/conciliacion/cuentas/${cuenta.id}/extracto`, { method: 'POST', body: { archivo: 'extracto', filas } });
                    setAviso({ tono: 'ok', texto: `${r.nuevos} movimiento(s) nuevos, ${r.conciliados} conciliado(s) automáticamente${r.repetidos ? `, ${r.repetidos} repetido(s) omitidos` : ''}.` });
                    return { ok: r.nuevos, errores: r.errores }; }}
                  onListo={() => void Promise.all([cargarCuentas(), cargarDet()])} />
              </>}
            </div>
          </div>
          <div className="grid grid--12" style={{ padding: 14 }}>
            <div className="col-6">
              <p className="ficha__titulo"><Icon name="ledger" size={15} /> Movimientos del banco</p>
              {movs.length === 0 ? <p className="t-muted">Nada {vista === 'PENDIENTE' ? 'pendiente' : 'importado'} en el período.</p> : <div className="table-wrap table-wrap--densa"><table className="table">
                <thead><tr><th>Fecha</th><th>Detalle</th><th className="t-right">Monto</th><th>Estado</th><th /></tr></thead>
                <tbody>{movs.map((m) => (
                  <tr key={m.id}><td>{fecha(m.fecha)}</td><td>{m.descripcion || '—'}{m.operacion && <><br /><small className="t-muted mono">op. {m.operacion}</small></>}</td>
                    <td className={`t-right ${m.monto < 0 ? 't-neg' : ''}`}>{money(m.monto)}</td>
                    <td>{m.estado === 'CONCILIADO' ? <Insignia tono="ok">{m.automatico ? 'Auto' : 'Manual'} · {m.venta}</Insignia> : <Insignia tono={m.estado === 'IGNORADO' ? 'neutral' : 'warn'}>{m.estado.toLowerCase()}</Insignia>}</td>
                    <td className="t-right">{gestiona && (m.estado === 'PENDIENTE' ? <div className="acciones-fila">
                      {m.monto > 0 && <Boton size="sm" onClick={() => setElegir(m)}>Conciliar</Boton>}
                      <Boton size="sm" onClick={() => void hacer(() => api(`/conciliacion/movimientos/${m.id}/ignorar`, { method: 'POST', body: {} }), 'Movimiento ignorado (no es de ventas).')}>Ignorar</Boton></div>
                      : <Boton size="sm" onClick={() => void hacer(() => api(`/conciliacion/movimientos/${m.id}/liberar`, { method: 'POST', body: {} }), 'Movimiento liberado.')}>Liberar</Boton>)}</td></tr>))}</tbody>
              </table></div>}
            </div>
            <div className="col-6">
              <p className="ficha__titulo"><Icon name="wallet" size={15} /> Pagos del sistema sin conciliar ({pagosLibres.length})</p>
              {pagosLibres.length === 0 ? <p className="t-muted">Todos los pagos de esta cuenta están conciliados.</p> : <div className="table-wrap table-wrap--densa"><table className="table">
                <thead><tr><th>Fecha</th><th>Venta</th><th>Medio</th><th className="t-right">Monto</th></tr></thead>
                <tbody>{pagosLibres.map((p) => (<tr key={p.id}><td>{fecha(p.fecha)}</td><td className="mono">{p.venta}<br /><small className="t-muted">{p.agencia}</small></td>
                  <td>{p.medio}{p.referencia && <><br /><small className="t-muted mono">op. {p.referencia}</small></>}</td><td className="t-right">{money(p.monto)}</td></tr>))}</tbody>
              </table></div>}
            </div>
          </div>
        </Tarjeta>
      )}
      {editando && <EditarCuenta c={editando} onCerrar={() => setEditando(null)} onListo={async () => { setEditando(null); await cargarCuentas(); await cargarDet(); }} />}
      {elegir && (
        <Dialogo abierto titulo={`Conciliar ${money(elegir.monto)} del ${fecha(elegir.fecha)}`} descripcion="Elige el pago del sistema que corresponde a este abono (mismo monto)." onCerrar={() => setElegir(null)}
          acciones={<Boton onClick={() => setElegir(null)}>Cerrar</Boton>}>
          {(() => {
            const cand = pagosLibres.filter((p) => Math.abs(p.monto - elegir.monto) < 0.005);
            return cand.length === 0 ? <p className="t-muted">No hay pagos sin conciliar por ese monto en los últimos 30 días.</p> : <ul className="receta-items">{cand.map((p) => (
              <li key={p.id} className="is-clickable" onClick={() => { const m = elegir; setElegir(null); void hacer(() => api(`/conciliacion/movimientos/${m.id}/conciliar`, { method: 'POST', body: { ventaPagoId: p.id } }), 'Movimiento conciliado.'); }}>
                <div><b>{p.venta} · {p.medio}</b><small>{fecha(p.fecha)}{p.referencia ? ` · op. ${p.referencia}` : ''} · {p.agencia}</small></div><b>{money(p.monto)}</b></li>))}</ul>;
          })()}
        </Dialogo>
      )}
    </>
  );
}

function EditarCuenta({ c, onCerrar, onListo }: { c: Partial<Cuenta>; onCerrar: () => void; onListo: () => Promise<void> }) {
  const [f, setF] = useState({ banco: c.banco ?? '', nombre: c.nombre ?? '', numero: c.numero ?? '', cci: c.cci ?? '', moneda: c.moneda ?? 'PEN', activo: c.activo ?? true, medios: c.medios ?? [] });
  const [error, setError] = useState<string | null>(null);
  const guardar = async () => {
    setError(null);
    try { await api('/conciliacion/cuentas', { method: 'POST', body: { ...(c.id ? { id: c.id } : {}), ...f } }); await onListo(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); }
  };
  return (
    <Dialogo abierto titulo={c.id ? 'Editar cuenta' : 'Nueva cuenta bancaria'} descripcion="Un medio de pago se deposita en una sola cuenta." onCerrar={onCerrar}
      acciones={<><Boton onClick={onCerrar}>Cancelar</Boton><Boton variant="primary" disabled={f.banco.trim().length < 2 || f.nombre.trim().length < 2} onClick={() => void guardar()}>Guardar</Boton></>}>
      <div className="form form--compacto">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        <div className="form__fila">
          <label className="field"><span className="field__label">Banco</span>
            <input className="field__input" value={f.banco} onChange={(e) => setF({ ...f, banco: e.target.value })} placeholder="BCP, Interbank, BBVA…" /></label>
          <label className="field"><span className="field__label">Nombre de la cuenta</span>
            <input className="field__input" value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} placeholder="P. ej. Yape empresa" /></label>
        </div>
        <div className="form__fila">
          <label className="field"><span className="field__label">Número de cuenta</span>
            <input className="field__input mono" value={f.numero} onChange={(e) => setF({ ...f, numero: e.target.value })} /></label>
          <label className="field"><span className="field__label">CCI</span>
            <input className="field__input mono" value={f.cci} onChange={(e) => setF({ ...f, cci: e.target.value.replace(/\D/g, '').slice(0, 20) })} placeholder="20 dígitos" /></label>
          <label className="field field--corto"><span className="field__label">Moneda</span>
            <select className="field__input" value={f.moneda} onChange={(e) => setF({ ...f, moneda: e.target.value as 'PEN' | 'USD' })}><option value="PEN">Soles</option><option value="USD">Dólares</option></select></label>
        </div>
        <p className="field__label">Medios de pago que se depositan aquí</p>
        <div className="acciones-fila" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
          {MEDIOS.map(([k, v]) => <label key={k} className="check"><input type="checkbox" checked={f.medios.includes(k)} onChange={(e) => setF({ ...f, medios: e.target.checked ? [...f.medios, k] : f.medios.filter((x) => x !== k) })} /> {v}</label>)}
        </div>
        <label className="check"><input type="checkbox" checked={f.activo} onChange={(e) => setF({ ...f, activo: e.target.checked })} /> Activa</label>
      </div>
    </Dialogo>
  );
}
