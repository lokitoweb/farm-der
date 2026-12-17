import { CAMPOS } from './Dialogo';

/**
 * Teclado de escritorio para toda la app (un solo escuchador):
 * - Enter en un campo pasa al siguiente campo del mismo formulario, ventana o tarjeta (y selecciona su texto);
 *   en el último campo de un formulario, Enter lo envía. Un campo que usa Enter para otra cosa
 *   (lector de códigos, buscador) llama a preventDefault y aquí no se toca.
 * - F2 Nuevo (botón «Nuevo…/Registrar…/Agregar…» del encabezado), F3 o Ctrl+F Buscar,
 *   F10 o Ctrl+S Guardar (botón principal de la ventana abierta, o «Guardar…» de la pantalla).
 * - ↑ ↓ recorren las filas de una tabla; Enter abre la fila (lo hace cada tabla).
 */
const VISIBLE = (el: HTMLElement) => el.getClientRects().length > 0;
const ventana = () => [...document.querySelectorAll<HTMLElement>('.dialogo')].pop() ?? null;
const boton = (zona: ParentNode, sel: string, texto?: RegExp) =>
  [...zona.querySelectorAll<HTMLButtonElement>(sel)].find((b) => VISIBLE(b) && !b.disabled && (!texto || texto.test(b.textContent?.trim() ?? '')));

function siguienteCampo(e: KeyboardEvent, t: HTMLElement) {
  if (!(t instanceof HTMLInputElement || t instanceof HTMLSelectElement) || (t instanceof HTMLInputElement && ['button', 'submit', 'reset', 'file'].includes(t.type))) return;
  const zona = t.closest('form, .dialogo, .card, .content') ?? document.body;
  const campos = [...zona.querySelectorAll<HTMLElement>(CAMPOS)].filter(VISIBLE); // casillas y botones se recorren con Tab
  const i = campos.indexOf(t);
  if (i < 0) return; // casilla u otro control: Enter no se toca
  const sig = campos[i + 1];
  if (!sig) return; // último campo: Enter hace lo de siempre (enviar el formulario)
  e.preventDefault();
  sig.focus();
  if (sig instanceof HTMLInputElement && /^(text|search|email|tel|number|password|)$/.test(sig.type)) sig.select();
}

function alPresionar(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.metaKey) return;
  const t = e.target as HTMLElement;
  const v = ventana();
  const ctrl = e.ctrlKey && !e.shiftKey;

  if (e.key === 'Enter' && !e.ctrlKey && !e.shiftKey) return siguienteCampo(e, t);

  // Filas de tabla con el teclado
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && t instanceof HTMLTableRowElement && t.tabIndex >= 0) {
    const otra = (e.key === 'ArrowDown' ? t.nextElementSibling : t.previousElementSibling) as HTMLElement | null;
    if (otra && otra.tabIndex >= 0) { e.preventDefault(); otra.focus(); }
    return;
  }

  // Guardar: la ventana abierta (su botón principal) o el «Guardar…» de la pantalla.
  if (e.key === 'F10' || (ctrl && e.key.toLowerCase() === 's')) {
    const b = v ? boton(v, '.dialogo__pie .btn--primary') : boton(document, '.content .btn--primary', /^Guardar/i);
    if (b) { e.preventDefault(); b.click(); }
    return;
  }
  // Buscar: el primer buscador de la ventana o de la pantalla.
  if (e.key === 'F3' || (ctrl && e.key.toLowerCase() === 'f')) {
    const zona = v ?? document.querySelector('.content');
    const b = zona && [...zona.querySelectorAll<HTMLInputElement>('.search input, [role=combobox], input[type=search], .filtros__campo input')].find(VISIBLE);
    if (b) { e.preventDefault(); b.focus(); b.select(); }
    return;
  }
  // Nuevo: solo el botón del encabezado de la pantalla (abre su ventana de alta), nunca uno que confirme una venta.
  if (e.key === 'F2' && !v) {
    const b = boton(document, ':is(.page-head__actions, .saludo__acciones) .btn--primary', /^(\+\s*)?(Nuev|Registrar|Agregar|Crear)/i);
    if (b) { e.preventDefault(); b.click(); }
  }
}

export function activarTecladoEscritorio() {
  document.addEventListener('keydown', alPresionar);
}
