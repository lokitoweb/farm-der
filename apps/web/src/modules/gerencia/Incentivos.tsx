import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Encabezado, Insignia, Tarjeta, TarjetaTitulo, TablaEsqueleto, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { money } from '@/core/format';

interface Rk { posicion: number; id: string; medico: string; cmp: string; especialidad: string; recetas: number; ventas: number; pacientes: number; vendido: number; ticket: number }
interface Regla { id?: string; nombre: string; tipo: 'PORCENTAJE' | 'POR_RECETA' | 'MONTO_FIJO'; valor: number; metaTipo: 'VENTAS' | 'RECETAS'; metaMinima: number; tope: number | null; activo: boolean }
interface Inc { id: string; periodo: string; medico: string; cmp: string; regla: string; recetas: number; vendido: number; monto: number; estado: string; aprobadoPor: string | null; entrega: string }

const TONO: Record<string, 'ok' | 'warn' | 'danger' | 'neutral' | 'info'> = { PROPUESTO: 'warn', APROBADO: 'info', ENTREGADO: 'ok', ANULADO: 'danger' };
const TIPO: Record<string, string> = { PORCENTAJE: '% de lo vendido', POR_RECETA: 'S/ por receta', MONTO_FIJO: 'Monto fijo al llegar a la meta' };
const describir = (r: Regla) => `${r.tipo === 'PORCENTAJE' ? `${r.valor} %` : money(r.valor)} ${r.tipo === 'POR_RECETA' ? 'por receta' : r.tipo === 'PORCENTAJE' ? 'de lo vendido' : 'fijo'}`
  + (r.metaMinima ? ` · desde ${r.metaTipo === 'VENTAS' ? money(r.metaMinima) : `${r.metaMinima} recetas`}` : '') + (r.tope ? ` · tope ${money(r.tope)}` : '');

