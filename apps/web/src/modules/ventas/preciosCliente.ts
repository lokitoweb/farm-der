import { useEffect, useState } from 'react';
import { api } from '@/core/api';

interface Lista { lista: string; precios: Record<string, number> }
const SIN_LISTA: Lista = { lista: '', precios: {} };
const LARGO: Record<string, number> = { DNI: 8, RUC: 11, CE: 6 };

/** Precios de la lista del cliente (Maestros → Listas de precios) apenas su documento está completo: lo mismo que cobra el servidor. */
export function usePreciosCliente(tipoDoc: string, numero: string): Lista {
  const [r, setR] = useState(SIN_LISTA);
  useEffect(() => {
    setR(SIN_LISTA);
    if (!LARGO[tipoDoc] || numero.length < LARGO[tipoDoc]) return;
    let vigente = true;
    api<Lista>(`/pos/precios?tipoDoc=${tipoDoc}&numero=${encodeURIComponent(numero)}`).then((x) => { if (vigente) setR(x); }).catch(() => {});
    return () => { vigente = false; };
  }, [tipoDoc, numero]);
  return r;
}
