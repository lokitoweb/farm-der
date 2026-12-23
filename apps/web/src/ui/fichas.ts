/**
 * Celular: cada fila de una tabla ancha se lee como ficha (nombre del campo y dato) en vez de cortarse a la derecha.
 * Un solo lugar para todas las tablas del sistema: aquí se anota en cada celda el título de su columna y el CSS
 * (app.css, «Fichas») las dibuja. Se usan atributos data-* porque React no los toca al volver a dibujar.
 */
const celular = window.matchMedia('(max-width: 640px)');
const PROPIAS = '.pos__lista, .rx__tabla, .esq-tabla'; // ya tienen su propio diseño para celular

function anotar(t: HTMLTableElement) {
  const filas = t.tHead?.rows;
  const titulos = filas?.length === 1 ? [...filas[0].cells] : [];
  // Menos de 4 columnas entran como tabla; más de 12 (comparativos por mes) se leen mejor deslizando.
  if (titulos.length < 4 || (titulos.length > 12 && !t.matches('.table--maestro')) || titulos.some((th) => th.colSpan > 1) || t.closest(PROPIAS)) { delete t.dataset.fichas; return; }
  t.dataset.fichas = t.tHead!.querySelector('.th-orden') ? 'orden' : 'si';
  for (const seccion of [...t.tBodies, t.tFoot]) for (const fila of seccion?.rows ?? []) {
    let col = 0;
    for (const td of fila.cells) {
      const texto = td.textContent!.trim(), control = !!td.querySelector('input, select, textarea, button, img, svg');
      td.dataset.titulo = td.colSpan > 1 ? '' : titulos[col]?.textContent!.replace(/[↑↓]/g, '').trim() ?? '';
      td.toggleAttribute('data-vacio', !control && (texto === '' || texto === '—'));
      td.toggleAttribute('data-ancho', td.colSpan > 1 || texto.length > 24 || !!td.querySelector('.acciones-fila, .field__input'));
      col += td.colSpan;
    }
  }
}

export function activarFichas() {
  let marco = 0;
  const revisar = () => {
    cancelAnimationFrame(marco);
    if (celular.matches) marco = requestAnimationFrame(() => document.querySelectorAll<HTMLTableElement>('table.table').forEach(anotar));
  };
  new MutationObserver(revisar).observe(document.body, { childList: true, subtree: true, characterData: true });
  celular.addEventListener('change', revisar);
}
