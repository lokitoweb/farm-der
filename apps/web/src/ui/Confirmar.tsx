import { useEffect, useState } from 'react';
import { Dialogo } from './Dialogo';
import { Boton } from './primitives';
import { Icon } from './icons';

interface Pedido { mensaje: string; titulo: string; aceptar: string; peligro: boolean; resolver: (ok: boolean) => void }
let abrir: ((p: Pedido) => void) | null = null;

/**
 * Confirmación con ventana propia (en lugar del confirm() del navegador):
 * `if (!(await confirmar('¿Eliminar este rol?', { peligro: true }))) return;`
 */
export function confirmar(mensaje: string, o: { titulo?: string; aceptar?: string; peligro?: boolean } = {}): Promise<boolean> {
  return new Promise((resolver) => {
    const p = { mensaje, titulo: o.titulo ?? 'Confirmar', aceptar: o.aceptar ?? 'Aceptar', peligro: !!o.peligro, resolver };
    if (abrir) abrir(p); else resolver(window.confirm(mensaje));
  });
}

/** Va una sola vez en la raíz de la app. */
export function ConfirmarHost() {
  const [p, setP] = useState<Pedido | null>(null);
  useEffect(() => { abrir = setP; return () => { abrir = null; }; }, []);
  // Enter acepta y Esc cancela, como en un programa de escritorio.
  useEffect(() => { if (p) setTimeout(() => document.querySelector<HTMLElement>('.dialogo__pie .btn:last-child')?.focus(), 0); }, [p]);
  const cerrar = (ok: boolean) => { p?.resolver(ok); setP(null); };
  return (
    <Dialogo abierto={!!p} titulo={p?.titulo ?? ''} onCerrar={() => cerrar(false)}
      acciones={<>
        <Boton onClick={() => cerrar(false)}>Cancelar</Boton>
        <Boton variant={p?.peligro ? 'danger' : 'primary'} onClick={() => cerrar(true)}>{p?.aceptar}</Boton>
      </>}>
      <div className="confirmar">
        <span className={`confirmar__icono ${p?.peligro ? 'confirmar__icono--peligro' : ''}`}><Icon name="alert" size={22} /></span>
        <p>{p?.mensaje}</p>
      </div>
    </Dialogo>
  );
}
