import { useEffect, useState } from 'react';
import { api, useClaveMinima } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Encabezado, Insignia, Vacio, PilaEsqueleto } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { fechaHora } from '@/core/format';

interface Empresa {
  id: string; ruc: string; razonSocial: string; nombreComercial: string; baseDatos: string; color: string;
  estado: 'CREANDO' | 'ACTIVA' | 'SUSPENDIDA' | 'ERROR'; matriz: boolean; detalleError: string; creadoPor: string; creadoEn: string;
}

const VACIA = { id: '', ruc: '', razonSocial: '', nombreComercial: '', color: '#185991', adminNombre: '', adminUsuario: '', adminClave: '', adminEmail: '' };
const COLORES = ['#185991', '#0F3A63', '#2E86C1', '#3C8D40', '#5B4B9A', '#C0392B', '#E0A100', '#0B7285'];
const TONO: Record<Empresa['estado'], 'ok' | 'warn' | 'danger' | 'info'> = { ACTIVA: 'ok', SUSPENDIDA: 'warn', ERROR: 'danger', CREANDO: 'info' };
const ETIQUETA: Record<Empresa['estado'], string> = { ACTIVA: 'Activa', SUSPENDIDA: 'Suspendida', ERROR: 'Alta incompleta', CREANDO: 'Creando…' };
const iniciales = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();

/**
 * Empresas: cada una es una razón social con su propia base de datos (datos fiscales y de pacientes
 * nunca se mezclan). Al crearla nace con su agencia principal, sus almacenes y su primer Administrador.
 */
