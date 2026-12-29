import { useEffect, useRef, useState } from 'react';
import demo from '@/config/demo.json';
import {
  ApiError, activarMfa, enrolarMfa, login, verificarMfa, api, listarEmpresasPublicas, empresaRecordada,
  cambiarAgencia, type EmpresaPublica, type SesionOk, type AgenciaSesion,
} from '@/core/api';
import { Boton, BrandMark, Credito, useConfigPublica } from '@/ui/primitives';
import { Icon, type NombreIcono } from '@/ui/icons';
import { FondosIngreso } from './FondosIngreso';
import { Recuperar } from './Recuperar';

/** Mensaje claro para el usuario; nunca revela si el usuario existe. */
function mensajeError(e: unknown, defecto: string): string {
  if (e instanceof ApiError && e.status === 429) return 'Demasiados intentos. Espera un minuto antes de volver a intentar.';
  return e instanceof Error ? e.message : defecto;
}

interface DemoUsuario { rol: string; usuario: string }
const usuariosDemo = demo.usuarios as DemoUsuario[];

type Paso =
  | { tipo: 'credenciales' }
  | { tipo: 'codigo'; ticket: string; nombre: string }
  | { tipo: 'enrolar'; ticket: string; secreto: string; otpauth: string; qr: string; nombre: string }
  | { tipo: 'codigos'; codigos: string[]; sesion: SesionOk }
  | { tipo: 'agencia'; sesion: SesionOk };

const iniciales = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();

