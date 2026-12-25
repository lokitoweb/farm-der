/** Etiqueta de la preparación (informe §5.2): 80 × 45 mm, franja azul, QR de WhatsApp y sello «Fórmula Magistral». */
export interface DatosEtiqueta {
  rp: string; precioLetras: string; qr: string | null; titulo: string; composicion: string; via: string; paciente: string; telefono: string;
  indicaciones: string; ff: string; fv: string; conservacion: string; advertencias: string; qf: string; pao: string | null;
  negocio: string; claim: string; tamano: { anchoMm: number; altoMm: number }; sinWhatsapp: boolean;
  /** Preparada pero sin aprobar: se muestra, no se imprime. */
  porAprobar: boolean;
}

const dia = (iso: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const corto = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

// Dibujos de la muestra: envase abierto (PAO), sello del mortero y el trazo del logo.
const PAO = (t: string) => `<svg class="et__pao" viewBox="0 0 40 38"><g fill="none" stroke="#2B2A6B" stroke-width="2.2" stroke-linejoin="round"><rect x="3" y="19" width="34" height="17" rx="3"/><path d="M4 15.5 31 4.5c2.6-1 4.6 2.6 2.2 4L10 18.5"/><path d="M4 15.5c-1.8.9-1 3.4 1 3"/></g><text x="20" y="32" text-anchor="middle" font-size="11.5" font-weight="800" fill="#2B2A6B">${t}</text></svg>`;
const SELLO = `<svg class="et__sello" viewBox="0 0 60 60"><defs><path id="et-a" d="M9 30a21 21 0 0 1 42 0"/><path id="et-b" d="M5 30a25 25 0 0 0 50 0"/></defs><circle cx="30" cy="30" r="28" fill="#fff" stroke="#185991" stroke-width="1.6"/><g font-size="7" font-weight="800" fill="#185991" text-anchor="middle"><text><textPath href="#et-a" startOffset="50%">FÓRMULA</textPath></text><text><textPath href="#et-b" startOffset="50%">MAGISTRAL</textPath></text></g><path d="M18 29h24c0 7-4 10-7 11h3v2.5H22V40h3c-3-1-7-4-7-11z" fill="#3C8D40"/><path d="M30 28 41 17" stroke="#185991" stroke-width="3" stroke-linecap="round"/><path d="M20 27c1-6 6-8 10-8-1 5-4 8-10 8z" fill="#7CB342"/></svg>`;
const TRAZO = `<svg class="et__trazo" viewBox="0 0 34 40"><path d="M31 2c-3 14-3 24-13 34 12-5 15-19 13-34z" fill="#2E86C1"/><path d="M1 25c8-6 15-6 20-3-6 0-11 2-15 6z" fill="#045FA8"/></svg>`;

/** Franja en milímetros (74 × 5): el texto largo se condensa a su columna, como en la muestra; nunca crece ni tapa las fechas. */
function franja(izq: string[], centro: string[], qf: string): string {
  const linea = (t: string, x: number, y: number, max: number, ancla: 'start' | 'middle' | 'end', cuerpo = 1.55) => {
    const ancho = t.length * cuerpo * (t === t.toUpperCase() ? 0.69 : 0.56);
    return `<text x="${x}" y="${y}" text-anchor="${ancla}" font-size="${cuerpo}"${ancho > max ? ` textLength="${max}" lengthAdjust="spacingAndGlyphs"` : ''}>${esc(t)}</text>`;
  };
  const qfLineas = qf.split(' · ').slice(0, 2);
  const col = (l: string[], x: number, max: number, a: 'start' | 'middle') => l.slice(0, 2).map((t, i) => linea(corto(t, 60), x, l.length === 1 ? 3.05 : 2.05 + i * 2.1, max, a)).join('');
  return `<svg class="et__franja" viewBox="0 0 74 5" preserveAspectRatio="xMidYMid meet"><g fill="#fff" font-weight="700">${col(izq, 0, 24, 'start')}${col(centro, 40.5, 30, 'middle')}${qfLineas.map((t, i) => linea(corto(t, 40), 74, qfLineas.length === 1 ? 3.05 : 2.05 + i * 2.1, 17, 'end', 1.55)).join('')}</g></svg>`;
}

/** HTML autocontenido de una etiqueta (sirve para la vista previa y para imprimir). Mismo orden y rótulos que la muestra del cliente. */
export function htmlEtiqueta(d: DatosEtiqueta): string {
  // Observaciones: máx. 2 líneas; la letra baja sola con textos largos y se trunca con «…», nunca en seco (informe §5.4: mínimo 6 pt).
  const tamObs = d.indicaciones.length > 95 ? 6 : 6.6;
  // La base va grande y las sustancias (hasta 4) seguidas; con más texto la letra baja.
  const comp = d.composicion, tamComp = comp.length > 80 ? 5.8 : comp.length > 48 ? 7.2 : 8.4;
  // Etiqueta cargada (varias sustancias y observación larga): título y datos un punto más chicos para que entre todo.
  const cargada = comp.length > 48 && d.indicaciones.length > 60;
  // El título entra completo junto al QR (59 mm): la cantidad nunca queda cortada.
  const tamTit = Math.min(cargada ? 11 : 13.5, 59 / (d.titulo.length * 0.224)).toFixed(1);
  // Franja: conservación y primera advertencia · las demás · químico responsable.
  const [adv1 = '', ...advs] = d.advertencias.split('/').map((x) => x.trim()).filter(Boolean);
  return `<div class="et${cargada ? ' et--densa' : ''}" style="width:${d.tamano.anchoMm}mm;height:${d.tamano.altoMm}mm">
  <div class="et__cuerpo">
    ${d.qr ? `<img class="et__qr" src="${d.qr}" alt="QR WhatsApp">` : ''}
    <div class="et__cab">RP: ${esc(d.rp)}${d.precioLetras ? `<span>${esc(d.precioLetras)}</span>` : ''}</div>
    <div class="et__titulo" style="font-size:${tamTit}pt">${esc(d.titulo)}</div>
    <div class="et__comp" style="font-size:${tamComp}pt">${esc(corto(comp, 150))}</div>
    <div class="et__via">${esc(d.via)}</div>
    <div class="et__dato et__dato--pac"><b>Paciente:</b> ${esc(corto(d.paciente, 40))}</div>
    ${d.telefono ? `<div class="et__dato"><b>Teléfono:</b> ${esc(d.telefono)}</div>` : ''}
    ${d.indicaciones ? `<div class="et__dato et__obs" style="font-size:${tamObs}pt"><b>Obs:</b> ${esc(corto(d.indicaciones, 150))}</div>` : ''}
    <div class="et__fechas"><span><b>FF:</b> ${dia(d.ff)}</span><span><b>FV:</b> ${dia(d.fv)}</span></div>
  </div>
  <div class="et__banda">${franja([d.conservacion, adv1].filter(Boolean).map((x) => x.toUpperCase()), advs.map((x) => x.toUpperCase()), d.qf)}</div>
  <div class="et__pie">${d.pao ? PAO(esc(d.pao)) : '<i></i>'}
    <div class="et__logo">${TRAZO}<div><b>${esc(d.negocio)}</b><span>DERMOFARMACIA</span><i>${esc(d.claim)}</i></div></div>${SELLO}</div>
</div>`;
}

export const CSS_ETIQUETA = `
.et{box-sizing:border-box;font-family:Inter,Arial,sans-serif;color:#111;background:#fff;display:flex;flex-direction:column;overflow:hidden;font-size:6.4pt;line-height:1.15}
.et *{box-sizing:border-box;margin:0}
.et__cuerpo{position:relative;flex:1;min-height:0;padding:1.6mm 2.5mm 0 3mm;overflow:hidden;display:flex;flex-direction:column}.et__cuerpo>*{flex:none}
.et__cab{font-weight:700;font-size:6.8pt}.et__cab span{margin-left:3.5mm;letter-spacing:.04em}
.et__qr{position:absolute;top:2mm;right:2.5mm;width:13mm;height:13mm;image-rendering:pixelated}
.et__titulo{font-weight:800;line-height:1.08;margin-top:.5mm;padding-right:15mm;white-space:nowrap}
.et__comp{font-weight:700;line-height:1.1;padding-right:15mm;text-transform:uppercase}
.et__via{font-weight:700;font-size:6.6pt}
.et__dato--pac{margin-top:.4mm}
.et__cuerpo>.et__obs{flex:0 1 auto;min-height:0;max-height:2.35em;overflow:hidden}
.et__fechas{display:flex;gap:7mm;margin-top:.3mm}
.et--densa{font-size:6pt;line-height:1.1}.et--densa .et__cab,.et--densa .et__via{font-size:6pt}
.et__banda{background:#185991;padding:.5mm 3mm;height:6mm;flex:none}.et__franja{display:block;width:100%;height:100%}
.et__pie{display:flex;align-items:center;justify-content:space-between;height:8.8mm;flex:none;padding:.4mm 3mm}
.et__pao{height:6.8mm}.et__sello{height:8mm}.et__trazo{height:7.4mm}
.et__logo{display:flex;align-items:center;gap:.6mm}.et__logo div{display:grid;line-height:1}
.et__logo b{font-size:13pt;font-weight:800;color:#045FA8;letter-spacing:-.03em;line-height:.95}
.et__logo span{justify-self:end;font-size:5pt;font-weight:800;color:#2E86C1;border-left:9mm solid #045FA8;padding-left:.8mm;line-height:1.1}
.et__logo i{font-size:5pt;color:#444;letter-spacing:.03em;margin-top:.3mm}
@media print{.et,.et *{-webkit-print-color-adjust:exact;print-color-adjust:exact}}`;

/** Abre la ventana de impresión con N copias, cada una en su página del tamaño de la etiqueta. */
export function imprimirEtiquetas(d: DatosEtiqueta, copias: number) {
  const w = window.open('', '_blank', 'width=640,height=480');
  if (!w) throw new Error('El navegador bloqueó la ventana de impresión: permite ventanas emergentes para este sitio.');
  const pag = `@page{size:${d.tamano.anchoMm}mm ${d.tamano.altoMm}mm;margin:0}body{margin:0}.hoja{page-break-after:always}@media screen{body{background:#e9eff5}.hoja{display:flex;justify-content:center;padding:20px 0 0}}`;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Etiqueta RP ${esc(d.rp)}</title><style>${CSS_ETIQUETA}${pag}</style></head><body>${
    Array.from({ length: copias }, () => `<div class="hoja">${htmlEtiqueta(d)}</div>`).join('')}</body></html>`);
  w.document.close();
  // Una sola vez: según el navegador, onload ya pasó al cerrar el documento o llega después.
  let impreso = false;
  const imprimir = () => { if (impreso) return; impreso = true; w.focus(); w.print(); };
  w.onload = imprimir;
  setTimeout(imprimir, 600);
}
