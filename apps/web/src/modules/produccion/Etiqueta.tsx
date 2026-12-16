/** Etiqueta de la preparación (informe §5.2): 80 × 45 mm, franja azul, QR de WhatsApp y sello «Fórmula Magistral». */
export interface DatosEtiqueta {
  rp: string; siglas: string; qr: string | null; titulo: string; composicion: string; via: string; paciente: string; telefono: string;
  indicaciones: string; ff: string; fv: string; conservacion: string; advertencias: string; qf: string; pao: string | null;
  negocio: string; claim: string; tamano: { anchoMm: number; altoMm: number }; sinWhatsapp: boolean;
}

const dia = (iso: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const corto = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

/** HTML autocontenido de una etiqueta (sirve para la vista previa y para imprimir). */
export function htmlEtiqueta(d: DatosEtiqueta): string {
  const obs = d.indicaciones;
  // Observaciones: máx. ~2 líneas; la letra baja sola con textos largos y se trunca con «…», nunca en seco.
  const tamObs = obs.length > 110 ? 5.6 : obs.length > 70 ? 6.4 : 7.2;
  // Ingeniero: la base va grande y las sustancias (hasta 4) en letra pequeña, todas seguidas; con más texto la letra baja.
  const comp = d.composicion, tamComp = comp.length > 110 ? 5.4 : comp.length > 75 ? 5.9 : 6.6;
  return `<div class="et" style="width:${d.tamano.anchoMm}mm;height:${d.tamano.altoMm}mm">
  <div class="et__cab"><span>RP: <b>${esc(d.rp)}</b></span><span class="et__siglas">${esc(d.siglas)}</span>
    ${d.qr ? `<img class="et__qr" src="${d.qr}" alt="QR WhatsApp">` : ''}</div>
  <div class="et__titulo">${esc(d.titulo)}</div>
  <div class="et__comp" style="font-size:${tamComp}pt">${esc(corto(comp, 170))}</div>
  <div class="et__via">${esc(d.via)}</div>
  <div class="et__pac">${esc(corto(d.paciente, 38))}${d.telefono ? ` · ${esc(d.telefono)}` : ''}</div>
  <div class="et__obs" style="font-size:${tamObs}pt">${esc(corto(obs, 150))}</div>
  <div class="et__fechas"><span>FF: <b>${dia(d.ff)}</b></span><span>FV: <b>${dia(d.fv)}</b></span>${d.pao ? `<span class="et__pao">${esc(d.pao)}</span>` : ''}</div>
  <div class="et__franja">${esc(d.conservacion)} · ${esc(d.advertencias)}</div>
  <div class="et__pie"><span>${esc(d.qf)}</span><span class="et__marca">${esc(d.negocio)}</span><span class="et__sello">FÓRMULA<br>MAGISTRAL</span></div>
</div>`;
}

export const CSS_ETIQUETA = `
.et{box-sizing:border-box;padding:2mm;font-family:Inter,Arial,sans-serif;color:#1F2D3D;background:#fff;display:flex;flex-direction:column;gap:.35mm;overflow:hidden;position:relative;font-size:6.6pt;line-height:1.15}
.et__cab{display:flex;align-items:center;gap:2mm;font-size:7pt}
.et__siglas{font-weight:700;letter-spacing:.06em}
.et__qr{width:11mm;height:11mm;margin-left:auto;image-rendering:pixelated;position:absolute;top:2mm;right:2mm}
.et__titulo{font-weight:800;font-size:10.5pt;line-height:1.05;color:#0F3A63;padding-right:13mm}
.et__comp{font-weight:700;padding-right:13mm;max-height:5.4mm;overflow:hidden}
.et__via{font-size:6.4pt;color:#185991;font-weight:700}
.et__pac{font-weight:700;font-size:7.4pt}
.et__obs{min-height:5mm;max-height:6.4mm;overflow:hidden}
.et__fechas{display:flex;gap:3mm;font-size:6.8pt}
.et__pao{margin-left:auto;border:.25mm solid #185991;border-radius:.8mm;padding:0 1mm;font-weight:800;color:#185991}
.et__franja{background:#185991;color:#fff;text-transform:uppercase;font-size:5.4pt;font-weight:700;padding:.6mm 1.2mm;border-radius:.6mm;line-height:1.2}
.et__pie{display:flex;align-items:center;gap:2mm;font-size:6pt;margin-top:auto}
.et__marca{font-weight:800;color:#0F3A63;margin-left:auto}
.et__sello{border:.3mm solid #3C8D40;color:#3C8D40;border-radius:1mm;padding:.3mm 1mm;font-size:4.8pt;font-weight:800;text-align:center;line-height:1.05}
@media print{.et__franja{-webkit-print-color-adjust:exact;print-color-adjust:exact}}`;

/** Abre la ventana de impresión con N copias, cada una en su página del tamaño de la etiqueta. */
export function imprimirEtiquetas(d: DatosEtiqueta, copias: number) {
  const w = window.open('', '_blank', 'width=640,height=480');
  if (!w) throw new Error('El navegador bloqueó la ventana de impresión: permite ventanas emergentes para este sitio.');
  const pag = `@page{size:${d.tamano.anchoMm}mm ${d.tamano.altoMm}mm;margin:0}body{margin:0}.hoja{page-break-after:always}`;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Etiqueta RP ${esc(d.rp)}</title><style>${CSS_ETIQUETA}${pag}</style></head><body>${
    Array.from({ length: copias }, () => `<div class="hoja">${htmlEtiqueta(d)}</div>`).join('')}</body></html>`);
  w.document.close();
  // Una sola vez: según el navegador, onload ya pasó al cerrar el documento o llega después.
  let impreso = false;
  const imprimir = () => { if (impreso) return; impreso = true; w.focus(); w.print(); };
  w.onload = imprimir;
  setTimeout(imprimir, 600);
}
