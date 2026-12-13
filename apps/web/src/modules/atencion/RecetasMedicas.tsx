import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Buscador, Encabezado, Insignia, Segmentado, Tarjeta, TablaEsqueleto, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { fechaHora } from '@/core/format';
import { abrirArchivo, fechaDia, ESTADO_RECETA } from './comun';

interface Fila { id: string; codigo: string; estado: string; fechaReceta: string; vencida: boolean; paciente: string; pacienteDoc: string; medico: string | null; cmp: string | null; agencia: string; preparaciones: number }
interface Detalle {
  id: string; codigo: string; estado: string; fechaReceta: string; vigenteHasta: string; vencida: boolean; diagnostico: string; observaciones: string;
  motivoAnulacion: string; repiteDe: string | null; paciente: string; pacienteCodigo: string; pacienteTipoDoc: string; pacienteDoc: string;
  medico: string | null; cmp: string | null; especialidad: string | null; agencia: string; registradoPor: string; creadoEn: string;
  items: Array<{ id: number; tipo: string; producto: string; descripcion: string; cantidad: number; unidad: string; indicaciones: string; requierePreparacion: boolean }>;
  archivos: Array<{ id: string; nombre: string; mime: string; bytes: number }>;
}
type Estado = '' | 'REGISTRADA' | 'ATENDIDA' | 'ANULADA';

