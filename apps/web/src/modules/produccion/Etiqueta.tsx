/**
 * Etiqueta de la preparación (informe §5.2): franja, QR de WhatsApp y sello «Fórmula Magistral».
 * Los datos de la receta van en negro puro y negrita: en una impresora de un solo color, un gris o un trazo fino sale cortado.
 * La franja, el logo y los sellos van con los colores de la marca.
 */
export interface DatosEtiqueta {
  rp: string; precioLetras: string; medicoNombres: string; medicoApellidos: string; qr: string | null; qrMm: number; titulo: string; composicion: string; via: string; paciente: string; telefono: string;
  indicaciones: string; ff: string; fv: string; conservacion: string; advertencias: string; qf: string; pao: string | null;
  negocio: string; claim: string; tamano: { anchoMm: number; altoMm: number }; sinWhatsapp: boolean;
  /** Preparada pero sin aprobar: se muestra, no se imprime. */
  porAprobar: boolean;
}

const dia = (iso: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const corto = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

// Dibujos de la muestra: envase abierto (PAO), sello del mortero y el trazo del logo.
const PAO = (t: string) => `<svg class="et__pao" viewBox="0 0 40 38"><g fill="none" stroke="#2B2A6B" stroke-width="2.6" stroke-linejoin="round"><rect x="3" y="19" width="34" height="17" rx="3"/><path d="M4 15.5 31 4.5c2.6-1 4.6 2.6 2.2 4L10 18.5"/><path d="M4 15.5c-1.8.9-1 3.4 1 3"/></g><text x="20" y="32.2" text-anchor="middle" font-size="13" font-weight="700" fill="#2B2A6B">${t}</text></svg>`;
const SELLO = `<svg class="et__sello" viewBox="0 0 60 60"><defs><path id="et-a" d="M10.5 30a19.5 19.5 0 0 1 39 0"/><path id="et-b" d="M4.5 30a25.5 25.5 0 0 0 51 0"/></defs><circle cx="30" cy="30" r="28.4" fill="none" stroke="#185991" stroke-width="2.2"/><g font-size="8.6" font-weight="700" fill="#185991" text-anchor="middle"><text><textPath href="#et-a" startOffset="50%">FÓRMULA</textPath></text><text><textPath href="#et-b" startOffset="50%">MAGISTRAL</textPath></text></g><path d="M19 29h22c0 7-4 9-6 10H25c-2-1-6-3-6-10z" fill="#3C8D40"/><path d="M31 27 40 18" stroke="#185991" stroke-width="3.2" stroke-linecap="round"/><path d="M20.5 27c1-6 5-7.5 9-7.5-1 5-3.5 7.5-9 7.5z" fill="#7CB342"/></svg>`;
const TRAZO = `<svg class="et__trazo" viewBox="0 0 34 40"><path d="M31 2c-3 14-3 24-13 34 12-5 15-19 13-34z" fill="#2E86C1"/><path d="M1 25c8-6 15-6 20-3-6 0-11 2-15 6z" fill="#045FA8"/></svg>`;

/** Franja en milímetros (74 × 5): el texto largo se condensa a su columna, como en la muestra; nunca crece ni tapa las fechas. */
function franja(izq: string[], centro: string[], qf: string): string {
  const linea = (t: string, x: number, y: number, max: number, ancla: 'start' | 'middle' | 'end') => {
    const ancho = t.length * 1.8 * (t === t.toUpperCase() ? 0.69 : 0.56);
    return `<text x="${x}" y="${y}" text-anchor="${ancla}" font-size="1.8"${ancho > max ? ` textLength="${max}" lengthAdjust="spacingAndGlyphs"` : ''}>${esc(t)}</text>`;
  };
  const col = (l: string[], x: number, max: number, a: 'start' | 'middle' | 'end') => l.slice(0, 2).map((t, i) => linea(corto(t, 60), x, l.length === 1 ? 3.15 : 2 + i * 2.35, max, a)).join('');
  // Químico: «Q.F. nombre» arriba y apellidos (o CQFP) abajo, para que no salga apretado en una sola línea.
  const [qf1, ...resto] = qf.split(' · '), pal = qf1.split(' '), mitad = Math.ceil(pal.length / 2);
  const qfLineas = resto.length || pal.length < 3 ? [qf1, ...resto] : [pal.slice(0, mitad).join(' '), pal.slice(mitad).join(' ')];
  return `<svg class="et__franja" viewBox="0 0 74 5" preserveAspectRatio="xMidYMid meet"><g fill="#fff" font-weight="700">${col(izq, 0, 25, 'start')}${col(centro, 41.5, 30, 'middle')}${col(qfLineas, 74, 16, 'end')}</g></svg>`;
}

/** Ancho real del texto en Arial negrita, en mm por cada punto de letra. */
let lienzo: CanvasRenderingContext2D | null = null;
const anchoMmPt = (s: string) => { lienzo ??= document.createElement('canvas').getContext('2d')!; lienzo.font = '700 100px Arial,Helvetica,sans-serif'; return lienzo.measureText(s).width / 100 * 0.3528; };

/** «DR. nombre» para el costado del RP: la forma más completa que entra con 6 pt o más, sin tapar el QR. */
function medico(d: DatosEtiqueta, tCab: number, junto: number): { texto: string; pt: number } | null {
  const titulo = /^dra\b/i.test(d.medicoNombres.trim()) ? 'DRA.' : 'DR.', n = d.medicoNombres.trim().replace(/^dra?\b\.?\s*/i, '').toUpperCase(), a = d.medicoApellidos.trim().toUpperCase();
  if (!n && !a) return null;
  // 3 mm antes de cada dato; el precio lleva las letras algo separadas (0,04 em).
  const sitio = junto - 3.2 - anchoMmPt('RP: ' + d.rp) * tCab - (d.precioLetras ? 3 + (anchoMmPt(d.precioLetras) + d.precioLetras.length * 0.0142) * tCab : 0);
  const n1 = n.split(/\s+/)[0], a1 = /^(?:(?:DEL?|LAS?|LOS|SAN|SANTA)\s+)*\S*/.exec(a)![0];
  const formas = [[n, a], [n1, a], [n1, a1], [n1 && n1[0] + '.', a1]].map((x) => [titulo, ...x].filter(Boolean).join(' '));
  const cabe = (s: string) => sitio / anchoMmPt(s);
  let texto = formas.find((s) => cabe(s) >= 6) ?? formas[3];
  while (cabe(texto) < 6 && texto.length > 6) texto = corto(texto, texto.length - 1);
  return { texto, pt: Math.max(6, Math.min(tCab, cabe(texto))) };
}

const ALTO_FRANJA = 5.4, ALTO_PIE = 7.7;

/** HTML autocontenido de una etiqueta (sirve para la vista previa y para imprimir). Mismo orden y rótulos que la muestra del cliente. */
export function htmlEtiqueta(d: DatosEtiqueta): string {
  const comp = corto(d.composicion, 150).toUpperCase(), obs = corto(d.indicaciones, 150), pac = corto(d.paciente, 40);
  const { anchoMm, altoMm } = d.tamano, qrMm = d.qr ? d.qrMm : 0, ancho = anchoMm - 7, junto = ancho - (qrMm && qrMm + 2.5);
  const linea = (pt: number) => pt * 0.3528 * 1.08;
  const lineas = (s: string, pt: number, mm: number) => Math.ceil((s.length * pt * 0.3528 * (s === s.toUpperCase() ? 0.72 : 0.53)) / mm);
  // La letra se adapta a la receta y al alto de la etiqueta: la más grande con la que entra todo (mínimo 6 pt, informe §5.4).
  const libre = altoMm - ALTO_FRANJA - ALTO_PIE - 3.4;
  // Junto al QR el sitio ya está ganado: ese bloque crece hasta llenarlo aunque lo de abajo vaya más chico.
  const bloque = (k: number) => {
    const tCab = Math.max(6, Math.min(8.4 * k, 9)), tComp = Math.max(6, 9 * k), tit = Math.min(14 * k, junto / (d.titulo.length * 0.224));
    return { tCab, tComp, tit, alto: linea(tCab) + linea(tit) + 0.4 + lineas(comp, tComp, junto) * linea(tComp) };
  };
  const medir = (k: number) => {
    let kb = k;
    while (kb < 1.25 && bloque(kb + 0.03).alto <= qrMm) kb += 0.03;
    const { alto, ...arr } = bloque(kb);
    const dato = Math.max(6, Math.min(8.4 * k, 9)), tFec = Math.min(dato, (ancho - 8) / ((16 + d.via.length * 0.75) * 0.3528)), tObs = Math.max(6, Math.min(7.8 * k, 8.4));
    const tPac = Math.min(dato, ancho / ((pac.length + 9) * 0.24));
    const arriba = Math.max(qrMm && qrMm + 1.6, alto);
    const resto = libre - arriba - linea(tPac) - linea(tFec) - (d.telefono ? linea(dato) : 0);
    return { ...arr, dato, tFec, tObs, tPac, renglones: Math.floor(resto / linea(tObs)), entra: resto >= lineas('Obs: ' + obs, tObs, ancho) * linea(tObs) * (obs ? 1 : 0) + 0.6 };
  };
  let k = 1.25, m = medir(k);
  while (!m.entra && k > 0.7) m = medir(k -= 0.03);
  const pt = (n: number) => n.toFixed(1) + 'pt', dr = medico(d, m.tCab, junto);
  // Franja: conservación y primera advertencia · las demás · químico responsable.
  const [adv1 = '', ...advs] = d.advertencias.split('/').map((x) => x.trim()).filter(Boolean);
  return `<div class="et" style="width:${anchoMm}mm;height:${altoMm}mm;font-size:${pt(m.dato)}">
  <div class="et__cuerpo">
    ${d.qr ? `<img class="et__qr" src="${d.qr}" alt="QR WhatsApp" style="width:${qrMm}mm;height:${qrMm}mm">` : ''}
    <div class="et__arriba" style="padding-right:${qrMm && qrMm + 2.5}mm;min-height:${qrMm && qrMm + 1.6}mm">
      <div class="et__cab" style="font-size:${pt(m.tCab)}">RP: ${esc(d.rp)}${d.precioLetras ? `<span>${esc(d.precioLetras)}</span>` : ''}${dr ? `<span class="et__dr" style="font-size:${pt(dr.pt)}">${esc(dr.texto)}</span>` : ''}</div>
      <div class="et__comp" style="font-size:${pt(m.tComp)}">${esc(comp)}</div>
      <div class="et__titulo" style="font-size:${pt(m.tit)}">${esc(d.titulo)}</div>
    </div>
    <div class="et__pac" style="font-size:${pt(m.tPac)}">Paciente: ${esc(pac)}</div>
    ${d.telefono ? `<div>Teléfono: ${esc(d.telefono)}</div>` : ''}
    ${obs ? `<div class="et__obs" style="font-size:${pt(m.tObs)};-webkit-line-clamp:${Math.max(1, m.renglones)}">Obs: ${esc(obs)}</div>` : ''}
    <div class="et__fechas" style="font-size:${pt(m.tFec)}"><span>FF: ${dia(d.ff)}</span><span>FV: ${dia(d.fv)}</span><span>${esc(d.via)}</span></div>
  </div>
  <div class="et__banda">${franja([d.conservacion, adv1].filter(Boolean).map((x) => x.toUpperCase()), advs.map((x) => x.toUpperCase()), d.qf)}</div>
  <div class="et__pie">${d.pao ? PAO(esc(d.pao)) : '<i></i>'}
    <div class="et__logo">${TRAZO}<div><b>${esc(d.negocio)}</b><span>DERMOFARMACIA</span><i>${esc(d.claim)}</i></div></div>${SELLO}</div>
</div>`;
}

// Arial: está en todos los equipos, así la vista previa y la ventana de impresión salen con la misma letra.
export const CSS_ETIQUETA = `
.et{box-sizing:border-box;font-family:Arial,Helvetica,sans-serif;font-weight:700;color:#000;background:#fff;display:flex;flex-direction:column;overflow:hidden;line-height:1.08}
.et *{box-sizing:border-box;margin:0}
.et__cuerpo{position:relative;flex:1;min-height:0;padding:2mm 3.5mm 1.4mm;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between}.et__cuerpo>*{flex:none}
.et__arriba{display:flex;flex-direction:column;justify-content:space-between}
.et__cab{white-space:nowrap}.et__cab span{margin-left:3mm;letter-spacing:.04em}.et__cab .et__dr{letter-spacing:0}
.et__qr{position:absolute;top:2mm;right:3.5mm;image-rendering:pixelated}
.et__titulo{margin-top:.4mm;white-space:nowrap}
.et__pac{letter-spacing:.02em;white-space:nowrap}
.et__obs{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden}
.et__fechas{display:flex;justify-content:space-between;white-space:nowrap}
.et__banda{background:#185991;padding:.3mm 3mm;height:${ALTO_FRANJA}mm;flex:none}.et__franja{display:block;width:100%;height:100%}
.et__pie{display:flex;align-items:center;justify-content:space-between;height:${ALTO_PIE}mm;flex:none;padding:.5mm 3mm .2mm}
.et__pao{height:6.4mm}.et__sello{height:7mm}.et__trazo{height:6.4mm}
.et__logo{display:flex;align-items:center;gap:.6mm}.et__logo div{display:grid;line-height:1}
.et__logo b{color:#045FA8;font-size:11pt;letter-spacing:-.02em;line-height:.92}
.et__logo span{color:#2E86C1;justify-self:end;font-size:5pt;border-left:7mm solid #045FA8;padding-left:.8mm;line-height:1}
.et__logo i{font-size:5pt;letter-spacing:.02em;line-height:1.15;margin-top:.15mm}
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
