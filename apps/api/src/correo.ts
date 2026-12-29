import nodemailer from 'nodemailer';
import { BASE_MATRIZ, baseActual, enBase, uno } from './db.js';
import { leerConfig } from './routes/sistema.js';

interface CfgCorreo { habilitado?: boolean; host?: string; puerto?: number; seguro?: boolean; usuario?: string; clave?: string; remitente?: string; nombreRemitente?: string }
export interface Plantilla { asunto: string; titulo: string; mensaje: string; pie: string }
export type TipoPlantilla = 'RECUPERACION' | 'CLAVE_CAMBIADA';

/** Textos originales. El Superadmin los cambia en Configuración → Correo; «Restaurar» vuelve a estos. */
export const PLANTILLAS: Record<TipoPlantilla, Plantilla> & { vigenciaMin: number } = {
  vigenciaMin: 15,
  RECUPERACION: {
    asunto: 'Código para restablecer tu contraseña', titulo: 'Recupera tu contraseña',
    mensaje: 'Hola {nombre}:\n\nUsa este código para crear una contraseña nueva. Vence en {minutos} minutos y sirve una sola vez.',
    pie: 'Si no solicitaste esto, ignora este correo: tu cuenta sigue segura. Nunca compartas el código.',
  },
  CLAVE_CAMBIADA: {
    asunto: 'Tu contraseña fue cambiada', titulo: 'Contraseña actualizada',
    mensaje: 'Hola {nombre}:\n\nLa contraseña de tu usuario {usuario} se cambió el {fecha}. Por seguridad cerramos tus sesiones abiertas.',
    pie: 'Si no fuiste tú, avisa de inmediato al administrador del sistema.',
  },
};
/** Datos de ejemplo para la vista previa y el correo de prueba. */
export const EJEMPLO: Record<TipoPlantilla, { datos: Record<string, string>; codigo?: string }> = {
  RECUPERACION: { datos: { nombre: 'María', usuario: 'maria.perez', minutos: '15' }, codigo: '482 913' },
  CLAVE_CAMBIADA: { datos: { nombre: 'María', usuario: 'maria.perez', fecha: '15/01/2027 10:30' } },
};

const escapar = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const rellenar = (t: string, datos: Record<string, string>) => t.replace(/\{(\w+)\}/g, (todo, k: string) => (Object.hasOwn(datos, k) ? datos[k] : todo));

/**
 * Servidor de correo de la empresa. Una empresa que no configuró el suyo usa el de la principal
 * (los textos y la marca siguen siendo los propios); si puso un servidor y lo apagó, queda apagado.
 */
export async function servidorCorreo(): Promise<{ c: CfgCorreo; listo: boolean; heredado: boolean }> {
  let c = await leerConfig('correo') as CfgCorreo;
  const heredado = !c.host && baseActual() !== BASE_MATRIZ;
  if (heredado) c = await enBase(BASE_MATRIZ, () => leerConfig('correo')) as CfgCorreo;
  return { c, heredado, listo: Boolean(c.habilitado && c.host && c.remitente) };
}
export const correoDisponible = async () => (await servidorCorreo()).listo;

interface Contenido { asunto: string; titulo: string; parrafos: string[]; destacado?: string; pie: string }

