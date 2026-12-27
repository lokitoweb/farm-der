export function fechaLarga(d: Date): string {
  return d.toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}


/** Fecha de hoy en Lima (AAAA-MM-DD), sin depender del huso del equipo. */
export const hoyLima = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