/** Médicos e incentivos (RF-32): ranking del mes en vivo, reglas, cálculo, aprobación por otra persona y entrega. */
export function Incentivos() {
  const { puede } = useApp();
  const [periodo, setPeriodo] = useState(new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 7));
  const [rk, setRk] = useState<Rk[] | null>(null);
  const [inc, setInc] = useState<Inc[]>([]);
  const [reglas, setReglas] = useState<Regla[]>([]);
  const [editando, setEditando] = useState<Regla | null>(null);
  const [entregar, setEntregar] = useState<{ id: string; texto: string } | null>(null);
  const [aviso, setAviso] = useState<{ tono: 'ok' | 'danger'; texto: string } | null>(null);
  const cargar = () => Promise.all([api<Rk[]>(`/incentivos/ranking?periodo=${periodo}`).then(setRk), api<Inc[]>(`/incentivos?periodo=${periodo}`).then(setInc),
    api<Regla[]>('/incentivos/reglas').then(setReglas)]).catch((e: Error) => setAviso({ tono: 'danger', texto: e.message }));
  useEffect(() => { setRk(null); void cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [periodo]);
  const hacer = async (fn: () => Promise<unknown>, ok: string) => { setAviso(null); try { await fn(); setAviso({ tono: 'ok', texto: ok }); await cargar(); } catch (e) { setAviso({ tono: 'danger', texto: e instanceof Error ? e.message : 'No se pudo.' }); } };
  const max = Math.max(1, ...(rk ?? []).map((r) => r.vendido));

  return (
    <>
      <Encabezado titulo="Médicos e incentivos" descripcion="Ranking del mes por ventas atribuidas y recetas. El incentivo se calcula con tus reglas y otra persona lo aprueba antes de entregarlo."
        acciones={<input className="field__input" type="month" value={periodo} max={new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 7)} onChange={(e) => e.target.value && setPeriodo(e.target.value)} aria-label="Mes" />} />
      {aviso && <div className={`aviso aviso--${aviso.tono}`}><span className="aviso__icono">{aviso.tono === 'ok' ? '✓' : '!'}</span><div><p>{aviso.texto}</p></div></div>}
      <div className="grid grid--12">
        <Tarjeta padding="none" className="col-8">
          <div className="card__head card__head--padded"><div><h3 className="card__title">Ranking de {periodo}</h3><p className="card__sub">Ventas con el médico de la receta</p></div></div>
          {rk === null ? <TablaEsqueleto columnas={5} /> : rk.length === 0 ? <Vacio titulo="Sin actividad" detalle="Ningún médico tiene recetas ni ventas atribuidas en el mes." icono="chart" /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>N.°</th><th>Médico</th><th className="t-right">Recetas</th><th className="t-right">Ventas</th><th>Vendido</th><th className="t-right">Ticket</th></tr></thead>
              <tbody>{rk.map((r) => (
                <tr key={r.id}><td><b>{r.posicion}</b></td><td>{r.medico}<br /><small className="t-muted">CMP {r.cmp}{r.especialidad ? ` · ${r.especialidad}` : ''}</small></td>
                  <td className="t-right">{r.recetas}</td><td className="t-right">{r.ventas}</td>
                  <td style={{ minWidth: 160 }}><div className="barra-mini"><span style={{ width: `${(r.vendido / max) * 100}%` }} /></div><small>{money(r.vendido)}</small></td>
                  <td className="t-right">{money(r.ticket)}</td></tr>))}</tbody>
            </table></div>
          )}
        </Tarjeta>
        <Tarjeta className="col-4">
          <TarjetaTitulo titulo="Reglas de incentivo" subtitulo="Se aplican todas las activas"
            accion={puede('incentivos.gestionar') && <Boton size="sm" icono="plus" onClick={() => setEditando({ nombre: '', tipo: 'PORCENTAJE', valor: 5, metaTipo: 'VENTAS', metaMinima: 0, tope: null, activo: true })}>Regla</Boton>} />
          {reglas.length === 0 ? <p className="t-muted">Sin reglas todavía.</p> : <ul className="receta-items">{reglas.map((r) => (
            <li key={r.id} className={puede('incentivos.gestionar') ? 'is-clickable' : ''} onClick={() => puede('incentivos.gestionar') && setEditando(r)}>
              <div><b>{r.nombre}</b><small>{describir(r)}</small></div><Insignia tono={r.activo ? 'ok' : 'neutral'}>{r.activo ? 'Activa' : 'Inactiva'}</Insignia></li>))}</ul>}
          {puede('incentivos.gestionar') && <div style={{ marginTop: 12 }}><Boton variant="primary" icono="sync" disabled={!reglas.some((r) => r.activo)}
            onClick={() => void hacer(async () => { const r = await api<{ propuestos: number }>('/incentivos/calcular', { method: 'POST', body: { periodo } }); return r; }, 'Incentivos del mes recalculados (los aprobados y entregados no cambian).')}>Calcular incentivos de {periodo}</Boton></div>}
        </Tarjeta>
      </div>

      <Tarjeta padding="none" className="mt-16">
        <div className="card__head card__head--padded"><div><h3 className="card__title">Incentivos de {periodo}</h3><p className="card__sub">Propuesto → aprobado (por otra persona) → entregado</p></div></div>
        {inc.length === 0 ? <Vacio titulo="Sin incentivos" detalle="Calcula los incentivos del mes con las reglas activas." icono="wallet" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Médico</th><th>Regla</th><th className="t-right">Recetas</th><th className="t-right">Vendido</th><th className="t-right">Incentivo</th><th>Estado</th><th /></tr></thead>
            <tbody>{inc.map((i) => (
              <tr key={i.id}><td>{i.medico}</td><td>{i.regla}</td><td className="t-right">{i.recetas}</td><td className="t-right">{money(i.vendido)}</td><td className="t-right"><b>{money(i.monto)}</b></td>
                <td><Insignia tono={TONO[i.estado]} punto>{i.estado.toLowerCase()}</Insignia>{i.entrega && <><br /><small className="t-muted">{i.entrega}</small></>}</td>
                <td className="t-right">{puede('incentivos.aprobar') && <div className="acciones-fila">
                  {i.estado === 'PROPUESTO' && <Boton size="sm" onClick={() => void hacer(() => api(`/incentivos/${i.id}/aprobar`, { method: 'POST', body: {} }), 'Incentivo aprobado.')}>Aprobar</Boton>}
                  {i.estado === 'APROBADO' && <Boton size="sm" variant="primary" onClick={() => setEntregar({ id: i.id, texto: '' })}>Entregar</Boton>}
                  {(i.estado === 'PROPUESTO' || i.estado === 'APROBADO') && <Boton size="sm" variant="danger" onClick={() => void hacer(() => api(`/incentivos/${i.id}/anular`, { method: 'POST', body: {} }), 'Incentivo anulado.')}>Anular</Boton>}
                </div>}</td></tr>))}</tbody>
          </table></div>
        )}
      </Tarjeta>

      {editando && <EditarRegla r={editando} onCerrar={() => setEditando(null)} onListo={async () => { setEditando(null); await cargar(); }} />}
      {entregar && (
        <Dialogo abierto titulo="Registrar entrega" descripcion="Qué se entregó al médico: queda en su historial y en la auditoría." onCerrar={() => setEntregar(null)}
          acciones={<><Boton onClick={() => setEntregar(null)}>Cancelar</Boton><Boton variant="primary" disabled={entregar.texto.trim().length < 3}
            onClick={() => { const e = entregar; setEntregar(null); void hacer(() => api(`/incentivos/${e.id}/entregar`, { method: 'POST', body: { entrega: e.texto } }), 'Entrega registrada.'); }}>Registrar</Boton></>}>
          <label className="field"><span className="field__label">Qué se entregó</span>
            <input className="field__input" autoFocus maxLength={300} value={entregar.texto} onChange={(e) => setEntregar({ ...entregar, texto: e.target.value })} placeholder="Ej.: transferencia BCP op. 123456, vale de consumo…" /></label>
        </Dialogo>
      )}
      <p className="field__ayuda" style={{ marginTop: 10 }}><Icon name="shield" size={12} /> El ranking también está en Reportes → F-21, con filtro por agencia y exportación.</p>
    </>
  );
}

