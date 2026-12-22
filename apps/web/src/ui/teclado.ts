import { CAMPOS } from './Dialogo';

/**
 * Teclado de escritorio para toda la app (un solo escuchador):
 * - Enter en un campo pasa al siguiente campo del mismo formulario, ventana o tarjeta (y selecciona su texto);
 *   en el último campo de un formulario, Enter lo envía. Un campo que usa Enter para otra cosa
 *   (lector de códigos, buscador) llama a preventDefault y aquí no se toca.
 * - F2 Nuevo (botón «Nuevo…/Registrar…/Agregar…» del encabezado), F3 o Ctrl+F Buscar,
 *   F10 o Ctrl+S Guardar (botón principal de la ventana abierta, o «Guardar…» de la pantalla).
 * - ↑ ↓ recorren las filas de una tabla; Enter abre la fila (lo hace cada tabla).
 * - En un buscador con resultados debajo (lista .receta-items), ↓ baja a los resultados, ↑ ↓ se mueven y Enter elige.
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

  // Resultados de un buscador: ↓ desde el campo baja al primero; ↑ ↓ entre ellos; Enter elige; ↑ en el primero vuelve al campo.
  const items = (z: ParentNode) => [...z.querySelectorAll<HTMLElement>('.receta-items li.is-clickable')].filter(VISIBLE);
  if (t instanceof HTMLLIElement && t.matches('.receta-items li.is-clickable')) {
    if (e.key === 'Enter') { e.preventDefault(); t.click(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const lista = items(t.closest('.dialogo, .content') ?? document), i = lista.indexOf(t);
      const otro = lista[i + (e.key === 'ArrowDown' ? 1 : -1)];
      if (otro) { otro.tabIndex = -1; otro.focus(); }
      else if (e.key === 'ArrowUp') (t.closest('.dialogo, .content')?.querySelector<HTMLElement>('[data-buscador], .field__grupo--icono input') ?? null)?.focus();
      return;
    }
  }
  if (e.key === 'Enter' && !e.ctrlKey && !e.shiftKey) return siguienteCampo(e, t);
  if (e.key === 'ArrowDown' && t instanceof HTMLInputElement && !t.matches('[role=combobox], [type=number]')) {
    const zona = t.closest('.dialogo, .content');
    const primero = zona && items(zona).find((li) => t.compareDocumentPosition(li) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (primero) { e.preventDefault(); primero.tabIndex = -1; primero.focus(); return; }
  }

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

/** Al elegir un resultado (clic o Enter), el cursor vuelve al buscador que está antes de la lista, para seguir agregando. */
function alElegir(e: MouseEvent) {
  const li = (e.target as HTMLElement).closest?.<HTMLElement>('.receta-items li.is-clickable');
  const zona = li?.closest('.dialogo, .content');
  if (!li || !zona) return;
  const buscador = [...zona.querySelectorAll<HTMLInputElement>('input:not([type=number]):not([type=checkbox])')]
    .filter((i) => i.compareDocumentPosition(li) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
  setTimeout(() => { if (buscador?.isConnected && !zona.contains(document.activeElement)) { buscador.focus(); buscador.select(); } }, 0);
}

export function activarTecladoEscritorio() {
  // La rueda del mouse sobre un campo numérico enfocado cambiaba su valor sin querer (un 3 % pasaba a 5 %): ahora solo desplaza la pantalla.
  document.addEventListener('wheel', () => {
    const a = document.activeElement;
    if (a instanceof HTMLInputElement && a.type === 'number') a.blur();
  }, { capture: true, passive: true });
  document.addEventListener('keydown', alPresionar);
  document.addEventListener('click', alElegir);
}
