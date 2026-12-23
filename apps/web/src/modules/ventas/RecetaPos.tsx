import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { money } from '@/core/format';
import { Boton, Insignia, PilaEsqueleto } from '@/ui/primitives';
import { Autocompletar } from '@/ui/Autocompletar';
import { Dialogo } from '@/ui/Dialogo';
import { CampoFecha } from '@/ui/CampoFecha';
import { Icon } from '@/ui/icons';
import { edad, fechaDia, leerArchivo } from '@/modules/atencion/comun';
import { aCuerpo, Composicion, composicionVacia, useListasComposicion, type ComposicionForm } from '@/modules/produccion/Composicion';
import { DetallePreparacion, type Detalle as Det } from '@/modules/produccion/Preparaciones';

export interface PacientePos { id: string; codigo: string; tipoDoc: string; nroDoc: string; nombres: string; apellidos: string; fechaNac: string | null; telefono: string; whatsapp: string;
  apoderadoNombre: string; apoderadoDoc: string; consentimientoDatos: boolean; estado: string }
export interface Prep { id: string; codigo: string; cantidadTotal: string; unidad: string; formula: string; formulaId: string; pacienteId: string | null; paciente: string | null; recetaId: string | null; receta: string | null;
  medicoId: string | null; precioSugerido: string | null; precioOrden: string | null; afectacionIgv: string; estado: string }
interface Atencion { id: string; codigo: string; estado: string; creadoEn: string; precio: number | null; cantidad: number; unidad: string; indicaciones: string; forma: string; texto: string; envase: string;
  medicoId: string | null; medico: string | null; vendida: boolean; tambienLlevo: string | null; inactivos: string[];
  composicion: { envaseId: string | null; sustancias: Array<{ insumoId: string; porcentaje: number }>; baseId: string; cantidad: number; unidad: 'G' | 'ML' | 'UNIDAD' } | null }
interface Medico { id: string; cmp: string; nombres: string; apellidos: string; estado: string }

const VACIO = { tipoDoc: 'DNI', nroDoc: '', nombres: '', apellidos: '', fechaNac: '', telefono: '', apoderadoNombre: '', apoderadoDoc: '', consentimientoDatos: false };
type FormPac = typeof VACIO;
const u = (x: string) => (x === 'UNIDAD' ? ' unid.' : x.toLowerCase());
/** Día de Lima de un instante del servidor. */
const diaLima = (iso: string) => fechaDia(new Date(new Date(iso).getTime() - 5 * 3_600_000).toISOString());
const mensaje = (e: unknown, x: string) => (e instanceof Error ? e.message : x);
/** Enter o espacio en una fila = clic (las flechas las mueve el teclado global). */
export const alTeclear = (fn: () => void) => (e: KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); fn(); } };

/**
 * Pestaña «Receta» del punto de venta: paciente (DNI, nombre o apoderado) → su historial al pie → crear una receta
 * o replicar una anterior. Al registrarla entra sola a la venta, junto con los productos terminados.
 */