/** Arma el correo con la marca de la empresa. Todo el texto se escapa: nada de HTML escrito por personas. */
async function componer(m: Contenido) {
  const marca = await leerConfig('marca') as { nombreApp?: string; colorPrimario?: string; logoId?: string | null };
  const nombre = marca.nombreApp ?? 'Dermofarm', color = /^#[0-9A-Fa-f]{6}$/.test(marca.colorPrimario ?? '') ? marca.colorPrimario! : '#185991';
  const logo = marca.logoId ? await uno<{ mime: string; datos: Buffer }>('SELECT mime, datos FROM core.archivo WHERE id = $1 AND NOT privado', [marca.logoId]) : null;
  const d = await leerConfig('desarrollador') as { mostrar?: boolean; enCorreos?: boolean; etiqueta?: string; nombre?: string; url?: string };
  const credito = d.mostrar && d.enCorreos !== false ? `${escapar(d.etiqueta ?? '')} ${d.url ? `<a href="${escapar(d.url)}" style="color:${color}">${escapar(d.nombre ?? '')}</a>` : escapar(d.nombre ?? '')}` : '';
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;padding:24px 12px;background:#EEF4F7;font-family:Arial,sans-serif;color:#12303D">
    <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #D3E1E8;border-top:5px solid ${color}">
      <div style="padding:22px 28px;border-bottom:1px solid #E4EDF1;font-size:20px;font-weight:bold;color:${color}">${logo ? `<img src="cid:logo" alt="${escapar(nombre)}" style="display:block;max-height:48px;max-width:220px">` : escapar(nombre)}</div>
      <div style="padding:26px 28px">
        <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">${escapar(m.titulo)}</h1>
        ${m.parrafos.map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6">${escapar(p).replace(/\n/g, '<br>')}</p>`).join('')}
        ${m.destacado ? `<p style="margin:20px 0;font-size:32px;letter-spacing:8px;font-weight:bold;text-align:center;background:#EEF6F9;color:${color};padding:16px;border-radius:8px">${escapar(m.destacado)}</p>` : ''}
      </div>
      <div style="padding:16px 28px;background:#F6FAFB;border-top:1px solid #E4EDF1;font-size:12px;line-height:1.5;color:#5F7482">${escapar(m.pie).replace(/\n/g, '<br>')}${credito ? `<div style="margin-top:8px;font-size:11px">${credito}</div>` : ''}</div>
    </div></body></html>`;
  return { nombre, asunto: m.asunto.replace(/[\r\n]+/g, ' ').slice(0, 180), html, logo, texto: [m.titulo, ...m.parrafos, m.destacado ?? '', m.pie].filter(Boolean).join('\n\n') };
}

async function enviar(para: string, m: Contenido): Promise<void> {
  const { c, listo } = await servidorCorreo();
  if (!listo) throw Object.assign(new Error('El correo no está configurado.'), { status: 503 });
  const transporte = nodemailer.createTransport({
    host: c.host, port: Number(c.puerto ?? 587), secure: Boolean(c.seguro),
    auth: c.usuario ? { user: c.usuario, pass: c.clave ?? '' } : undefined,
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
    tls: { minVersion: 'TLSv1.2' },
  });
  const x = await componer(m);
  await transporte.sendMail({
    from: { name: c.nombreRemitente || x.nombre, address: c.remitente! },
    to: para, subject: x.asunto, html: x.html, text: x.texto,
    attachments: x.logo ? [{ filename: 'logo', content: x.logo.datos, contentType: x.logo.mime, cid: 'logo' }] : undefined,
  });
}

const conPlantilla = (p: Plantilla, datos: Record<string, string>, destacado?: string): Contenido => ({
  asunto: rellenar(p.asunto, datos), titulo: rellenar(p.titulo, datos), pie: rellenar(p.pie, datos), destacado,
  parrafos: rellenar(p.mensaje, datos).split(/\n{2,}/).map((x) => x.trim()).filter(Boolean),
});
export const leerPlantillas = async () => await leerConfig('plantillas') as unknown as typeof PLANTILLAS;

export async function enviarPlantilla(para: string, tipo: TipoPlantilla, datos: Record<string, string>, destacado?: string): Promise<void> {
  await enviar(para, conPlantilla((await leerPlantillas())[tipo], datos, destacado));
}
export async function probarPlantilla(para: string, tipo: TipoPlantilla): Promise<void> {
  const e = EJEMPLO[tipo];
  const m = conPlantilla((await leerPlantillas())[tipo], e.datos, e.codigo);
  await enviar(para, { ...m, asunto: `[Prueba] ${m.asunto}` });
}
/** Vista previa exacta de lo que llega, con el logo incrustado. */
export async function vistaPlantilla(tipo: TipoPlantilla, p: Plantilla, minutos: number) {
  const e = EJEMPLO[tipo], x = await componer(conPlantilla(p, { ...e.datos, ...(e.datos.minutos ? { minutos: String(minutos) } : {}) }, e.codigo));
  return { asunto: x.asunto, html: x.logo ? x.html.replace('cid:logo', `data:${x.logo.mime};base64,${x.logo.datos.toString('base64')}`) : x.html };
}

/** Aviso de seguridad al dueño de la cuenta. No espera ni rompe el cambio de clave si el correo falla. */
export function avisarClaveCambiada(usuarioId: string): void {
  void (async () => {
    const u = await uno<{ nombre: string; usuario: string; email: string }>("SELECT nombre, usuario, email FROM core.usuario WHERE id = $1 AND email <> ''", [usuarioId]);
    if (!u || !await correoDisponible()) return;
    const fecha = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' }).format(new Date());
    await enviarPlantilla(u.email, 'CLAVE_CAMBIADA', { nombre: u.nombre.split(' ')[0], usuario: u.usuario, fecha });
  })().catch((e: Error) => console.error('aviso de cambio de contraseña:', e.message));
}

/** El error técnico del servidor de correo, dicho para quien lo configura. */
export function explicarSmtp(e: Error & { code?: string; responseCode?: number }): string {
  if (e.code === 'EAUTH') return 'El servidor rechazó el usuario o la contraseña. Con Gmail necesitas una «contraseña de aplicación».';
  if (e.code === 'EDNS' || e.code === 'ENOTFOUND') return 'No existe ese servidor. Revisa el nombre del host.';
  if (e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ESOCKET' || e.code === 'ECONNREFUSED') return 'No se pudo conectar. Revisa el servidor, el puerto (587 o 465) y si corresponde la conexión SSL.';
  if (e.code === 'EENVELOPE') return 'El servidor no aceptó el remitente o el destinatario. El remitente suele tener que ser el mismo correo del usuario.';
  return e.message;
}