export function Acceso({ onSesion }: { onSesion: () => void }) {
  // Usuarios de la semilla y «admin» precargado: solo en el servidor de desarrollo abierto en esta misma PC.
  // Por un dominio o un túnel nunca se muestran (no se publican nombres de usuario).
  const esDev = import.meta.env.DEV && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const [paso, setPaso] = useState<Paso>({ tipo: 'credenciales' });
  const [empresas, setEmpresas] = useState<EmpresaPublica[]>([]);
  const [empresa, setEmpresa] = useState<string | null>(() => empresaRecordada());
  const [usuario, setUsuario] = useState(esDev ? 'admin' : '');
  const [clave, setClave] = useState('');
  const [codigo, setCodigo] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [trabajando, setTrabajando] = useState(false);
  const [verClave, setVerClave] = useState(false);
  const [recordar, setRecordar] = useState(() => { try { return localStorage.getItem('dermofarm.recordar') !== '0'; } catch { return true; } });
  const [usarRecuperacion, setUsarRecuperacion] = useState(false);
  const [mayus, setMayus] = useState(false);
  const [recuperando, setRecuperando] = useState(false);
  const [avisoOk, setAvisoOk] = useState<string | null>(null);
  // El enlace solo aparece si el administrador configuró el correo (si no, no serviría).
  const [puedeRecuperar, setPuedeRecuperar] = useState(false);
  const cfg = useConfigPublica();
  const [enClave, setEnClave] = useState(false);

  useEffect(() => {
    listarEmpresasPublicas().then((lista) => {
      setEmpresas(lista);
      // Si la empresa recordada ya no está disponible, se propone la principal.
      setEmpresa((actual) => (actual && lista.some((e) => e.id === actual) ? actual : lista.find((e) => e.matriz)?.id ?? lista[0]?.id ?? null));
    }).catch(() => {});
  }, []);
  useEffect(() => {
    const q = empresa ? `?empresa=${encodeURIComponent(empresa)}` : '';
    api<{ disponible: boolean }>(`/auth/recuperar/disponible${q}`, { sinAuth: true }).then((r) => setPuedeRecuperar(r.disponible)).catch(() => {});
  }, [empresa]);

  const detectarMayus = (e: React.KeyboardEvent) => setMayus(e.getModifierState?.('CapsLock') ?? false);
  const empresaActual = empresas.find((e) => e.id === empresa);

  /** Con varias agencias se elige una (la última usada viene marcada); con una sola se entra directo. */
  const terminar = (s: SesionOk) => {
    if (s.agencias?.length > 1) setPaso({ tipo: 'agencia', sesion: s });
    else onSesion();
  };

  const entrar = async () => {
    setError(undefined);
    setTrabajando(true);
    try {
      const r = await login(usuario.trim(), clave, recordar, empresa);
      if ('accessToken' in r) { terminar(r); return; }
      if ('mfaRequerido' in r) {
        setPaso({ tipo: 'codigo', ticket: r.ticket, nombre: r.usuario.nombre });
        setCodigo('');
        return;
      }
      // El perfil exige segundo factor y aún no está dado de alta.
      const alta = await enrolarMfa(r.ticket);
      setPaso({ tipo: 'enrolar', ticket: r.ticket, secreto: alta.secreto, otpauth: alta.otpauth, qr: alta.qr, nombre: r.usuario.nombre });
      setCodigo('');
    } catch (e) {
      setError(mensajeError(e, 'No se pudo iniciar sesión.'));
      setClave('');
    } finally {
      setTrabajando(false);
    }
  };

  const confirmarCodigo = async () => {
    if (paso.tipo !== 'codigo' && paso.tipo !== 'enrolar') return;
    setError(undefined);
    setTrabajando(true);
    try {
      if (paso.tipo === 'enrolar') {
        const r = await activarMfa(paso.ticket, codigo);
        // Los códigos de respaldo se muestran una sola vez.
        if (r.codigosRecuperacion?.length) { setPaso({ tipo: 'codigos', codigos: r.codigosRecuperacion, sesion: r }); return; }
        terminar(r);
      } else {
        terminar(await verificarMfa(paso.ticket, codigo));
      }
    } catch (e) {
      setError(mensajeError(e, 'Código inválido.'));
      setCodigo('');
    } finally {
      setTrabajando(false);
    }
  };

  const elegirAgencia = async (s: SesionOk, a: AgenciaSesion) => {
    setError(undefined);
    if (a.id === s.agencia.id) { onSesion(); return; }
    setTrabajando(true);
    try {
      await cambiarAgencia(s.empresa.id, a.id);
      onSesion();
    } catch (e) {
      setError(mensajeError(e, 'No se pudo entrar a esa agencia.'));
    } finally {
      setTrabajando(false);
    }
  };

  const volver = () => {
    setPaso({ tipo: 'credenciales' });
    setCodigo('');
    setError(undefined);
  };

  const titulo = recuperando ? 'Recuperar contraseña'
    : paso.tipo === 'credenciales' ? cfg?.ingreso?.bienvenida || 'Bienvenido'
      : paso.tipo === 'codigo' ? 'Verificación en dos pasos'
        : paso.tipo === 'enrolar' ? 'Protege tu cuenta'
          : paso.tipo === 'codigos' ? 'Códigos de respaldo'
            : `Hola, ${paso.sesion.usuario.nombre.split(' ')[0]}`;
  const subtitulo = recuperando ? 'Te enviaremos un código a tu correo registrado.'
    : paso.tipo === 'credenciales' ? cfg?.ingreso?.subtitulo ?? 'Ingresa a tu sistema de gestión farmacéutica.'
      : paso.tipo === 'codigo' ? `Escribe el código de tu app autenticadora, ${paso.nombre}.`
        : paso.tipo === 'enrolar' ? 'Tu perfil maneja dinero, stock o usuarios: activa un segundo factor.'
          : paso.tipo === 'codigos' ? 'Guárdalos en un lugar seguro: cada uno sirve una sola vez.'
            : '¿En qué agencia vas a trabajar hoy?';

  return (
    <div className="ingreso">
      <PanelMarca duerme={enClave && !verClave} />

      <main className="ingreso__lado">
        <div className="ingreso__caja">
          <div className="ingreso__logo"><BrandMark size="xl" /></div>
          <header className="ingreso__cabeza">
            <h1>{titulo}</h1>
            <p>{subtitulo}</p>
          </header>

          {recuperando && <Recuperar onVolver={(aviso) => { setRecuperando(false); setAvisoOk(aviso ?? null); setClave(''); }} />}

          {!recuperando && paso.tipo === 'credenciales' && (
            <form className="form" onSubmit={(e) => { e.preventDefault(); void entrar(); }}>
              {empresas.length > 1 && (
                <fieldset className="ingreso__empresas">
                  <legend className="field__label">Empresa</legend>
                  <div className="ingreso__empresas-lista" role="radiogroup" aria-label="Empresa">
                    {empresas.map((e) => (
                      <button key={e.id} type="button" role="radio" aria-checked={empresa === e.id}
                        className={`empresa-chip ${empresa === e.id ? 'is-activa' : ''}`} onClick={() => { setEmpresa(e.id); setError(undefined); }}
                        style={{ '--empresa-color': e.color } as React.CSSProperties}>
                        <span className="empresa-chip__avatar">{iniciales(e.nombre)}</span>
                        <span className="empresa-chip__nombre">{e.nombre}</span>
                        {empresa === e.id && <Icon name="check" size={15} />}
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}

              <label className="field">
                <span className="field__label">Usuario</span>
                <div className="field__grupo field__grupo--icono">
                  <Icon name="user" size={17} />
                  <input className="field__input" value={usuario} onChange={(e) => setUsuario(e.target.value)}
                    autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={60}
                    autoFocus={!esDev} placeholder="Tu usuario" />
                </div>
              </label>

              <div className="field">
                <span className="field__label field__label--fila">
                  <label htmlFor="clave">Contraseña</label>
                  {puedeRecuperar && (
                    <button type="button" className="acceso__olvido" onClick={() => { setError(undefined); setAvisoOk(null); setRecuperando(true); }}>¿Olvidaste tu contraseña?</button>
                  )}
                </span>
                <div className="field__grupo field__grupo--icono">
                  <Icon name="shield" size={17} />
                  <input id="clave" placeholder="Tu contraseña" className="field__input" type={verClave ? 'text' : 'password'}
                    value={clave} onChange={(e) => setClave(e.target.value)} autoComplete="current-password" required maxLength={128}
                    autoFocus={esDev} onFocus={() => setEnClave(true)} onBlur={() => setEnClave(false)} onKeyUp={detectarMayus} onKeyDown={detectarMayus} />
                  <button type="button" className="field__ojo" onClick={() => setVerClave((v) => !v)}
                    aria-label={verClave ? 'Ocultar contraseña' : 'Mostrar contraseña'} aria-pressed={verClave}>
                    <Icon name="eye" size={17} />
                  </button>
                </div>
                {mayus && <span className="field__aviso"><Icon name="alert" size={13} /> Bloq Mayús está activado</span>}
              </div>

              <label className="check acceso__recordar">
                <input type="checkbox" checked={recordar}
                  onChange={(e) => { setRecordar(e.target.checked); try { localStorage.setItem('dermofarm.recordar', e.target.checked ? '1' : '0'); } catch { /* sin almacenamiento */ } }} />
                Mantener sesión iniciada
              </label>
              {avisoOk && <p className="form__ok" role="status"><Icon name="check" size={15} /> {avisoOk}</p>}
              {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}

              <Boton variant="primary" size="lg" full type="submit" iconoDer="chevron" disabled={trabajando || !usuario.trim() || !clave}>
                {trabajando ? 'Verificando…' : empresaActual && empresas.length > 1 ? `Entrar a ${empresaActual.nombre}` : 'Entrar al sistema'}
              </Boton>

              {esDev && (
                <fieldset className="roles">
                  <legend className="field__label">Usuarios de la semilla (desarrollo)</legend>
                  <div className="roles__grid">
                    {usuariosDemo.map((u) => (
                      <button key={u.usuario} type="button" className={`rol-chip ${usuario === u.usuario ? 'is-active' : ''}`}
                        onClick={() => { setUsuario(u.usuario); setError(undefined); }} aria-pressed={usuario === u.usuario}>
                        <Icon name="user" size={17} />
                        <span className="rol-chip__nombre">{u.rol}</span>
                        <span className="rol-chip__perfil">{u.usuario}</span>
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}
            </form>
          )}

          {paso.tipo === 'enrolar' && (
            <form className="form" onSubmit={(e) => { e.preventDefault(); if (codigo.length === 6) void confirmarCodigo(); }}>
              <div className="mfa__secreto">
                <img className="mfa__qr" src={paso.qr} width={200} height={200} alt="Código QR para la app autenticadora" />
                <p className="mfa__ayuda">
                  Abre Google Authenticator, Microsoft Authenticator o Authy, toca «Agregar» → «Escanear código QR» y
                  apunta a este código. Después escribe el número de 6 dígitos que aparece.
                </p>
                <details className="mfa__alternativa">
                  <summary>¿No puedes escanear? Escribe la clave</summary>
                  <code className="mfa__clave">{paso.secreto}</code>
                </details>
              </div>
              <label className="field">
                <span className="field__label">Código de 6 dígitos</span>
                <input className="field__input mfa__codigo" value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric" autoComplete="one-time-code" placeholder="000000" autoFocus />
              </label>
              {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
              <Boton variant="primary" size="lg" full type="submit" disabled={trabajando || codigo.length !== 6}>
                {trabajando ? 'Activando…' : 'Activar y entrar'}
              </Boton>
              <button type="button" className="mfa__volver" onClick={volver}>Volver</button>
            </form>
          )}

          {paso.tipo === 'codigo' && (
            <form className="form" onSubmit={(e) => { e.preventDefault(); void confirmarCodigo(); }}>
              <label className="field">
                <span className="field__label">{usarRecuperacion ? 'Código de recuperación' : 'Código de 6 dígitos'}</span>
                <input className={`field__input ${usarRecuperacion ? 'mfa__recuperacion' : 'mfa__codigo'}`} value={codigo}
                  onChange={(e) => setCodigo(usarRecuperacion
                    ? e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10)
                    : e.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode={usarRecuperacion ? 'text' : 'numeric'} autoComplete="one-time-code"
                  placeholder={usarRecuperacion ? 'XXXXX-XXXXX' : '000000'} autoFocus />
              </label>
              {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
              <Boton variant="primary" size="lg" full type="submit" iconoDer="chevron"
                disabled={trabajando || (usarRecuperacion ? codigo.length < 8 : codigo.length !== 6)}>
                {trabajando ? 'Verificando…' : 'Verificar y entrar'}
              </Boton>
              <button type="button" className="mfa__volver" onClick={() => { setUsarRecuperacion((v) => !v); setCodigo(''); setError(undefined); }}>
                {usarRecuperacion ? 'Usar el código del teléfono' : 'Perdí el teléfono · usar código de recuperación'}
              </button>
              <button type="button" className="mfa__volver" onClick={volver}>Usar otra cuenta</button>
            </form>
          )}

          {paso.tipo === 'codigos' && (
            <div className="form">
              <ul className="mfa__lista">
                {paso.codigos.map((c) => <li key={c} className="mfa__item">{c}</li>)}
              </ul>
              <Boton variant="primary" size="lg" full onClick={() => terminar(paso.sesion)} iconoDer="chevron">Los guardé, continuar</Boton>
            </div>
          )}

          {paso.tipo === 'agencia' && (
            <div className="form">
              <div className="agencias-ingreso" role="list">
                {paso.sesion.agencias.map((a) => (
                  <button key={a.id} type="button" role="listitem" disabled={trabajando}
                    className={`agencia-tarjeta ${a.id === paso.sesion.agencia.id ? 'is-sugerida' : ''}`}
                    onClick={() => void elegirAgencia(paso.sesion, a)}>
                    <span className="agencia-tarjeta__icono"><Icon name="store" size={20} /></span>
                    <span className="agencia-tarjeta__txt">
                      <b>{a.nombre}</b>
                      <small>{a.rol_nombre}{a.principal ? ' · principal' : ''}</small>
                    </span>
                    <Icon name="chevron" size={16} />
                  </button>
                ))}
              </div>
              {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
              <p className="ingreso__nota"><Icon name="swap" size={14} /> Puedes cambiar de agencia en cualquier momento desde la barra superior.</p>
            </div>
          )}
        </div>
      </main>
      <footer className="ingreso__pie">
        <span>© {new Date().getFullYear()} {cfg?.negocio?.nombre || 'Dermofarm'}{cfg?.negocio?.ruc ? ` · RUC ${cfg.negocio.ruc}` : ''}</span>
        <span className="ingreso__seguro"><Icon name="shield" size={13} /> Conexión cifrada · Accesos auditados · Ley N.° 29733</span>
        <Credito donde="enIngreso" />
      </footer>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Panel de marca: mensaje, mascota y beneficios (Configuración → Ingreso) */
/* ------------------------------------------------------------------ */

const ICONOS_PASO: NombreIcono[] = ['recipe', 'mortar', 'shield', 'tag', 'wallet'];
const ICONOS_BENEFICIO: NombreIcono[] = ['flask', 'store', 'shield'];

/** La gotita de la pantalla de carga: se copia de index.html para dibujarla una sola vez. Cierra los ojos mientras se escribe la contraseña. */
function Mascota({ duerme }: { duerme: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dibujo = document.querySelector('#arranque .arranque__masc');
    if (dibujo) ref.current?.replaceChildren(dibujo.cloneNode(true));
  }, []);
  return <div ref={ref} className={`ingreso__mascota ${duerme ? 'is-dormida' : ''}`} aria-hidden />;
}

function PanelMarca({ duerme }: { duerme: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const ing = useConfigPublica()?.ingreso;

  // La mascota sigue el puntero con la mirada en toda la pantalla. Quieta con «reducir movimiento».
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let marco = 0;
    const mover = (e: PointerEvent) => {
      cancelAnimationFrame(marco);
      marco = requestAnimationFrame(() => {
        el.style.setProperty('--px', String(e.clientX / window.innerWidth - 0.5));
        el.style.setProperty('--py', String(e.clientY / window.innerHeight - 0.5));
      });
    };
    window.addEventListener('pointermove', mover);
    return () => { window.removeEventListener('pointermove', mover); cancelAnimationFrame(marco); };
  }, []);

  return (
    <aside className="ingreso__marca" ref={ref}>
      <FondosIngreso />
      <svg className="ingreso__moleculas" aria-hidden viewBox="0 0 600 600" preserveAspectRatio="xMidYMid slice">
        <defs>
          <pattern id="hex" width="56" height="97" patternUnits="userSpaceOnUse" patternTransform="scale(1.1)">
            <path d="M28 0 56 16v32L28 64 0 48V16zM28 64v33" fill="none" stroke="currentColor" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="600" height="600" fill="url(#hex)" />
      </svg>
      <div className="ingreso__escena">
        <div className="ingreso__hero">
          <h2>{ing?.titulo ?? 'De la receta médica a la piel del paciente, con trazabilidad total.'}</h2>
          {!!ing?.pasos?.length && (
            <ol className="ingreso__flujo" aria-label="Flujo de una preparación">
              {ing.pasos.map((p, i) => (
                <li key={i} style={{ '--i': i } as React.CSSProperties}>
                  <span className="ingreso__flujo-icono"><Icon name={ICONOS_PASO[i] ?? 'check'} size={16} /></span>
                  <span>{p}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        {ing?.mascota !== false && <Mascota duerme={duerme} />}
      </div>
      {!!ing?.beneficios?.length && (
        <ul className="ingreso__beneficios">
          {ing.beneficios.map((b, i) => <li key={i}><span><Icon name={ICONOS_BENEFICIO[i] ?? 'check'} size={18} /></span><b>{b.titulo}</b><small>{b.texto}</small></li>)}
        </ul>
      )}
    </aside>
  );
}
