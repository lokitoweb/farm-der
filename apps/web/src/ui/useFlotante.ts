import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Para listas y calendarios que flotan junto a un campo (en un portal, así un diálogo no los recorta):
 * se ubican bajo el campo o encima si abajo no hay espacio, siguen al campo al desplazar
 * y se cierran con un clic fuera del campo y de la capa.
 */
export function useFlotante<C extends HTMLElement = HTMLDivElement>(abierto: boolean, cerrar: () => void, alto = 240) {
  const caja = useRef<HTMLDivElement>(null), capa = useRef<C>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; arriba: boolean } | null>(null);
  const ubicar = () => {
    const r = caja.current?.getBoundingClientRect();
    if (!r) return;
    const abajo = window.innerHeight - r.bottom, arriba = abajo < alto && r.top > abajo;
    setPos({ left: r.left, width: r.width, top: arriba ? r.top - 6 : r.bottom + 6, arriba });
  };
  useLayoutEffect(() => { if (abierto) ubicar(); }, [abierto]);
  useEffect(() => {
    if (!abierto) return;
    const fuera = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!caja.current?.contains(t) && !capa.current?.contains(t)) cerrar();
    };
    window.addEventListener('scroll', ubicar, true); window.addEventListener('resize', ubicar);
    document.addEventListener('pointerdown', fuera);
    return () => { window.removeEventListener('scroll', ubicar, true); window.removeEventListener('resize', ubicar); document.removeEventListener('pointerdown', fuera); };
  });
  return { caja, capa, pos };
}