function EditarRegla({ r, onCerrar, onListo }: { r: Regla; onCerrar: () => void; onListo: () => Promise<void> }) {
  const [f, setF] = useState<Regla>(r);
  const [error, setError] = useState<string | null>(null);
  const guardar = async () => {
    setError(null);
    try {
      const { id, ...cuerpo } = f;
      await api(id ? `/incentivos/reglas/${id}` : '/incentivos/reglas', { method: id ? 'PUT' : 'POST', body: cuerpo });
      await onListo();
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); }
  };
  return (
    <Dialogo abierto titulo={r.id ? 'Editar regla' : 'Nueva regla de incentivo'} descripcion={describir(f)} onCerrar={onCerrar}
      acciones={<><Boton onClick={onCerrar}>Cancelar</Boton><Boton variant="primary" disabled={f.nombre.trim().length < 3 || !(f.valor > 0)} onClick={() => void guardar()}>Guardar</Boton></>}>
      <div className="form form--compacto">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        <label className="field"><span className="field__label">Nombre de la regla</span>
          <input className="field__input" maxLength={120} value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} placeholder="P. ej. Comisión dermatólogos" /></label>
        <div className="form__fila">
          <label className="field field--ancho"><span className="field__label">Tipo de incentivo</span>
            <select className="field__input" value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value as Regla['tipo'] })}>{Object.entries(TIPO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="field field--corto"><span className="field__label">Valor ({f.tipo === 'PORCENTAJE' ? '%' : 'S/'})</span>
            <input className="field__input" type="number" min={0} step="0.1" value={f.valor} onChange={(e) => setF({ ...f, valor: Number(e.target.value) })} /></label>
        </div>
        <div className="form__fila">
          <label className="field field--ancho"><span className="field__label">La meta se mide en</span>
            <select className="field__input" value={f.metaTipo} onChange={(e) => setF({ ...f, metaTipo: e.target.value as Regla['metaTipo'] })}><option value="VENTAS">Soles vendidos</option><option value="RECETAS">Recetas</option></select></label>
          <label className="field field--corto"><span className="field__label">Meta mínima del mes</span>
            <input className="field__input" type="number" min={0} value={f.metaMinima} onChange={(e) => setF({ ...f, metaMinima: Number(e.target.value) || 0 })} placeholder="0 = sin meta" /></label>
        </div>
        <label className="field"><span className="field__label">Tope por médico y mes (S/) <small className="t-muted">(opcional)</small></span>
          <input className="field__input" type="number" min={0} value={f.tope ?? ''} onChange={(e) => setF({ ...f, tope: Number(e.target.value) > 0 ? Number(e.target.value) : null })} placeholder="Sin tope" /></label>
        <label className="check"><input type="checkbox" checked={f.activo} onChange={(e) => setF({ ...f, activo: e.target.checked })} /> Activa</label>
        <p className="dialogo__nota">Los incentivos a prescriptores deben respetar la normativa sanitaria y la política de la empresa: valídalo con Gerencia y el Q.F. responsable.</p>
      </div>
    </Dialogo>
  );
}