export function RecetaPos({ q, setQ, paciente, setPaciente, preps, enCarrito, agregar, recargar }: {
  q: string; setQ: (v: string) => void; paciente: PacientePos | null; setPaciente: (p: PacientePos | null) => void;
  preps: Prep[]; enCarrito: string[]; agregar: (p: Prep) => void; recargar: () => Promise<Prep[]>;
}) {
  const { puede, dataset } = useApp();
  const [lista, setLista] = useState<PacientePos[] | null>(null);
  const [nuevo, setNuevo] = useState<FormPac | null>(null);
  const [historial, setHistorial] = useState<Atencion[] | null>(null);
  const [receta, setReceta] = useState<{ comp: ComposicionForm; indicaciones: string; medicoId: string; origen: Atencion | null } | null>(null);
  const [medicos, setMedicos] = useState<Medico[]>([]);
  const [fotos, setFotos] = useState<File[]>([]);
  const [det, setDet] = useState<Det | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errDlg, setErrDlg] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const [descartar, setDescartar] = useState<Prep | null>(null);
  const [motivo, setMotivo] = useState('');
  const listas = useListasComposicion();
  const texto = q.trim();
  const consultado = useRef('');

  // Médico que todavía no está en la lista: se registra sin salir de la receta (la misma ficha de Médicos, con lo esencial).
  const [medNuevo, setMedNuevo] = useState<{ cmp: string; apellidos: string; nombres: string; especialidad: string } | null>(null);
  const guardarMedico = async () => {
    if (!medNuevo) return;
    const elegir = (id: string) => { setReceta((r) => r && { ...r, medicoId: id }); setMedNuevo(null); setErrDlg(null); };
    const ya = medicos.find((m) => m.cmp === medNuevo.cmp);
    if (ya) { elegir(ya.id); return; } // ese CMP ya existe: se usa, no se duplica
    setTrabajando(true); setErrDlg(null);
    try {
      const m = await api<Medico>('/medicos', { method: 'POST', body: medNuevo });
      setMedicos((l) => [...l, m]); elegir(m.id);
    } catch (e) { setErrDlg(mensaje(e, 'No se pudo guardar el médico.')); } finally { setTrabajando(false); }
  };
  useEffect(() => { api<Medico[]>('/medicos').then((m) => setMedicos(m.filter((x) => x.estado === 'ACTIVO'))).catch(() => {}); }, []);
  useEffect(() => {
    if (paciente || texto.length < 2) { setLista(null); return; }
    let vigente = true;
    const t = setTimeout(() => {
      api<PacientePos[]>(`/pacientes?q=${encodeURIComponent(texto)}`).then((l) => {
        if (!vigente) return;
        // DNI completo y un solo paciente con ese documento: se abre directo.
        const exacto = /^\d{8}$/.test(texto) ? l.filter((p) => p.nroDoc === texto) : [];
        if (exacto.length === 1 && l.length === 1) { setPaciente(exacto[0]); setQ(''); return; }
        setLista(l);
      }).catch((e) => vigente && setError(mensaje(e, 'No se pudo buscar.')));
    }, 200);
    return () => { vigente = false; clearTimeout(t); };
  }, [texto, paciente]);

  const cargarHistorial = (id: string) => api<Atencion[]>(`/pos/pacientes/${id}/historial`).then(setHistorial).catch((e) => { setHistorial([]); setError(mensaje(e, 'No se pudo leer el historial.')); });
  useEffect(() => { setHistorial(null); setError(null); if (paciente) void cargarHistorial(paciente.id); }, [paciente?.id]);

  /* ------------------------------------------------------------- paciente nuevo */
  const abrirNuevo = () => {
    setErrDlg(null); consultado.current = '';
    const dni = /^\d{8}$/.test(texto);
    setNuevo({ ...VACIO, ...(dni ? { nroDoc: texto } : { nombres: /^\d+$/.test(texto) ? '' : texto.toUpperCase() }) });
  };
  // Con el DNI completo se buscan los nombres. Un menor nunca aparece en esas fuentes: se escribe a mano y queda guardado.
  useEffect(() => {
    const dni = nuevo?.tipoDoc === 'DNI' && /^\d{8}$/.test(nuevo.nroDoc) ? nuevo.nroDoc : '';
    if (!dni || consultado.current === dni || !puede('consultas.documento')) return;
    consultado.current = dni;
    api<{ nombre: string; fuente: string }>(`/consultas/dni/${dni}`).then((d) => {
      // El padrón escribe «PATERNO MATERNO NOMBRES»; se puede corregir antes de guardar.
      const p = d.nombre.split(/\s+/), padron = d.fuente.startsWith('Padrón') && p.length >= 3;
      setNuevo((f) => (f && f.nroDoc === dni && !f.nombres.trim() ? { ...f, nombres: padron ? p.slice(2).join(' ') : d.nombre, apellidos: padron ? p.slice(0, 2).join(' ') : f.apellidos } : f));
    }).catch(() => {});
  }, [nuevo?.tipoDoc, nuevo?.nroDoc]);
  const menor = nuevo?.fechaNac ? (edad(nuevo.fechaNac) ?? 99) < 18 : false;
  const guardarPaciente = async () => {
    if (!nuevo) return;
    setTrabajando(true); setErrDlg(null);
    try {
      const r = await api<{ id: string }>('/pacientes', { method: 'POST', body: nuevo });
      setPaciente(await api<PacientePos>(`/pacientes/${r.id}`)); setNuevo(null); setQ('');
    } catch (e) { setErrDlg(mensaje(e, 'No se pudo guardar el paciente.')); } finally { setTrabajando(false); }
  };

  /* ------------------------------------------------------------ crear o replicar */
  const abrirReceta = (h: Atencion | null) => {
    setErrDlg(null); setFotos([]); setAviso(null); setMedNuevo(null);
    const c = h?.composicion;
    setReceta({ origen: h, indicaciones: h?.indicaciones ?? '', medicoId: h?.medicoId && medicos.some((m) => m.id === h.medicoId) ? h.medicoId : '',
      comp: c ? { envaseId: c.envaseId ?? '', sustancias: c.sustancias.map((s) => ({ insumoId: s.insumoId, porcentaje: String(s.porcentaje) })), baseId: c.baseId, cantidad: String(c.cantidad), unidad: c.unidad,
        precio: h!.precio ? String(h!.precio) : '' } : composicionVacia() });
  };
  const registrar = async () => {
    if (!receta || !paciente) return;
    if (medNuevo) { setErrDlg('Guarda el médico nuevo o cancélalo antes de registrar la receta.'); return; }
    const c = aCuerpo(receta.comp, listas);
    if ('error' in c) { setErrDlg(c.error); return; }
    if (!(Number(receta.comp.precio) > 0)) { setErrDlg('Indica el precio de la receta.'); return; }
    setTrabajando(true); setErrDlg(null);
    let r: { recetaId: string; preparacionId: string; codigo: string; estado: string };
    try {
      r = await api('/pos/recetas', { method: 'POST', body: { pacienteId: paciente.id, medicoId: receta.medicoId || null, indicaciones: receta.indicaciones, composicion: c.composicion, repiteDe: receta.origen?.id ?? null } });
    } catch (e) { setErrDlg(mensaje(e, 'No se pudo registrar la receta.')); setTrabajando(false); return; }
    // Desde aquí la receta ya existe: un fallo con la foto se avisa, pero no se vuelve a registrar.
    setReceta(null);
    let extra = '';
    for (const f of fotos) {
      try { await api(`/recetas-medicas/${r.recetaId}/archivos`, { method: 'POST', body: { archivo: await leerArchivo(f), nombre: f.name } }); }
      catch (e) { extra = ` La foto ${f.name} no se guardó (${mensaje(e, 'error')}): súbela desde Recetas médicas.`; }
    }
    const p = (await recargar()).find((x) => x.id === r.preparacionId);
    if (p) agregar(p);
    setAviso(`${r.codigo} registrada y agregada a la venta.${r.estado === 'PREPARADA' ? ' Puedes cobrarla ya; imprimir la etiqueta y entregar esperan que la aprueben.' : ''}${extra}`);
    void cargarHistorial(paciente.id);
    // La etiqueta con lo recién registrado se abre sola: nadie tiene que ir a buscarla.
    void verDetalle(r.preparacionId);
    setTrabajando(false);
  };
  const verDetalle = (id: string) => api<Det>(`/preparaciones/${id}`).then(setDet).catch((e) => setError(mensaje(e, 'No se pudo abrir la preparación.')));
  const quitar = async () => {
    if (!descartar) return;
    setTrabajando(true); setErrDlg(null);
    try { await api(`/pos/recetas/${descartar.id}/descartar`, { method: 'POST', body: { motivo } }); setDescartar(null); setMotivo(''); await recargar(); if (paciente) void cargarHistorial(paciente.id); }
    catch (e) { setErrDlg(mensaje(e, 'No se pudo descartar.')); } finally { setTrabajando(false); }
  };

  const crea = puede('recetas_medicas.registrar');
  const porCobrar = preps.filter((p) => !paciente || p.pacienteId === paciente.id);
  const set = <K extends keyof FormPac>(k: K, v: FormPac[K]) => setNuevo((f) => f && { ...f, [k]: v });
  const doc = (p: PacientePos) => (p.tipoDoc === 'SIN_DOC' ? 'Sin documento' : `${p.tipoDoc} ${p.nroDoc}`);
  const anios = (f: string | null) => { const n = edad(f); return n === null ? '' : `${n} año${n === 1 ? '' : 's'}`; };

  return (
    <div className="rx">
      {error && <p className="form__error" role="alert"><Icon name="alert" size={14} /> {error}</p>}
      {aviso && <p className="form__ok" role="status">{aviso}</p>}

      {paciente ? (
        <>
          <div className="rx__paciente">
            <span className="atencion__avatar">{(paciente.nombres[0] ?? '') + (paciente.apellidos[0] ?? '')}</span>
            <div className="rx__datos">
              <b>{paciente.apellidos} {paciente.nombres}</b>
              <small>{[doc(paciente), paciente.fechaNac && `${fechaDia(paciente.fechaNac)} · ${anios(paciente.fechaNac)}`, paciente.telefono && `Tel. ${paciente.telefono}`].filter(Boolean).join(' · ')}</small>
              {paciente.apoderadoNombre && <small>Apoderado: {paciente.apoderadoNombre}{paciente.apoderadoDoc ? ` · ${paciente.apoderadoDoc}` : ''}</small>}
            </div>
            <Boton size="sm" onClick={() => { setPaciente(null); setAviso(null); }}>Cambiar</Boton>
            {crea && <Boton variant="primary" size="sm" icono="plus" disabled={!paciente.consentimientoDatos} onClick={() => abrirReceta(null)}>Crear receta</Boton>}
          </div>
          {!paciente.consentimientoDatos && <p className="form__error"><Icon name="alert" size={14} /> Falta su autorización de datos: regístrala en Maestros → Pacientes para poder crear recetas.</p>}
          <p className="pos__rotulo">Historial de recetas</p>
          {historial === null ? <PilaEsqueleto /> : historial.length === 0 ? <p className="rx__vacio">Todavía no tiene recetas preparadas.</p> : (
            <div className="table-wrap rx__tabla"><table className="table">
              <thead><tr><th>Fecha</th><th>Receta</th><th className="t-right">Precio</th><th><span className="sr-only">Acciones</span></th></tr></thead>
              <tbody>{historial.map((h) => (
                <tr key={h.id}>
                  <td className="t-nowrap">{diaLima(h.creadoEn)}<br /><small className="t-muted">{h.codigo}</small></td>
                  <td><b>{h.forma} {h.cantidad}{u(h.unidad)}</b> <span>{h.texto}</span>
                    <small className="rx__extra">{[h.envase, h.medico && `Dr(a). ${h.medico}`, h.tambienLlevo && `También llevó: ${h.tambienLlevo}`].filter(Boolean).join(' · ')}</small>
                    {h.estado === 'PREPARADA' && <Insignia tono="warn">Por aprobar</Insignia>}{!h.vendida && <> <Insignia tono="info">Sin cobrar</Insignia></>}</td>
                  <td className="t-right t-nowrap">{h.precio !== null ? money(h.precio) : '—'}</td>
                  <td className="t-right t-nowrap">
                    <Boton size="sm" variant="ghost" onClick={() => void verDetalle(h.id)}>Etiqueta</Boton>
                    {crea && <Boton size="sm" icono="sync" disabled={!h.composicion || !paciente.consentimientoDatos} title={h.composicion ? 'Crea una receta igual; puedes cambiar lo que quieras' : 'Usa una fórmula maestra: repítela desde Recetas médicas'} onClick={() => abrirReceta(h)}>Replicar</Boton>}
                  </td>
                </tr>))}</tbody>
            </table></div>)}
        </>
      ) : texto.length >= 2 ? (
        lista === null ? <PilaEsqueleto /> : (
          <>
            {lista.length > 0 && (
              <div className="table-wrap rx__tabla"><table className="table">
                <thead><tr><th>Paciente</th><th>Documento</th><th>Edad</th><th>Apoderado</th></tr></thead>
                <tbody>{lista.slice(0, 50).map((p) => { const ir = () => { setPaciente(p); setQ(''); }; return (
                  <tr key={p.id} className="is-clickable" tabIndex={0} onClick={ir} onKeyDown={alTeclear(ir)}>
                    <td><b>{p.apellidos} {p.nombres}</b></td><td className="t-nowrap">{doc(p)}</td><td className="t-nowrap">{anios(p.fechaNac) || '—'}</td><td>{p.apoderadoNombre || <span className="t-muted">—</span>}</td>
                  </tr>); })}</tbody>
              </table></div>)}
            <div className="rx__nuevo">
              <span>{lista.length ? '¿No está en la lista?' : 'No hay ningún paciente con ese dato.'}</span>
              {puede('pacientes.gestionar') && <Boton variant={lista.length ? 'secondary' : 'primary'} size="sm" icono="plus" onClick={abrirNuevo}>Registrar paciente</Boton>}
            </div>
          </>)
      ) : <p className="rx__vacio"><Icon name="user" size={22} /> Escribe el DNI o el nombre del paciente. Si es menor, también sirve el DNI o el nombre de quien lo trae.</p>}

      {porCobrar.length > 0 && (
        <>
          <p className="pos__rotulo">Recetas por cobrar</p>
          <div className="table-wrap rx__tabla"><table className="table"><tbody>{porCobrar.map((p) => { const ya = enCarrito.includes(p.id); return (
            <tr key={p.id} className={ya ? '' : 'is-clickable'} tabIndex={0} onClick={() => !ya && agregar(p)} onKeyDown={alTeclear(() => !ya && agregar(p))}>
              <td><b>{p.formula}</b><small className="rx__extra">{p.codigo} · {p.paciente}{p.estado === 'PREPARADA' ? ' · por aprobar' : ''}</small></td>
              <td className="t-right t-nowrap">{p.precioSugerido || p.precioOrden ? money(Number(p.precioSugerido || p.precioOrden)) : 'precio a indicar'}</td>
              {/* La fila también agrega: sin esto, un clic en el botón contaba dos veces. */}
              <td className="t-right t-nowrap" onClick={(e) => e.stopPropagation()}>{ya ? <Insignia tono="ok">En la venta</Insignia> : <>
                <Boton size="sm" variant="ghost" title="Quitar una receta mal digitada" onClick={() => { setErrDlg(null); setMotivo(''); setDescartar(p); }}>Descartar</Boton><Boton size="sm" icono="plus" onClick={() => agregar(p)}>Agregar</Boton></>}</td>
            </tr>); })}</tbody></table></div>
        </>)}

      <Dialogo abierto={nuevo !== null} titulo="Registrar paciente" onCerrar={() => !trabajando && setNuevo(null)}
        acciones={<><Boton onClick={() => setNuevo(null)} disabled={trabajando}>Cancelar</Boton>
          <Boton variant="primary" icono="check" disabled={trabajando || !nuevo?.nombres.trim() || !nuevo.consentimientoDatos} onClick={() => void guardarPaciente()}>{trabajando ? 'Guardando…' : 'Guardar paciente'}</Boton></>}>
        {nuevo && (
          <div className="form form--compacto">
            {errDlg && <p className="form__error" role="alert"><Icon name="alert" size={14} /> {errDlg}</p>}
            <div className="form__fila">
              <label className="field field--corto"><span className="field__label">Documento</span>
                <select className="field__input" value={nuevo.tipoDoc} onChange={(e) => setNuevo({ ...nuevo, tipoDoc: e.target.value, ...(e.target.value === 'SIN_DOC' ? { nroDoc: '' } : {}) })}>
                  <option value="DNI">DNI</option><option value="CE">Carné de extranjería</option><option value="PASAPORTE">Pasaporte</option><option value="SIN_DOC">Sin documento</option></select></label>
              <label className="field field--corto"><span className="field__label">Número</span>
                <input className="field__input" disabled={nuevo.tipoDoc === 'SIN_DOC'} maxLength={15} value={nuevo.nroDoc} onChange={(e) => set('nroDoc', nuevo.tipoDoc === 'DNI' ? e.target.value.replace(/\D/g, '').slice(0, 8) : e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} /></label>
              <label className="field field--corto"><span className="field__label">Fecha de nacimiento{nuevo.fechaNac && ` · ${anios(nuevo.fechaNac)}`}</span><CampoFecha value={nuevo.fechaNac} onChange={(v) => set('fechaNac', v)} /></label>
            </div>
            <div className="form__fila">
              <label className="field"><span className="field__label">Apellidos</span><input className="field__input" maxLength={80} value={nuevo.apellidos} onChange={(e) => set('apellidos', e.target.value)} /></label>
              <label className="field"><span className="field__label">Nombres</span><input className="field__input" maxLength={80} value={nuevo.nombres} onChange={(e) => set('nombres', e.target.value)} /></label>
              <label className="field field--corto"><span className="field__label">Teléfono</span><input className="field__input" inputMode="tel" maxLength={30} value={nuevo.telefono} onChange={(e) => set('telefono', e.target.value)} /></label>
            </div>
            {(menor || nuevo.tipoDoc === 'SIN_DOC') && (
              <div className="form__fila">
                <label className="field field--ancho"><span className="field__label">Apoderado (quien lo trae)</span><input className="field__input" maxLength={160} value={nuevo.apoderadoNombre} onChange={(e) => set('apoderadoNombre', e.target.value)} placeholder="Nombre del papá, la mamá o el tutor" /></label>
                <label className="field field--corto"><span className="field__label">DNI del apoderado</span><input className="field__input" maxLength={15} value={nuevo.apoderadoDoc} onChange={(e) => set('apoderadoDoc', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} /></label>
              </div>)}
            <label className="check"><input type="checkbox" checked={nuevo.consentimientoDatos} onChange={(e) => set('consentimientoDatos', e.target.checked)} />
              {menor ? 'El apoderado' : 'El paciente'} autoriza guardar sus datos personales y de salud (Ley N.° 29733)</label>
          </div>)}
      </Dialogo>

      <Dialogo abierto={receta !== null} titulo={receta?.origen ? `Replicar ${receta.origen.codigo}` : 'Crear receta'}
        descripcion={paciente ? `${paciente.apellidos} ${paciente.nombres}${paciente.fechaNac ? ` · ${anios(paciente.fechaNac)}` : ''}${receta?.origen ? ` · la del ${diaLima(receta.origen.creadoEn)} costó ${receta.origen.precio !== null ? money(receta.origen.precio) : '—'}` : ''}` : ''}
        onCerrar={() => !trabajando && setReceta(null)}
        acciones={<><Boton onClick={() => setReceta(null)} disabled={trabajando}>Cancelar</Boton>
          <Boton variant="primary" icono="check" disabled={trabajando} onClick={() => void registrar()}>{trabajando && !medNuevo ? 'Registrando…' : 'Registrar y agregar a la venta'}</Boton></>}>
        {receta && (
          <div className="form form--compacto rx__form">
            {errDlg && <p className="form__error" role="alert"><Icon name="alert" size={14} /> {errDlg}</p>}
            {receta.origen && receta.origen.inactivos.length > 0 && <p className="form__error"><Icon name="alert" size={14} /> Ya no está activo: {receta.origen.inactivos.join(', ')}. Elige otro.</p>}
            <Composicion valor={receta.comp} onChange={(comp) => setReceta({ ...receta, comp })} />
            <div className="form__fila">
              <label className="field field--ancho"><span className="field__label">Indicaciones (salen en la etiqueta)</span><input className="field__input" maxLength={500} value={receta.indicaciones} onChange={(e) => setReceta({ ...receta, indicaciones: e.target.value })} placeholder="Ej. Aplicar dos veces al día en la zona afectada" /></label>
            </div>
            <div className="field"><span className="field__label">Médico (opcional)</span>
              <div className="form__fila rx__medico">
                <Autocompletar opciones={medicos.map((m) => ({ id: m.id, texto: `${m.apellidos} ${m.nombres}`.trim(), detalle: `CMP ${m.cmp}` }))} valor={receta.medicoId}
                  onChange={(medicoId) => setReceta((r) => r && { ...r, medicoId })} ariaLabel="Médico" placeholder="Busca por nombre o CMP" vacio="No está: regístralo con «Nuevo médico»" />
                {puede('medicos.gestionar') && !medNuevo && <Boton icono="plus" onClick={() => { setErrDlg(null); setMedNuevo({ cmp: '', apellidos: '', nombres: '', especialidad: 'Dermatología' }); }}>Nuevo médico</Boton>}
              </div></div>
            {medNuevo && (
              <div className="rx__medico-nuevo">
                <div className="form__fila">
                  <label className="field field--corto"><span className="field__label">CMP</span><input className="field__input" autoFocus inputMode="numeric" maxLength={7} value={medNuevo.cmp} onChange={(e) => setMedNuevo({ ...medNuevo, cmp: e.target.value.replace(/\D/g, '') })} /></label>
                  <label className="field"><span className="field__label">Apellidos</span><input className="field__input" maxLength={80} value={medNuevo.apellidos} onChange={(e) => setMedNuevo({ ...medNuevo, apellidos: e.target.value })} /></label>
                  <label className="field"><span className="field__label">Nombres</span><input className="field__input" maxLength={80} value={medNuevo.nombres} onChange={(e) => setMedNuevo({ ...medNuevo, nombres: e.target.value })} /></label>
                  <label className="field"><span className="field__label">Especialidad</span><input className="field__input" maxLength={80} value={medNuevo.especialidad} onChange={(e) => setMedNuevo({ ...medNuevo, especialidad: e.target.value })} /></label>
                </div>
                <div className="acciones-fila">
                  <Boton size="sm" disabled={trabajando} onClick={() => { setMedNuevo(null); setErrDlg(null); }}>Cancelar</Boton>
                  <Boton size="sm" variant="primary" icono="check" disabled={trabajando || medNuevo.cmp.length < 3 || medNuevo.nombres.trim().length < 2} onClick={() => void guardarMedico()}>Guardar y usar este médico</Boton>
                </div>
              </div>)}
            <label className="field"><span className="field__label">Foto o PDF de la receta (opcional)</span>
              <input className="field__input rx__foto" type="file" accept="image/png,image/jpeg,image/webp,application/pdf" multiple onChange={(e) => setFotos(Array.from(e.target.files ?? []).slice(0, 5))} /></label>
          </div>)}
      </Dialogo>

      <Dialogo abierto={descartar !== null} titulo={`Descartar ${descartar?.codigo ?? ''}`} descripcion="Para una receta mal digitada que todavía no se cobró. Lo que descontó del almacén vuelve."
        onCerrar={() => !trabajando && setDescartar(null)}
        acciones={<><Boton onClick={() => setDescartar(null)}>Cancelar</Boton><Boton variant="danger" disabled={trabajando || motivo.trim().length < 5} onClick={() => void quitar()}>Descartar</Boton></>}>
        {errDlg && <p className="form__error" role="alert">{errDlg}</p>}
        <label className="field"><span className="field__label">Motivo</span><input className="field__input" maxLength={300} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej. porcentaje mal escrito" /></label>
      </Dialogo>

      {det && <DetallePreparacion verCosto={puede('costos.ver')} igv={dataset.negocio.igv} key={`${det.id}-${det.estado}-${det.impresiones.length}`} det={det} onCerrar={() => setDet(null)} onCambio={async () => { await verDetalle(det.id); await recargar(); if (paciente) await cargarHistorial(paciente.id); }} />}
    </div>
  );
}