/** Bandeja de recetas de la agencia (todas con consolidado) y su detalle: archivos, repetir y anular. */
export function RecetasMedicas() {
  const { puede } = useApp();
  const navegar = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [estado, setEstado] = useState<Estado>('');
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [det, setDet] = useState<Detalle | null>(null);
  const [anular, setAnular] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);

  const cargar = () => api<Fila[]>(`/recetas-medicas?q=${encodeURIComponent(q.trim())}&estado=${estado}`).then(setFilas).catch((e: Error) => setError(e.message));
  useEffect(() => { const t = setTimeout(() => void cargar(), 250); return () => clearTimeout(t); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [q, estado]);

  const abrir = async (id: string) => {
    setError(null); setAnular('');
    try { setDet(await api<Detalle>(`/recetas-medicas/${id}`)); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir la receta.'); }
  };
  useEffect(() => { const id = params.get('id'); if (id) { void abrir(id); setParams({}, { replace: true }); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [params]);

  const confirmarAnulacion = async () => {
    if (!det) return;
    setTrabajando(true); setError(null);
    try { await api(`/recetas-medicas/${det.id}/anular`, { method: 'POST', body: { motivo: anular } }); await abrir(det.id); await cargar(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo anular.'); }
    finally { setTrabajando(false); }
  };

  return (
    <>
      <Encabezado titulo="Recetas médicas" descripcion="Recetas registradas en tu agencia. Abrir una receta queda registrado en la bitácora del paciente."
        acciones={puede('recetas_medicas.registrar') && <Boton variant="primary" icono="plus" onClick={() => navegar('/atencion')}>Nueva atención</Boton>} />
      {error && !det && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}
      <Tarjeta padding="none">
        <div className="card__head card__head--padded">
          <Segmentado<Estado> valor={estado} onChange={setEstado}
            opciones={[{ id: '', etiqueta: 'Todas' }, { id: 'REGISTRADA', etiqueta: 'Registradas' }, { id: 'ATENDIDA', etiqueta: 'Atendidas' }, { id: 'ANULADA', etiqueta: 'Anuladas' }]} />
          <Buscador valor={q} onChange={setQ} placeholder="Código, DNI, paciente o CMP…" />
        </div>
        {filas === null ? <TablaEsqueleto columnas={6} /> : filas.length === 0 ? <Vacio titulo="Sin recetas" detalle="Registra una con «Nueva atención»." icono="recipe" /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Receta</th><th>Fecha</th><th>Paciente</th><th>Médico</th><th>Preparaciones</th><th>Agencia</th><th>Estado</th></tr></thead>
              <tbody>
                {filas.map((r) => (
                  <tr key={r.id} className="is-clickable" onClick={() => void abrir(r.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && void abrir(r.id)}>
                    <td className="mono">{r.codigo}</td>
                    <td>{fechaDia(r.fechaReceta)}{r.vencida && r.estado === 'REGISTRADA' && <> <Insignia tono="warn">Vencida</Insignia></>}</td>
                    <td><strong>{r.paciente}</strong><br /><small className="t-muted">{r.pacienteDoc}</small></td>
                    <td>{r.medico ? <>{r.medico}<br /><small className="t-muted">CMP {r.cmp}</small></> : <span className="t-muted">—</span>}</td>
                    <td>{r.preparaciones ? <Insignia tono="info" punto>{r.preparaciones}</Insignia> : <span className="t-muted">0</span>}</td>
                    <td>{r.agencia}</td>
                    <td><Insignia tono={ESTADO_RECETA[r.estado]?.tono ?? 'neutral'} punto>{ESTADO_RECETA[r.estado]?.texto ?? r.estado}</Insignia></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Tarjeta>

      <Dialogo abierto={det !== null} titulo={det ? `Receta ${det.codigo}` : ''}
        descripcion={det ? `${det.paciente} · ${det.pacienteTipoDoc === 'SIN_DOC' ? det.pacienteCodigo : `${det.pacienteTipoDoc} ${det.pacienteDoc}`}` : ''}
        onCerrar={() => setDet(null)}
        acciones={det && <>
          <Boton onClick={() => setDet(null)}>Cerrar</Boton>
          {puede('recetas_medicas.registrar') && det.estado !== 'ANULADA' && <Boton icono="sync" onClick={() => navegar(`/atencion?repetir=${det.id}`)}>Repetir receta</Boton>}
        </>}>
        {det && (
          <div className="ficha">
            {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
            <div className="ficha__bloque">
              <dl className="ficha__datos">
                <div><dt>Estado</dt><dd><Insignia tono={ESTADO_RECETA[det.estado]?.tono ?? 'neutral'} punto>{ESTADO_RECETA[det.estado]?.texto}</Insignia>{det.vencida && det.estado === 'REGISTRADA' && <> <Insignia tono="warn">Vencida</Insignia></>}</dd></div>
                <div><dt>Fecha · vigente hasta</dt><dd>{fechaDia(det.fechaReceta)} · {fechaDia(det.vigenteHasta)}</dd></div>
                <div><dt>Médico</dt><dd>{det.medico ? `${det.medico} · CMP ${det.cmp}${det.especialidad ? ` · ${det.especialidad}` : ''}` : '—'}</dd></div>
                <div><dt>Registrada</dt><dd>{fechaHora(det.creadoEn)} · {det.registradoPor} · {det.agencia}</dd></div>
                {det.diagnostico && <div><dt>Diagnóstico</dt><dd>{det.diagnostico}</dd></div>}
                {det.repiteDe && <div><dt>Repite</dt><dd>{det.repiteDe}</dd></div>}
              </dl>
            </div>
            <div className="ficha__bloque">
              <p className="ficha__titulo"><Icon name="recipe" size={15} /> Ítems</p>
              <ul className="receta-items">
                {det.items.map((i) => (
                  <li key={i.id}>
                    <div><b>{i.tipo === 'PRODUCTO' ? i.producto : i.descripcion}</b><small>{i.cantidad} {i.unidad.toLowerCase()}{i.indicaciones ? ` · ${i.indicaciones}` : ''}</small></div>
                    {i.requierePreparacion ? <Insignia tono="info" punto>Preparación</Insignia> : <Insignia tono="ok" punto>Directo</Insignia>}
                  </li>
                ))}
              </ul>
            </div>
            <div className="ficha__bloque">
              <p className="ficha__titulo"><Icon name="clipboard" size={15} /> Receta original</p>
              {det.archivos.length === 0 ? <p className="ficha__texto t-muted">Sin archivos.</p> : (
                <div className="acciones-fila">
                  {det.archivos.map((a) => <Boton key={a.id} size="sm" icono="eye" onClick={() => void abrirArchivo(`/recetas-medicas/${det.id}/archivos/${a.id}`).catch((e: Error) => setError(e.message))}>
                    {a.nombre || (a.mime === 'application/pdf' ? 'PDF' : 'Imagen')}</Boton>)}
                </div>
              )}
            </div>
            {det.estado === 'ANULADA' && <p className="form__error"><Icon name="ban" size={14} /> Anulada: {det.motivoAnulacion}</p>}
            {det.estado === 'REGISTRADA' && puede('recetas_medicas.anular') && (
              <div className="ficha__bloque">
                <p className="ficha__titulo"><Icon name="ban" size={15} /> Anular receta</p>
                <div className="acciones-fila">
                  <input className="field__input" maxLength={300} value={anular} onChange={(e) => setAnular(e.target.value)} placeholder="Motivo (mínimo 5 caracteres)" />
                  <Boton variant="danger" disabled={trabajando || anular.trim().length < 5} onClick={() => void confirmarAnulacion()}>Anular</Boton>
                </div>
              </div>
            )}
          </div>
        )}
      </Dialogo>
    </>
  );
}
