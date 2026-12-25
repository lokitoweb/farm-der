/** Representación impresa del comprobante en ticket de 80 mm (impresora térmica o PDF desde el navegador). */
export interface DatosComprobante {
  id: string; tipo: string; codigoSunat: string | null; serie: string; numero: number; fecha: string; estado: string; estadoSunat: string; sunatMensaje: string; bajaEstado: string; bajaMensaje: string; anulaDirecto: boolean;
  hash: string; motivo: string; referencia: string | null;
  emisor: { nombre: string; ruc: string; direccion: string; agencia: string; establecimiento: string };
  cliente: { tipoDoc: string; numero: string; nombre: string; direccion: string }; paciente: string | null;
  totales: { gravada: number; exonerada: number; inafecta: number; gratuita: number; igv: number; igvTasa: number; total: number };
  lineas: Array<{ producto: string; cantidad: number; precio: number; descuento: number; afectacion: string }>;
  pagos: Array<{ medio: string; monto: number; referencia: string }>; venta: string; ventaId: string; estadoVenta: string; emitidoPor: string; qr: string | null;
}

export const NOMBRE_TIPO: Record<string, string> = {
  BOLETA: 'BOLETA DE VENTA ELECTRÓNICA', FACTURA: 'FACTURA ELECTRÓNICA', NOTA_PEDIDO: 'NOTA DE PEDIDO', CORTESIA: 'CORTESÍA',
  NC_BOLETA: 'NOTA DE CRÉDITO ELECTRÓNICA', NC_FACTURA: 'NOTA DE CRÉDITO ELECTRÓNICA',
};
const DOC: Record<string, string> = { '1': 'DNI', '6': 'RUC', '4': 'CE', '-': '' };
const esc = (s: string) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const s2 = (n: number) => n.toFixed(2);

export function htmlTicket(c: DatosComprobante): string {
  const filas = c.lineas.map((l) => `<tr><td colspan="3">${esc(l.producto)}</td></tr>
    <tr><td>${l.cantidad} x ${s2(l.precio)}${l.descuento ? ` −${s2(l.descuento)}` : ''}</td><td>${l.afectacion === '10' ? '' : l.afectacion === '20' ? 'EXO' : 'INA'}</td><td class="d">${s2(l.cantidad * l.precio - l.descuento)}</td></tr>`).join('');
  const tot = (k: string, v: number) => (v ? `<tr><td>${k}</td><td class="d">S/ ${s2(v)}</td></tr>` : '');
  return `<div class="tk">
  <div class="c b">${esc(c.emisor.nombre)}</div>
  <div class="c">RUC ${esc(c.emisor.ruc)}</div>
  <div class="c">${esc(c.emisor.direccion)}</div>
  <div class="c">${esc(c.emisor.agencia)}${c.emisor.establecimiento && c.emisor.establecimiento !== '0000' ? ` · Est. ${esc(c.emisor.establecimiento)}` : ''}</div>
  <hr><div class="c b">${esc(NOMBRE_TIPO[c.tipo] ?? c.tipo)}</div><div class="c b">${esc(c.serie)}-${String(c.numero).padStart(8, '0')}</div>
  ${c.estado === 'ANULADO' ? '<div class="c b">*** ANULADO ***</div>' : ''}
  <div>Fecha: ${c.fecha.split('-').reverse().join('/')}</div>
  <div>${esc(DOC[c.cliente.tipoDoc] ?? '')} ${esc(c.cliente.numero)} ${esc(c.cliente.nombre)}</div>
  ${c.cliente.direccion ? `<div>${esc(c.cliente.direccion)}</div>` : ''}
  ${c.paciente ? `<div>Paciente: ${esc(c.paciente)}</div>` : ''}
  ${c.referencia ? `<div>Ref.: ${esc(c.referencia)} · ${esc(c.motivo)}</div>` : ''}
  <hr><table>${filas}</table><hr>
  <table>${tot('Op. gravada', c.totales.gravada)}${tot('Op. exonerada', c.totales.exonerada)}${tot('Op. inafecta', c.totales.inafecta)}${tot('Op. gratuita', c.totales.gratuita)}${tot(`IGV ${+(c.totales.igvTasa * 100).toFixed(2)} %`, c.totales.igv)}
  <tr class="b"><td>TOTAL</td><td class="d">S/ ${s2(c.totales.total)}</td></tr></table>
  ${c.pagos.length ? `<hr>${c.pagos.map((p) => `<div>${esc(p.medio)} S/ ${s2(p.monto)}${p.referencia ? ` · ${esc(p.referencia)}` : ''}</div>`).join('')}` : ''}
  ${c.qr ? `<div class="c"><img src="${c.qr}" alt="QR"></div><div class="c pq">Representación impresa del comprobante electrónico${c.hash ? `<br>Hash: ${esc(c.hash)}` : ''}</div>` : ''}
  ${c.tipo === 'NOTA_PEDIDO' ? '<div class="c pq">Documento interno. Canjéelo por boleta o factura.</div>' : ''}
  <div class="c pq">Atendió: ${esc(c.emitidoPor)} · ${esc(c.venta)}</div>
</div>`;
}

