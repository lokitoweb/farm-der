import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { Boton } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';

interface Agencia { id: string; codigo: string; nombre: string; estado: string; principal: boolean }
interface Asignacion { agenciaId: string; rolId: string; principal: boolean }

/**
 * Agencias de un usuario y su rol en cada una (RF-01/RF-07). Exactamente una es la principal:
 * a esa entra por defecto. Guardar cierra sus sesiones abiertas para que el cambio rija de inmediato.
 */
export function AgenciasUsuario({ usuario, roles, onCerrar, onGuardado }: {
  usuario: { id: string; nombre: string } | null;
  roles: Array<{ id: string; nombre: string }>;
  onCerrar: () => void;
  onGuardado: () => void;
}) {
  const [agencias, setAgencias] = useState<Agencia[]>([]);
  const [asig, setAsig] = useState<Asignacion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (!usuario) return;
    setAsig(null); setError(null);
    Promise.all([api<Agencia[]>('/agencias'), api<Asignacion[]>(`/usuarios/${usuario.id}/agencias`)])
      .then(([a, u]) => { setAgencias(a.filter((x) => x.estado === 'ACTIVA')); setAsig(u.map(({ agenciaId, rolId, principal }) => ({ agenciaId, rolId, principal }))); })
      .catch((e: Error) => setError(e.message));
  }, [usuario]);

  const de = (id: string) => asig?.find((a) => a.agenciaId === id);
  const alternar = (ag: Agencia) => setAsig((l) => {
    if (!l) return l;
    if (l.some((a) => a.agenciaId === ag.id)) {
      const resto = l.filter((a) => a.agenciaId !== ag.id);
      // Si se quitó la principal, la primera que quede pasa a serlo.
      return resto.some((a) => a.principal) || !resto.length ? resto : resto.map((a, i) => ({ ...a, principal: i === 0 }));
    }
    return [...l, { agenciaId: ag.id, rolId: l[0]?.rolId ?? roles[0]?.id ?? '', principal: l.length === 0 }];
  });
  const cambiar = (id: string, p: Partial<Asignacion>) => setAsig((l) => l && l.map((a) =>
    a.agenciaId === id ? { ...a, ...p } : p.principal ? { ...a, principal: false } : a));

  const guardar = async () => {
    if (!usuario || !asig) return;
    setGuardando(true); setError(null);
    try {
      await api(`/usuarios/${usuario.id}/agencias`, { method: 'PUT', body: { asignaciones: asig } });
      onGuardado();
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); }
    finally { setGuardando(false); }
  };

  return (
    <Dialogo abierto={usuario !== null} titulo={`Agencias de ${usuario?.nombre ?? ''}`}
      descripcion="Marca dónde trabaja y con qué rol. Puede tener un rol distinto en cada agencia."
      onCerrar={onCerrar}
      acciones={<><Boton onClick={onCerrar}>Cancelar</Boton>
        <Boton variant="primary" disabled={guardando || !asig?.length} onClick={() => void guardar()}>{guardando ? 'Guardando…' : 'Guardar'}</Boton></>}>
      {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
      {asig === null ? (!error && <p className="t-muted">Cargando…</p>) : (
        <ul className="asignaciones">
          {agencias.map((ag) => {
            const a = de(ag.id);
            return (
              <li key={ag.id} className={`asignacion ${a ? 'is-asignada' : ''}`}>
                <label className="check asignacion__check">
                  <input type="checkbox" checked={Boolean(a)} onChange={() => alternar(ag)} />
                  <span><b>{ag.nombre}</b><small>{ag.codigo}{ag.principal ? ' · sede principal' : ''}</small></span>
                </label>
                {a && (
                  <>
                    <select className="field__input asignacion__rol" value={a.rolId} onChange={(e) => cambiar(ag.id, { rolId: e.target.value })} aria-label={`Rol en ${ag.nombre}`}>
                      {!roles.some((r) => r.id === a.rolId) && <option value={a.rolId}>{a.rolId}</option>}
                      {roles.map((r) => <option key={r.id} value={r.id}>{r.nombre}</option>)}
                    </select>
                    <label className="asignacion__principal" title="Agencia a la que entra por defecto">
                      <input type="radio" name="principal" checked={a.principal} onChange={() => cambiar(ag.id, { principal: true })} /> Principal
                    </label>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Dialogo>
  );
}
