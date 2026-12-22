import { api, apiArchivo } from '@/core/api';

/** "2026-12-12" → "12/12/2026" sin pasar por Date (evita el desfase de zona horaria). */
export const fechaDia = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');

/** Años cumplidos de una fecha AAAA-MM-DD; null si no hay fecha. */
export const edad = (f?: string | null): number | null => {
  if (!f) return null;
  const [a, m, d] = f.slice(0, 10).split('-').map(Number), h = new Date();
  return h.getFullYear() - a - (h.getMonth() + 1 < m || (h.getMonth() + 1 === m && h.getDate() < d) ? 1 : 0);
};

export const ESTADO_RECETA: Record<string, { tono: 'ok' | 'info' | 'neutral' | 'warn' | 'danger'; texto: string }> = {
  REGISTRADA: { tono: 'info', texto: 'Registrada' },
  ATENDIDA: { tono: 'ok', texto: 'Atendida' },
  ANULADA: { tono: 'danger', texto: 'Anulada' },
};

/** Abre un archivo privado (imagen o PDF de la receta) en otra pestaña, con la sesión. */
export async function abrirArchivo(ruta: string): Promise<void> {
  const ventana = window.open('', '_blank');
  const blob = await apiArchivo(ruta);
  const url = URL.createObjectURL(blob);
  if (ventana) ventana.location.href = url; else window.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Lee un archivo del disco como data URL (las imágenes grandes se suben tal cual, hasta 10 MB). */
export function leerArchivo(f: File): Promise<string> {
  return new Promise((ok, mal) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => mal(new Error('No se pudo leer el archivo.'));
    r.readAsDataURL(f);
  });
}

/**
 * WhatsApp v1 (wa.me): el API arma el texto con la plantilla, valida el consentimiento y lo registra en la ficha.
 * La pestaña se abre antes de esperar al API para que el navegador no la bloquee como ventana emergente.
 */
export async function enviarWhatsapp(cuerpo: { tipo: string; pacienteId?: string | null; telefono?: string; referencia?: string; nombre?: string; monto?: number; texto?: string }): Promise<void> {
  const w = window.open('', '_blank');
  try {
    const r = await api<{ url: string }>('/whatsapp/mensajes', { method: 'POST', body: cuerpo });
    if (w) { w.opener = null; w.location.href = r.url; } else window.location.href = r.url;
  } catch (e) { w?.close(); throw e; }
}
