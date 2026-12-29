import { useEffect, useState } from 'react';
import { ApiError, api, useClaveMinima } from '@/core/api';
import { Boton } from '@/ui/primitives';
import { Icon } from '@/ui/icons';

const ESPERA = 60; // segundos para poder pedir otro código

/**
 * Recuperar contraseña: código de 6 dígitos por correo (Configuración → Correo y plantillas).
 * Sin correo en el sistema, la solicitud llega a los administradores.
 */
export function Recuperar({ empresa, identificadorInicial, onFoco, onVolver }: {
  empresa: string | null; identificadorInicial: string; onFoco: (enClave: boolean) => void; onVolver: (aviso?: string) => void;
}) {
  const [paso, setPaso] = useState<'pedir' | 'cambiar' | 'administrador'>('pedir');
  const claveMin = useClaveMinima();
  const [identificador, setIdentificador] = useState(identificadorInicial);
  const [codigo, setCodigo] = useState('');
  const [nueva, setNueva] = useState('');
  const [repetir, setRepetir] = useState('');
  const [ver, setVer] = useState(false);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const [falta, setFalta] = useState(0);
  useEffect(() => { if (!falta) return; const t = setTimeout(() => setFalta(falta - 1), 1000); return () => clearTimeout(t); }, [falta]);
  useEffect(() => () => onFoco(false), []); // al salir, la mascota vuelve a abrir los ojos

  // La cuenta se busca en la empresa elegida en el ingreso, no en la última que se usó.
  const enviar = <T,>(ruta: string, datos: Record<string, string>) =>
    api<T>(ruta, { method: 'POST', body: { ...datos, identificador: identificador.trim(), ...(empresa ? { empresa } : {}) }, sinAuth: true });
  const correr = async (fn: () => Promise<void>) => {
    setError(null);
    setTrabajando(true);
    try { await fn(); }
    catch (e) { setError(e instanceof ApiError && e.status === 429 ? 'Demasiados intentos. Espera unos minutos antes de volver a intentar.' : e instanceof Error ? e.message : 'No se pudo completar.'); }
    finally { setTrabajando(false); }
  };

  const pedir = () => correr(async () => {
    const r = await enviar<{ mensaje: string; porCorreo: boolean }>('/auth/recuperar', {});
    setMensaje(r.mensaje);
    setCodigo('');
    setFalta(ESPERA);
    setPaso(r.porCorreo ? 'cambiar' : 'administrador');
  });
  const cambiar = () => correr(async () => {
    if (nueva !== repetir) throw new Error('Las contraseñas no coinciden.');
    onVolver((await enviar<{ mensaje: string }>('/auth/restablecer', { codigo, nueva })).mensaje);
  });

  const aviso = <>
    {mensaje && paso !== 'pedir' && <p className="form__ok" role="status"><Icon name="check" size={15} /> {mensaje}</p>}
    {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
  </>;
  const volver = <button type="button" className="mfa__volver" onClick={() => onVolver()}>Volver a iniciar sesión</button>;

  if (paso === 'administrador') return (
    <div className="form">
      {aviso}
      <p className="ingreso__nota"><Icon name="user" size={14} /> El administrador confirmará que eres tú y te dará una contraseña nueva. Cámbiala en «Mi perfil» al ingresar.</p>
      <Boton variant="primary" size="lg" full onClick={() => onVolver()}>Volver a iniciar sesión</Boton>
    </div>
  );
  if (paso === 'pedir') return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); void pedir(); }}>
      <label className="field">
        <span className="field__label">Usuario o correo</span>
        <div className="field__grupo field__grupo--icono">
          <Icon name="user" size={17} />
          <input className="field__input" value={identificador} onChange={(e) => setIdentificador(e.target.value)} required minLength={3} maxLength={160} autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Escribe tu usuario o correo" autoFocus />
        </div>
      </label>
      {aviso}
      <Boton variant="primary" size="lg" full type="submit" iconoDer="chevron" disabled={trabajando}>{trabajando ? 'Enviando…' : 'Recuperar mi contraseña'}</Boton>
      {volver}
    </form>
  );
  const clave = (etiqueta: string, valor: string, poner: (v: string) => void, ayuda: string) => (
    <label className="field">
      <span className="field__label">{etiqueta}</span>
      <div className="field__grupo field__grupo--icono">
        <Icon name="shield" size={17} />
        <input className="field__input" type={ver ? 'text' : 'password'} value={valor} onChange={(e) => poner(e.target.value)} minLength={claveMin} maxLength={128} autoComplete="new-password" required placeholder={ayuda}
          onFocus={() => onFoco(!ver)} onBlur={() => onFoco(false)} />
        <button type="button" className="field__ojo" onClick={() => setVer((v) => !v)} aria-label={ver ? 'Ocultar contraseñas' : 'Mostrar contraseñas'} aria-pressed={ver}><Icon name="eye" size={17} /></button>
      </div>
    </label>);
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); void cambiar(); }}>
      {aviso}
      <label className="field">
        <span className="field__label">Código de 6 dígitos</span>
        <input className="field__input mfa__codigo" value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" pattern="\d{6}" required title="Los 6 dígitos que llegaron a tu correo" autoComplete="one-time-code" placeholder="000000" autoFocus />
      </label>
      {clave('Contraseña nueva', nueva, setNueva, `Mínimo ${claveMin} caracteres`)}
      {clave('Repite la contraseña', repetir, setRepetir, 'Escríbela otra vez')}
      <Boton variant="primary" size="lg" full type="submit" iconoDer="chevron" disabled={trabajando}>{trabajando ? 'Guardando…' : 'Cambiar contraseña'}</Boton>
      <div className="acceso__opciones">
        <button type="button" className="mfa__volver" disabled={falta > 0 || trabajando} onClick={() => void pedir()}>{falta > 0 ? `Pedir otro código en ${falta} s` : 'Pedir otro código'}</button>
        {volver}
      </div>
    </form>
  );
}
