import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '@/core/api';
import { relativa } from '@/core/format';
import { InputNumero } from '@/ui/InputNumero';
import { confirmar } from '@/ui/Confirmar';
import { Boton, Insignia, Segmentado, Tarjeta, TarjetaTitulo } from '@/ui/primitives';

type Plantilla = { asunto: string; titulo: string; mensaje: string; pie: string };
type Tipo = 'RECUPERACION' | 'CLAVE_CAMBIADA';
interface Estado { listo: boolean; heredado: boolean; sinCorreo: string[]; fallo: { en: string; error: string } | null; originales: Record<Tipo, Plantilla> & { vigenciaMin: number } }
interface Props {
  correo: Record<string, unknown>; plantillas: Record<string, unknown>; guardando: boolean;
  campo: (seccion: string, k: string, v: unknown) => void; guardar: (seccion: string) => Promise<boolean>;
  probar: (ruta: string, ok: (r: Record<string, unknown>) => string, body?: Record<string, unknown>) => Promise<void>;
}

const PROVEEDORES = [['Gmail o Google Workspace', 'smtp.gmail.com', 587, false], ['Microsoft 365', 'smtp.office365.com', 587, false], ['Zoho Mail', 'smtp.zoho.com', 465, true], ['Hostinger', 'smtp.hostinger.com', 465, true]] as const;
const TIPOS: Array<{ id: Tipo; etiqueta: string; cuando: string; variables: string }> = [
  { id: 'RECUPERACION', etiqueta: 'Recuperar contraseña', cuando: 'Se envía al pedir «¿Olvidaste tu contraseña?». El código aparece siempre en su recuadro.', variables: '{nombre} {usuario} {minutos}' },
  { id: 'CLAVE_CAMBIADA', etiqueta: 'Contraseña cambiada', cuando: 'Aviso de seguridad cada vez que cambia la contraseña de una cuenta.', variables: '{nombre} {usuario} {fecha}' },
];

