import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { edad as anios, fechaDia, ESTADO_RECETA, enviarWhatsapp } from '@/modules/atencion/comun';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Buscador, Encabezado, Insignia, Tarjeta, TablaEsqueleto, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { fechaHora } from '@/core/format';
import { CampoFecha } from '@/ui/CampoFecha';

interface Fila {
  id: string; codigo: string; tipoDoc: string; nroDoc: string; nombres: string; apellidos: string; fechaNac: string | null;
  sexo: string; telefono: string; whatsapp: string; email: string; estado: string; consentimientoDatos: boolean; consentimientoWhatsapp: boolean;
  apoderadoNombre: string; apoderadoDoc: string;
}
interface Ficha extends Fila { direccion: string; alergias: string; observaciones: string; consentimientoEn: string | null; consentimientoPor: string | null }

const VACIO = {
  tipoDoc: 'DNI', nroDoc: '', nombres: '', apellidos: '', fechaNac: '', sexo: '', telefono: '', whatsapp: '', email: '', direccion: '', apoderadoNombre: '', apoderadoDoc: '',
  alergias: '', observaciones: '', consentimientoDatos: false, consentimientoWhatsapp: false, estado: 'ACTIVO',
};
type Form = typeof VACIO & { id?: string };

const edad = (f: string | null) => String(anios(f) ?? '');

/**
 * Pacientes (RF-08): búsqueda por DNI o nombre; la ficha registra el consentimiento (Ley 29733) y los datos
 * de salud, que se guardan cifrados. Abrir la ficha queda registrado (quién vio datos de salud y cuándo).
 */