export function Empresas() {
  const { empresa: actual } = useApp();
  const claveMin = useClaveMinima();
  const [lista, setLista] = useState<Empresa[] | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [form, setForm] = useState<typeof VACIA | null>(null);
  const [edicion, setEdicion] = useState<Empresa | null>(null);
  const [confirmar, setConfirmar] = useState<Empresa | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);

  const cargar = () => api<Empresa[]>('/empresas').then((l) => { setLista(l); setErrorCarga(null); }).catch((e: Error) => setErrorCarga(e.message));
  useEffect(() => { void cargar(); }, []);

  const ejecutar = async (fn: () => Promise<unknown>, cerrar: () => void) => {
    setTrabajando(true); setError(null);
    try { await fn(); cerrar(); await cargar(); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar.'); await cargar(); }
    finally { setTrabajando(false); }
  };

  const crear = () => form && ejecutar(() => api('/empresas', { method: 'POST', body: {
    ruc: form.ruc.trim(), razonSocial: form.razonSocial, nombreComercial: form.nombreComercial, color: form.color,
    ...(form.id.trim() ? { id: form.id.trim() } : {}),
    admin: { nombre: form.adminNombre, usuario: form.adminUsuario, clave: form.adminClave, email: form.adminEmail },
  } }), () => setForm(null));

  const guardar = () => edicion && ejecutar(() => api(`/empresas/${edicion.id}`, { method: 'PATCH', body: {
    ruc: edicion.ruc.trim(), razonSocial: edicion.razonSocial, nombreComercial: edicion.nombreComercial, color: edicion.color,
  } }), () => setEdicion(null));

  const alternarEstado = () => confirmar && ejecutar(() => api(`/empresas/${confirmar.id}`, { method: 'PATCH', body: {
    estado: confirmar.estado === 'ACTIVA' ? 'SUSPENDIDA' : 'ACTIVA',
  } }), () => setConfirmar(null));

  const reintentar = (e: Empresa) => ejecutar(() => api(`/empresas/${e.id}/reintentar`, { method: 'POST', body: {} }), () => undefined);

  const activas = lista?.filter((e) => e.estado === 'ACTIVA').length ?? 0;
  const set = (k: keyof typeof VACIA, v: string) => setForm((f) => f && { ...f, [k]: v });

  return (
    <>
      <Encabezado titulo="Empresas"
        descripcion="Cada empresa (RUC) trabaja en su propia base de datos, con sus agencias, usuarios, inventario y comprobantes."
        acciones={<Boton variant="primary" icono="plus" onClick={() => { setError(null); setForm({ ...VACIA }); }}>Nueva empresa</Boton>} />

      {error && !form && !edicion && !confirmar && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}

      {errorCarga ? <Vacio titulo="No se pudo cargar" detalle={errorCarga} onReintentar={() => void cargar()} />
        : lista === null ? <PilaEsqueleto lineas={4} />
          : (
            <>
              <p className="empresas__resumen">{lista.length} {lista.length === 1 ? 'empresa' : 'empresas'} · {activas} activas · estás en <b>{actual.nombre}</b></p>
              <div className="empresas">
                {lista.map((e) => (
                  <article key={e.id} className={`empresa-card empresa-card--${e.estado.toLowerCase()}`} style={{ '--empresa-color': e.color } as React.CSSProperties}>
                    <div className="empresa-card__banda" aria-hidden />
                    <header className="empresa-card__cabeza">
                      <span className="empresa-card__avatar">{iniciales(e.nombreComercial)}</span>
                      <div>
                        <h3>{e.nombreComercial}</h3>
                        <p>{e.razonSocial}</p>
                      </div>
                    </header>
                    <dl className="empresa-card__datos">
                      <div><dt>RUC</dt><dd className="mono">{e.ruc}</dd></div>
                      <div><dt>Identificador</dt><dd className="mono">{e.id}</dd></div>
                      <div><dt>Base de datos</dt><dd className="mono">{e.baseDatos}</dd></div>
                      <div><dt>Alta</dt><dd>{fechaHora(e.creadoEn)}{e.creadoPor ? ` · ${e.creadoPor}` : ''}</dd></div>
                    </dl>
                    {e.estado === 'ERROR' && e.detalleError && <p className="empresa-card__error"><Icon name="alert" size={14} /> {e.detalleError}</p>}
                    <footer className="empresa-card__pie">
                      <span className="empresa-card__chips">
                        <Insignia tono={TONO[e.estado]} punto>{ETIQUETA[e.estado]}</Insignia>
                        {e.matriz && <Insignia tono="info">Principal</Insignia>}
                      </span>
                      <span className="acciones-fila">
                        {(e.estado === 'ERROR' || e.estado === 'CREANDO') && <Boton size="sm" icono="sync" disabled={trabajando} onClick={() => void reintentar(e)}>Reintentar</Boton>}
                        {(e.estado === 'ACTIVA' || e.estado === 'SUSPENDIDA') && <Boton size="sm" variant="ghost" icono="edit" onClick={() => { setError(null); setEdicion({ ...e }); }}>Editar</Boton>}
                        {!e.matriz && (e.estado === 'ACTIVA' || e.estado === 'SUSPENDIDA') && (
                          <Boton size="sm" variant={e.estado === 'ACTIVA' ? 'ghost' : 'secondary'} onClick={() => { setError(null); setConfirmar(e); }}>
                            {e.estado === 'ACTIVA' ? 'Suspender' : 'Reactivar'}
                          </Boton>
                        )}
                      </span>
                    </footer>
                  </article>
                ))}
              </div>
            </>
          )}

      <Dialogo abierto={form !== null} titulo="Nueva empresa"
        descripcion="Se crea su base de datos, su agencia principal con almacenes y su primer Administrador. Tarda unos segundos."
        onCerrar={() => !trabajando && setForm(null)}
        acciones={<><Boton onClick={() => setForm(null)} disabled={trabajando}>Cancelar</Boton>
          <Boton variant="primary" icono="building" disabled={trabajando || !form?.ruc || !form?.razonSocial || !form?.nombreComercial || !form?.adminNombre || !form?.adminUsuario || !form?.adminClave}
            onClick={() => void crear()}>{trabajando ? 'Creando la base…' : 'Crear empresa'}</Boton></>}>
        {form && (
          <div className="form form--compacto">
            {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
            <p className="form__seccion">Datos de la empresa</p>
            <div className="form__fila">
              <label className="field"><span className="field__label">RUC</span>
                <input className="field__input mono" inputMode="numeric" maxLength={11} value={form.ruc} onChange={(e) => set('ruc', e.target.value.replace(/\D/g, ''))} placeholder="20xxxxxxxxx" /></label>
              <label className="field"><span className="field__label">Nombre comercial</span>
                <input className="field__input" maxLength={80} value={form.nombreComercial} onChange={(e) => set('nombreComercial', e.target.value)} placeholder="Ej. Dermofarm Arequipa" /></label>
            </div>
            <label className="field"><span className="field__label">Razón social</span>
              <input className="field__input" maxLength={200} value={form.razonSocial} onChange={(e) => set('razonSocial', e.target.value)} placeholder="Como figura en SUNAT" /></label>
            <div className="form__fila">
              <label className="field"><span className="field__label">Identificador (opcional)</span>
                <input className="field__input mono" maxLength={30} value={form.id} onChange={(e) => set('id', e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))} placeholder="se genera del nombre" />
                <span className="field__ayuda">Minúsculas, números y guion bajo. No cambia después.</span></label>
              <div className="field"><span className="field__label">Color de marca</span>
                <div className="colores" role="radiogroup" aria-label="Color de marca">
                  {COLORES.map((c) => <button key={c} type="button" role="radio" aria-checked={form.color === c} aria-label={c}
                    className={`colores__item ${form.color === c ? 'is-activo' : ''}`} style={{ background: c }} onClick={() => set('color', c)} />)}
                </div></div>
            </div>
            <p className="form__seccion">Primer Administrador de la empresa</p>
            <div className="form__fila">
              <label className="field"><span className="field__label">Nombre completo</span>
                <input className="field__input" maxLength={120} value={form.adminNombre} onChange={(e) => set('adminNombre', e.target.value)} /></label>
              <label className="field"><span className="field__label">Usuario</span>
                <input className="field__input" maxLength={40} value={form.adminUsuario} onChange={(e) => set('adminUsuario', e.target.value.toLowerCase())} placeholder="nombre.apellido" /></label>
            </div>
            <div className="form__fila">
              <label className="field"><span className="field__label">Contraseña inicial</span>
                <input className="field__input" type="text" autoComplete="new-password" value={form.adminClave} onChange={(e) => set('adminClave', e.target.value)} placeholder={`mínimo ${claveMin} caracteres`} /></label>
              <label className="field"><span className="field__label">Correo (opcional)</span>
                <input className="field__input" type="email" value={form.adminEmail} onChange={(e) => set('adminEmail', e.target.value)} /></label>
            </div>
            <p className="field__ayuda">Ese usuario entra eligiendo esta empresa en la pantalla de ingreso. Los usuarios de otras empresas no existen en ella.</p>
          </div>
        )}
      </Dialogo>

      <Dialogo abierto={edicion !== null} titulo={`Editar · ${edicion?.nombreComercial ?? ''}`}
        descripcion="La base de datos no cambia. El nombre comercial y el RUC también se usan en su marca y comprobantes."
        onCerrar={() => setEdicion(null)}
        acciones={<><Boton onClick={() => setEdicion(null)}>Cancelar</Boton>
          <Boton variant="primary" disabled={trabajando} onClick={() => void guardar()}>{trabajando ? 'Guardando…' : 'Guardar'}</Boton></>}>
        {edicion && (
          <div className="form form--compacto">
            {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
            <label className="field"><span className="field__label">RUC</span>
              <input className="field__input mono" inputMode="numeric" maxLength={11} value={edicion.ruc} onChange={(e) => setEdicion({ ...edicion, ruc: e.target.value.replace(/\D/g, '') })} /></label>
            <label className="field"><span className="field__label">Nombre comercial</span>
              <input className="field__input" maxLength={80} value={edicion.nombreComercial} onChange={(e) => setEdicion({ ...edicion, nombreComercial: e.target.value })} /></label>
            <label className="field"><span className="field__label">Razón social</span>
              <input className="field__input" maxLength={200} value={edicion.razonSocial} onChange={(e) => setEdicion({ ...edicion, razonSocial: e.target.value })} /></label>
            <div className="field"><span className="field__label">Color de marca</span>
              <div className="colores" role="radiogroup" aria-label="Color de marca">
                {COLORES.map((c) => <button key={c} type="button" role="radio" aria-checked={edicion.color === c} aria-label={c}
                  className={`colores__item ${edicion.color === c ? 'is-activo' : ''}`} style={{ background: c }} onClick={() => setEdicion({ ...edicion, color: c })} />)}
              </div></div>
          </div>
        )}
      </Dialogo>

      <Dialogo abierto={confirmar !== null} titulo={confirmar?.estado === 'ACTIVA' ? `¿Suspender ${confirmar?.nombreComercial}?` : `¿Reactivar ${confirmar?.nombreComercial}?`}
        descripcion={confirmar?.estado === 'ACTIVA'
          ? 'Sus usuarios no podrán ingresar y las sesiones abiertas se cierran en segundos. Sus datos se conservan intactos.'
          : 'Sus usuarios vuelven a poder ingresar.'}
        onCerrar={() => setConfirmar(null)}
        acciones={<><Boton onClick={() => setConfirmar(null)}>Cancelar</Boton>
          <Boton variant={confirmar?.estado === 'ACTIVA' ? 'danger' : 'primary'} disabled={trabajando} onClick={() => void alternarEstado()}>
            {confirmar?.estado === 'ACTIVA' ? 'Suspender' : 'Reactivar'}</Boton></>}>
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
      </Dialogo>
    </>
  );
}
