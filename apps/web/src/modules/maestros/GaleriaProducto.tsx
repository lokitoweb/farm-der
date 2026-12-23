import { useEffect, useRef, useState } from 'react';
import { api, urlApi } from '@/core/api';
import { imagenABase64 } from '@/core/imagen';
import { Boton } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';

interface Imagen { id: string; url: string; principal: boolean }

/** Varias imágenes por producto (RF-05). Se optimizan en el navegador; la principal es la del catálogo y el POS. */
export function GaleriaProducto({ producto, edita, onCerrar }: { producto: { id: string; nombre: string }; edita: boolean; onCerrar: () => void }) {
  const [imgs, setImgs] = useState<Imagen[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const cargar = () => api<Imagen[]>(`/productos/${producto.id}/imagenes`).then(setImgs).catch((e: Error) => setError(e.message));
  useEffect(() => { void cargar(); }, [producto.id]);

  const hacer = async (fn: () => Promise<unknown>) => {
    setTrabajando(true); setError(null);
    try { await fn(); await cargar(); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar.'); } finally { setTrabajando(false); }
  };
  const subir = (archivos: FileList | null) => archivos && hacer(async () => {
    for (const a of Array.from(archivos)) await api(`/productos/${producto.id}/imagenes`, { method: 'POST', body: { imagen: await imagenABase64(a, 900) } });
  });

  return (
    <Dialogo abierto titulo={`Imágenes · ${producto.nombre}`} descripcion="JPG, PNG o WEBP; se optimizan antes de subir. La principal (★) se muestra en el catálogo y en el punto de venta."
      onCerrar={onCerrar} acciones={<>
        {edita && <><input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => { void subir(e.target.files); e.target.value = ''; }} />
          <Boton icono="plus" disabled={trabajando || (imgs?.length ?? 0) >= 8} onClick={() => input.current?.click()}>{trabajando ? 'Subiendo…' : 'Agregar imágenes'}</Boton></>}
        <Boton variant="primary" onClick={onCerrar}>Listo</Boton></>}>
      {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
      {imgs === null ? <p className="t-muted">Cargando…</p> : imgs.length === 0 ? <p className="t-muted">Este producto aún no tiene imágenes.{edita && ' Pulsa «Agregar imágenes» y elige la foto de tu computadora o celular.'}</p> : (
        <ul className="galeria">
          {imgs.map((i) => (
            <li key={i.id} className={`galeria__item ${i.principal ? 'is-principal' : ''}`}>
              <img src={urlApi(i.url)} alt="" loading="lazy" />
              {i.principal && <span className="galeria__sello">★ Principal</span>}
              {edita && (
                <span className="galeria__acciones">
                  {!i.principal && <button type="button" disabled={trabajando} onClick={() => void hacer(() => api(`/productos/${producto.id}/imagenes/${i.id}/principal`, { method: 'PATCH', body: {} }))}>★ Principal</button>}
                  <button type="button" disabled={trabajando} onClick={() => void hacer(() => api(`/productos/${producto.id}/imagenes/${i.id}`, { method: 'DELETE' }))}>Quitar</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialogo>
  );
}