export function Pacientes() {
  const { puede } = useApp();
  const edita = puede('pacientes.gestionar');
  const [q, setQ] = useState('');
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [ficha, setFicha] = useState<Ficha | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [errForm, setErrForm] = useState<string | null>(null);
  const navegar = useNavigate();
  const [mensajes, setMensajes] = useState<Array<{ creadoEn: string; tipo: string; referencia: string; texto: string; enviadoPor: string }>>([]);
  const [historial, setHistorial] = useState<Array<{ id: string; codigo: string; estado: string; fechaReceta: string; medico: string | null; resumen: string | null; preparaciones: number }> | null>(null);

  // Búsqueda en el servidor (con índices): no se descargan todos los pacientes al navegador.
  useEffect(() => {
    const t = setTimeout(() => {
      api<Fila[]>(`/pacientes?q=${encodeURIComponent(q.trim())}&todos=1`).then((l) => { setFilas(l); setError(null); }).catch((e: Error) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const abrir = async (id: string) => {
    setErrForm(null);
    setHistorial(null); setMensajes([]);
    api<typeof mensajes>(`/pacientes/${id}/mensajes`).then(setMensajes).catch(() => {});
    if (puede('recetas_medicas.ver')) api<NonNullable<typeof historial>>(`/pacientes/${id}/recetas`).then(setHistorial).catch(() => setHistorial([]));
    try { setFicha(await api<Ficha>(`/pacientes/${id}`)); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir la ficha.'); }
  };
  const editar = (f: Ficha) => { setFicha(null); setForm({ ...VACIO, ...f, fechaNac: f.fechaNac ?? '' }); };

  const guardar = async () => {
    if (!form) return;
    setGuardando(true); setErrForm(null);
    const { id, ...cuerpo } = form;
    try {
      const r = id ? await api<{ id: string }>(`/pacientes/${id}`, { method: 'PATCH', body: cuerpo })
        : await api<{ id: string }>('/pacientes', { method: 'POST', body: cuerpo });
      setForm(null);
      setFilas(await api<Fila[]>(`/pacientes?q=${encodeURIComponent(q.trim())}&todos=1`));
      await abrir(r.id ?? id!);
    } catch (e) { setErrForm(e instanceof Error ? e.message : 'No se pudo guardar.'); }
    finally { setGuardando(false); }
  };
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => f && { ...f, [k]: v });

  return (
    <>
      <Encabezado titulo="Pacientes" descripcion="Ficha del paciente con su consentimiento de datos. Las alergias y observaciones se guardan cifradas y cada consulta de la ficha queda registrada."
        acciones={edita && <Boton variant="primary" icono="plus" onClick={() => { setErrForm(null); setForm({ ...VACIO }); }}>Nuevo paciente</Boton>} />
      {error && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}
      <Tarjeta padding="none">
        <div className="card__head card__head--padded">
          <div><h3 className="card__title">{filas ? `${filas.length} pacientes` : 'Pacientes'}</h3><p className="card__sub">Busca por DNI, nombres o apellidos. Clic en una fila para ver su ficha.</p></div>
          <Buscador valor={q} onChange={setQ} placeholder="DNI o nombre…" />
        </div>
        {filas === null ? <TablaEsqueleto columnas={5} />
          : filas.length === 0 ? <Vacio titulo="Sin pacientes" detalle={q ? 'Prueba con otro DNI o nombre.' : 'Registra el primero con «Nuevo paciente».'} icono="user" />
            : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Código</th><th>Documento</th><th>Paciente</th><th>Edad</th><th>WhatsApp</th><th>Consentimiento</th><th>Estado</th></tr></thead>
                  <tbody>
                    {filas.map((p) => (
                      <tr key={p.id} className="is-clickable" onClick={() => void abrir(p.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && void abrir(p.id)}>
                        <td className="mono">{p.codigo}</td>
                        <td>{p.tipoDoc === 'SIN_DOC' ? <span className="t-muted">Sin documento</span> : `${p.tipoDoc} ${p.nroDoc}`}</td>
                        <td><strong>{p.apellidos} {p.nombres}</strong></td>
                        <td>{edad(p.fechaNac)}</td>
                        <td>{p.whatsapp || <span className="t-muted">—</span>}</td>
                        <td>{p.consentimientoDatos ? <Insignia tono="ok" punto>Registrado</Insignia> : <Insignia tono="warn" punto>Pendiente</Insignia>}</td>
                        <td>{p.estado === 'ACTIVO' ? <Insignia tono="ok">Activo</Insignia> : <Insignia tono="neutral">Inactivo</Insignia>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
      </Tarjeta>

      <Dialogo abierto={ficha !== null} titulo={ficha ? `${ficha.apellidos} ${ficha.nombres}` : ''}
        descripcion={ficha ? `${ficha.codigo} · ${ficha.tipoDoc === 'SIN_DOC' ? 'sin documento' : `${ficha.tipoDoc} ${ficha.nroDoc}`}${ficha.fechaNac ? ` · ${edad(ficha.fechaNac)} años` : ''}` : ''}
        onCerrar={() => setFicha(null)}
        acciones={<><Boton onClick={() => setFicha(null)}>Cerrar</Boton>{edita && ficha && <Boton variant="primary" icono="edit" onClick={() => editar(ficha)}>Editar</Boton>}</>}>
        {ficha && (
          <div className="ficha">
            <div className="ficha__bloque">
              <p className="ficha__titulo"><Icon name="user" size={15} /> Contacto</p>
              <dl className="ficha__datos">
                <div><dt>Teléfono</dt><dd>{ficha.telefono || '—'}</dd></div>
                <div><dt>WhatsApp</dt><dd>{ficha.whatsapp || '—'}{ficha.consentimientoWhatsapp ? ' · acepta avisos' : ''}</dd></div>
                <div><dt>Correo</dt><dd>{ficha.email || '—'}</dd></div>
                <div><dt>Dirección</dt><dd>{ficha.direccion || '—'}</dd></div>
                {ficha.apoderadoNombre && <div><dt>Apoderado</dt><dd>{ficha.apoderadoNombre}{ficha.apoderadoDoc ? ` · ${ficha.apoderadoDoc}` : ''}</dd></div>}
              </dl>
            </div>
            <div className={`ficha__bloque ficha__bloque--salud ${ficha.alergias ? 'tiene-alergias' : ''}`}>
              <p className="ficha__titulo"><Icon name="alert" size={15} /> Alergias y observaciones</p>
              <p className="ficha__texto">{ficha.alergias ? <><b>Alergias:</b> {ficha.alergias}</> : <span className="t-muted">Sin alergias registradas.</span>}</p>
              {ficha.observaciones && <p className="ficha__texto"><b>Observaciones:</b> {ficha.observaciones}</p>}
            </div>
            <div className="ficha__bloque">
              <p className="ficha__titulo"><Icon name="shield" size={15} /> Consentimiento (Ley N.° 29733)</p>
              <p className="ficha__texto">{ficha.consentimientoDatos
                ? `Registrado el ${fechaHora(ficha.consentimientoEn!)}${ficha.consentimientoPor ? ` por ${ficha.consentimientoPor}` : ''}.`
                : 'Pendiente: sin consentimiento no se guardan datos de salud ni se envían avisos por WhatsApp.'}</p>
            </div>
            {(mensajes.length > 0 || (ficha.consentimientoWhatsapp && ficha.whatsapp && puede('whatsapp.enviar'))) && (
              <div className="ficha__bloque">
                <p className="ficha__titulo"><Icon name="bell" size={15} /> WhatsApp</p>
                {ficha.consentimientoWhatsapp && ficha.whatsapp && puede('whatsapp.enviar') && (
                  <Boton size="sm" onClick={() => void enviarWhatsapp({ tipo: 'RECORDATORIO', pacienteId: ficha.id }).then(() => api<typeof mensajes>(`/pacientes/${ficha.id}/mensajes`).then(setMensajes)).catch((e: Error) => setError(e.message))}>Enviar recordatorio de recompra</Boton>)}
                {mensajes.length > 0 && <ul className="historial">{mensajes.slice(0, 6).map((m, i) => (
                  <li key={i}><span className="historial__punto" aria-hidden /><div className="historial__txt"><b>{fechaHora(m.creadoEn)} · {m.enviadoPor}</b><small>{m.texto}</small></div></li>))}</ul>}
              </div>
            )}
            {historial !== null && (
              <div className="ficha__bloque">
                <p className="ficha__titulo"><Icon name="recipe" size={15} /> Historial de recetas</p>
                {historial.length === 0 ? <p className="ficha__texto t-muted">Aún no tiene recetas.</p> : (
                  <ul className="historial">
                    {historial.slice(0, 8).map((r, i) => (
                      <li key={r.id} className={i === 0 ? 'is-ultima' : ''}>
                        <span className="historial__punto" aria-hidden />
                        <div className="historial__txt">
                          <b>{r.codigo} · {fechaDia(r.fechaReceta)}</b> <Insignia tono={ESTADO_RECETA[r.estado]?.tono ?? 'neutral'}>{ESTADO_RECETA[r.estado]?.texto ?? r.estado}</Insignia>
                          <small>{r.medico ?? 'Sin médico'} · {r.resumen}</small>
                        </div>
                        <span className="acciones-fila">
                          <Boton size="sm" variant="ghost" onClick={() => navegar(`/atencion/recetas?id=${r.id}`)}>Ver</Boton>
                          {puede('recetas_medicas.registrar') && r.estado !== 'ANULADA' && <Boton size="sm" icono="sync" onClick={() => navegar(`/atencion?repetir=${r.id}`)}>Repetir</Boton>}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </Dialogo>

      <Dialogo abierto={form !== null} titulo={form?.id ? 'Editar paciente' : 'Nuevo paciente'}
        descripcion="Los datos de salud solo se guardan si el paciente dio su consentimiento."
        onCerrar={() => !guardando && setForm(null)}
        acciones={<><Boton onClick={() => setForm(null)} disabled={guardando}>Cancelar</Boton>
          <Boton variant="primary" disabled={guardando || !form?.nombres.trim()} onClick={() => void guardar()}>{guardando ? 'Guardando…' : 'Guardar'}</Boton></>}>
        {form && (
          <div className="form form--compacto">
            {errForm && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {errForm}</p>}
            <div className="form__fila">
              <label className="field"><span className="field__label">Documento</span>
                <select className="field__input" value={form.tipoDoc} onChange={(e) => set('tipoDoc', e.target.value)}>
                  <option value="DNI">DNI</option><option value="CE">Carné de extranjería</option><option value="PASAPORTE">Pasaporte</option><option value="SIN_DOC">Sin documento (menor)</option>
                </select></label>
              <label className="field"><span className="field__label">Número</span>
                <input className="field__input mono" disabled={form.tipoDoc === 'SIN_DOC'} maxLength={15} value={form.nroDoc}
                  onChange={(e) => set('nroDoc', form.tipoDoc === 'DNI' ? e.target.value.replace(/\D/g, '').slice(0, 8) : e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} /></label>
            </div>
            <div className="form__fila">
              <label className="field"><span className="field__label">Nombres</span><input className="field__input" maxLength={80} value={form.nombres} onChange={(e) => set('nombres', e.target.value)} /></label>
              <label className="field"><span className="field__label">Apellidos</span><input className="field__input" maxLength={80} value={form.apellidos} onChange={(e) => set('apellidos', e.target.value)} /></label>
            </div>
            <div className="form__fila">
              <label className="field"><span className="field__label">Fecha de nacimiento</span><CampoFecha value={form.fechaNac} onChange={(v) => set('fechaNac', v)} /></label>
              <label className="field"><span className="field__label">Sexo</span>
                <select className="field__input" value={form.sexo} onChange={(e) => set('sexo', e.target.value)}><option value="">—</option><option value="F">Femenino</option><option value="M">Masculino</option></select></label>
            </div>
            <div className="form__fila">
              <label className="field"><span className="field__label">Teléfono</span><input className="field__input" maxLength={30} value={form.telefono} onChange={(e) => set('telefono', e.target.value)} /></label>
              <label className="field"><span className="field__label">WhatsApp</span><input className="field__input" inputMode="numeric" maxLength={15} placeholder="51987654321" value={form.whatsapp} onChange={(e) => set('whatsapp', e.target.value.replace(/\D/g, ''))} /></label>
            </div>
            <div className="form__fila">
              <label className="field"><span className="field__label">Correo</span><input className="field__input" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} /></label>
              <label className="field"><span className="field__label">Dirección</span><input className="field__input" maxLength={200} value={form.direccion} onChange={(e) => set('direccion', e.target.value)} /></label>
            </div>
            <div className="form__fila">
              <label className="field field--ancho"><span className="field__label">Apoderado (si es menor de edad)</span><input className="field__input" maxLength={160} value={form.apoderadoNombre} onChange={(e) => set('apoderadoNombre', e.target.value)} /></label>
              <label className="field field--corto"><span className="field__label">DNI del apoderado</span><input className="field__input" maxLength={15} value={form.apoderadoDoc} onChange={(e) => set('apoderadoDoc', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} /></label>
            </div>
            <p className="form__seccion">Consentimiento y datos de salud</p>
            <label className="check"><input type="checkbox" checked={form.consentimientoDatos}
              onChange={(e) => setForm((f) => f && { ...f, consentimientoDatos: e.target.checked, ...(e.target.checked ? {} : { consentimientoWhatsapp: false }) })} />
              El paciente autoriza el tratamiento de sus datos personales y de salud (Ley N.° 29733)</label>
            <label className="check"><input type="checkbox" disabled={!form.consentimientoDatos} checked={form.consentimientoWhatsapp} onChange={(e) => set('consentimientoWhatsapp', e.target.checked)} />
              Acepta recibir avisos por WhatsApp (preparación lista, recordatorios)</label>
            <label className="field"><span className="field__label">Alergias</span>
              <textarea className="field__input" rows={2} maxLength={1000} disabled={!form.consentimientoDatos} value={form.alergias} onChange={(e) => set('alergias', e.target.value)}
                placeholder={form.consentimientoDatos ? 'Ej. alergia a sulfas, a la lanolina…' : 'Primero registra el consentimiento'} /></label>
            <label className="field"><span className="field__label">Observaciones clínicas</span>
              <textarea className="field__input" rows={2} maxLength={2000} disabled={!form.consentimientoDatos} value={form.observaciones} onChange={(e) => set('observaciones', e.target.value)} /></label>
            {form.id && <label className="field"><span className="field__label">Estado</span>
              <select className="field__input" value={form.estado} onChange={(e) => set('estado', e.target.value)}><option value="ACTIVO">Activo</option><option value="INACTIVO">Inactivo</option></select></label>}
          </div>
        )}
      </Dialogo>
    </>
  );
}
