/**
 * Reduce una imagen en el navegador antes de subirla: una foto de celular de 5 MB
 * queda en ~60 KB. El servidor igual valida tipo real y tamaño.
 */
export async function imagenABase64(archivo: File, lado = 512, tipo: 'image/jpeg' | 'image/png' = 'image/jpeg'): Promise<string> {
  // Se convierte aquí mismo, así que sirve todo lo que el navegador sepa abrir (JPG, PNG, WebP, AVIF, GIF…).
  const bmp = await createImageBitmap(archivo).catch(() => { throw new Error(`No se pudo abrir «${archivo.name}». Usa una imagen JPG, PNG o WebP.`); });
  const escala = Math.min(1, lado / Math.max(bmp.width, bmp.height));
  const lienzo = document.createElement('canvas');
  lienzo.width = Math.round(bmp.width * escala);
  lienzo.height = Math.round(bmp.height * escala);
  const ctx = lienzo.getContext('2d')!;
  if (tipo === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, lienzo.width, lienzo.height); } // JPEG no tiene transparencia: sin esto el fondo sale negro
  ctx.drawImage(bmp, 0, 0, lienzo.width, lienzo.height);
  return lienzo.toDataURL(tipo, 0.85);
}