/** Correo del sistema: estado de la recuperación, servidor SMTP y plantillas con vista previa. */
export function TabCorreo({ correo, plantillas, guardando, campo, guardar, probar }: Props) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [tipo, setTipo] = useState<Tipo>('RECUPERACION');
  const [para, setPara] = useState('');
  const [vista, setVista] = useState<{ asunto: string; html: string } | null>(null);
  const cargar = () => api<Estado>('/sistema/correo/estado').then(setEstado).catch(() => undefined);
  useEffect(() => { void cargar(); }, []);

  const p = plantillas[tipo] as Plantilla, t = TIPOS.find((x) => x.id === tipo)!, minutos = Number(plantillas.vigenciaMin) || 15;
  useEffect(() => {
    let vigente = true;
    const espera = setTimeout(() => { api<{ asunto: string; html: string }>('/sistema/correo/vista', { method: 'POST', body: { tipo, plantilla: p, minutos } }).then((v) => { if (vigente) setVista(v); }).catch(() => undefined); }, 300);
    return () => { vigente = false; clearTimeout(espera); };
  }, [tipo, p, minutos]);

  const cambiar = (d: Partial<Plantilla>) => campo('plantillas', tipo, { ...p, ...d });
  const guardarYVer = async (s: string) => { const ok = await guardar(s); await cargar(); return ok; };
  const prueba = async (seccion: string, cual: Tipo) => { if (await guardarYVer(seccion)) await probar('/sistema/correo/probar', (r) => `Correo de prueba enviado a ${r.para}. Revisa también la carpeta de spam.`, { para: para.trim(), tipo: cual }); };
  const restaurar = async () => { if (estado && await confirmar('Vuelven los textos originales de esta plantilla. Se aplican al guardar.', { titulo: `Restaurar «${t.etiqueta}»`, aceptar: 'Restaurar' })) cambiar(estado.originales[tipo]); };
  const texto = (k: string, etiqueta: string, extra: Record<string, unknown> = {}) => (
    <label className="field"><span className="field__label">{etiqueta}</span><input className="field__input" value={String(correo[k] ?? '')} onChange={(e) => campo('correo', k, e.target.value.trimStart())} {...extra} /></label>);
  const destino = (
    <label className="field field--ancho"><span className="field__label">Enviar la prueba a</span><input className="field__input" type="email" maxLength={160} value={para} placeholder="vacío = el correo de tu perfil" onChange={(e) => setPara(e.target.value)} /></label>);

  return (
    <div className="pila">
      {estado && (
        <div className={`aviso ${estado.listo && !estado.sinCorreo.length && !estado.fallo ? 'aviso--ok' : 'aviso--warn'}`}><span className="aviso__icono">{estado.listo && !estado.sinCorreo.length && !estado.fallo ? '✓' : '!'}</span><div>
          <p>{estado.listo
            ? <><strong>La recuperación de contraseña por correo está activa{estado.heredado ? ' con el servidor de la empresa principal' : ''}.</strong></>
            : <><strong>El correo está apagado.</strong> Mientras tanto, quien olvide su contraseña genera un aviso a los administradores para que le den una nueva.</>}</p>
          {estado.sinCorreo.length > 0 && <p>{estado.sinCorreo.length === 1 ? 'Una cuenta no tiene correo' : `${estado.sinCorreo.length} cuentas no tienen correo`} y no podrán recuperarse solas: {estado.sinCorreo.slice(0, 6).join(', ')}{estado.sinCorreo.length > 6 ? ' y otras' : ''}. Agrégalo en <Link to="/seguridad/usuarios">Usuarios</Link>; el tuyo, en <Link to="/perfil">Mi perfil</Link>.</p>}
          {estado.fallo && <p>Último código que no salió ({relativa(estado.fallo.en)}): {estado.fallo.error}</p>}
        </div></div>
      )}

      <Tarjeta>
        <TarjetaTitulo titulo="Servidor de correo (SMTP)" subtitulo="La cuenta desde la que salen los códigos de recuperación y los avisos de seguridad"
          accion={<Insignia tono={correo.habilitado ? 'ok' : 'neutral'} punto>{correo.habilitado ? 'Activo' : 'Inactivo'}</Insignia>} />
        <div className="form form--2col">
          <label className="check field--ancho"><input type="checkbox" checked={!!correo.habilitado} onChange={(e) => campo('correo', 'habilitado', e.target.checked)} /> Enviar correos</label>
          <label className="field"><span className="field__label">Proveedor</span>
            <select className="field__input" value={PROVEEDORES.find((x) => x[1] === correo.host)?.[1] ?? ''} onChange={(e) => { const x = PROVEEDORES.find((y) => y[1] === e.target.value); if (x) { campo('correo', 'host', x[1]); campo('correo', 'puerto', x[2]); campo('correo', 'seguro', x[3]); } }}>
              <option value="">Otro (escribe los datos)</option>{PROVEEDORES.map((x) => <option key={x[1]} value={x[1]}>{x[0]}</option>)}</select></label>
          {texto('host', 'Servidor (host)', { placeholder: 'smtp.gmail.com', maxLength: 200 })}
          <label className="field"><span className="field__label">Puerto</span><InputNumero className="field__input" min={1} max={65535} valor={Number(correo.puerto ?? 587)} onValor={(v) => campo('correo', 'puerto', v)} /></label>
          <label className="field"><span className="field__label">Seguridad</span>
            <select className="field__input" value={correo.seguro ? 'ssl' : 'tls'} onChange={(e) => campo('correo', 'seguro', e.target.value === 'ssl')}><option value="tls">STARTTLS (puerto 587)</option><option value="ssl">SSL directo (puerto 465)</option></select></label>
          {texto('usuario', 'Usuario', { autoComplete: 'off', placeholder: 'sistema@tuempresa.com' })}
          {texto('clave', 'Contraseña · secreta', { type: 'password', autoComplete: 'new-password' })}
          {texto('remitente', 'Correo remitente', { type: 'email', placeholder: 'sistema@tuempresa.com' })}
          {texto('nombreRemitente', 'Nombre del remitente', { maxLength: 80 })}
          {destino}
        </div>
        <p className="dialogo__nota">Con Gmail usa una «contraseña de aplicación», no la de tu cuenta. La contraseña se guarda cifrada y no vuelve a mostrarse.</p>
        <div className="form__acciones">
          <Boton disabled={guardando} onClick={() => void prueba('correo', 'RECUPERACION')}>Guardar y enviar prueba</Boton>
          <Boton variant="primary" disabled={guardando} onClick={() => void guardarYVer('correo')}>Guardar servidor</Boton>
        </div>
      </Tarjeta>

      <Tarjeta>
        <TarjetaTitulo titulo="Plantillas de los correos" subtitulo="El logo, el nombre y el color salen de la pestaña Marca" />
        <div className="plantilla">
          <div className="form">
            <Segmentado<Tipo> valor={tipo} onChange={setTipo} opciones={TIPOS} />
            <p className="field__ayuda">{t.cuando}</p>
            {tipo === 'RECUPERACION' && <label className="field"><span className="field__label">El código vence en (minutos, de 5 a 60)</span><InputNumero className="field__input" min={5} max={60} valor={minutos} onValor={(v) => campo('plantillas', 'vigenciaMin', v)} /></label>}
            <label className="field"><span className="field__label">Asunto</span><input className="field__input" maxLength={150} value={p.asunto} onChange={(e) => cambiar({ asunto: e.target.value })} /></label>
            <label className="field"><span className="field__label">Título</span><input className="field__input" maxLength={120} value={p.titulo} onChange={(e) => cambiar({ titulo: e.target.value })} /></label>
            <label className="field"><span className="field__label">Mensaje</span><textarea className="field__input" rows={7} maxLength={3000} value={p.mensaje} onChange={(e) => cambiar({ mensaje: e.target.value })} />
              <span className="field__ayuda">Variables: {t.variables}</span></label>
            <label className="field"><span className="field__label">Pie</span><textarea className="field__input" rows={2} maxLength={400} value={p.pie} onChange={(e) => cambiar({ pie: e.target.value })} /></label>
          </div>
          <div className="plantilla__vista">
            <p><span>Asunto</span> <strong>{vista?.asunto ?? '…'}</strong></p>
            {/* sandbox vacío: la vista no ejecuta nada ni navega. */}
            <iframe title="Vista previa del correo" sandbox="" srcDoc={vista?.html ?? ''} />
          </div>
        </div>
        <div className="form__acciones">
          <Boton variant="ghost" disabled={!estado} onClick={() => void restaurar()}>Restaurar original</Boton>
          <Boton disabled={guardando || !estado?.listo} title={estado?.listo ? undefined : 'Primero activa el servidor de correo'} onClick={() => void prueba('plantillas', tipo)}>Guardar y enviar prueba</Boton>
          <Boton variant="primary" disabled={guardando} onClick={() => void guardarYVer('plantillas')}>Guardar plantillas</Boton>
        </div>
      </Tarjeta>
    </div>
  );
}
