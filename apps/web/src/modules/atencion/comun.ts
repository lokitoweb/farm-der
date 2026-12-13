import { apiArchivo } from '@/core/api';

/** "2026-12-12" → "12/12/2026" sin pasar por Date (evita el desfase de zona horaria). */
export const fechaDia = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');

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