export const CSS_TICKET = `.tk{width:72mm;font-family:'Courier New',monospace;font-size:8.5pt;color:#000;line-height:1.25}
.tk .c{text-align:center}.tk .b{font-weight:700}.tk .d{text-align:right}.tk .pq{font-size:7pt;margin-top:2mm}
.tk hr{border:0;border-top:1px dashed #000;margin:1.5mm 0}.tk table{width:100%;border-collapse:collapse}.tk td{padding:0;vertical-align:top}
.tk img{width:28mm;height:28mm;margin-top:2mm;image-rendering:pixelated}`;

/** El mismo ticket como imagen PNG, para mandarlo por WhatsApp (un enlace wa.me no admite adjuntos). */
export async function imagenTicket(c: DatosComprobante): Promise<Blob> {
  const caja = document.createElement('div');
  caja.style.cssText = 'position:fixed;left:-9999px;top:0;width:max-content';
  caja.innerHTML = `<style>${CSS_TICKET}</style><div style="width:max-content;padding:5mm;background:#fff;color:#000">${htmlTicket(c)}</div>`;
  document.body.append(caja);
  try {
    const { width, height } = caja.lastElementChild!.getBoundingClientRect();
    const w = Math.ceil(width), h = Math.ceil(height), escala = 3;
    caja.style.cssText = '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(caja)}</foreignObject></svg>`;
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await img.decode();
    const lienzo = document.createElement('canvas');
    lienzo.width = w * escala; lienzo.height = h * escala;
    const g = lienzo.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, lienzo.width, lienzo.height);
    g.drawImage(img, 0, 0, lienzo.width, lienzo.height);
    return await new Promise((ok, mal) => lienzo.toBlob((b) => (b ? ok(b) : mal(new Error('No se pudo generar la imagen del comprobante.'))), 'image/png'));
  } finally { caja.remove(); }
}

// En papel: centrado (en la ticketera de 80 mm ocupa todo el ancho; en A4 queda al medio). En pantalla: vista previa con sus botones.
const CSS_VENTANA = `@page{size:80mm auto;margin:3mm}body{margin:0}.tk{margin:0 auto}
@media screen{body{min-height:100vh;background:#e9eff5}.tk{margin:20px auto;padding:6mm 5mm;background:#fff;border-radius:4px;box-shadow:0 6px 24px rgba(15,58,99,.18)}
.barra{position:sticky;top:0;display:flex;justify-content:center;gap:8px;padding:10px;background:#0F3A63}
.barra button{height:34px;padding:0 18px;border:1px solid #ffffff55;border-radius:5px;font:600 14px system-ui,sans-serif;color:#fff;background:transparent;cursor:pointer}
.barra button:first-child{color:#0F3A63;background:#fff}.barra button:focus-visible{outline:2px solid #7db8e8;outline-offset:2px}}
@media print{.barra{display:none}}`;

export function imprimirTicket(c: DatosComprobante) {
  const w = window.open('', '_blank', 'width=420,height=640');
  if (!w) throw new Error('El navegador bloqueó la ventana de impresión: permite ventanas emergentes para este sitio.');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(c.serie)}-${c.numero}</title><style>${CSS_TICKET}${CSS_VENTANA}</style></head><body><div class="barra"><button type="button">Imprimir</button><button type="button">Cerrar</button></div>${htmlTicket(c)}</body></html>`);
  w.document.close();
  const [bImprimir, bCerrar] = w.document.querySelectorAll<HTMLButtonElement>('.barra button');
  bImprimir.onclick = () => w.print();
  bCerrar.onclick = () => w.close();
  w.addEventListener('keydown', (e) => { if (e.key === 'Escape') w.close(); });
  let hecho = false;
  const imprimir = () => { if (hecho) return; hecho = true; w.focus(); w.print(); };
  w.onload = imprimir;
  setTimeout(imprimir, 600);
}
