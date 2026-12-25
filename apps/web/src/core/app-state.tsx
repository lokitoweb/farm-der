import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, borrarAcceso, leerAcceso, logout as logoutApi, refrescar, cambiarAgencia as cambiarAgenciaApi, type AgenciaSesion } from './api';
import type { Dataset, NavGrupo, Rol } from './types';
import { Acceso } from '@/modules/auth/Acceso';
import { Boton } from '@/ui/primitives';

export interface EmpresaSesion { id: string; nombre: string; razonSocial: string; ruc: string; color: string; matriz: boolean }

interface Yo {
  usuario: { id: string; nombre: string; fotoUrl?: string | null };
  rol: Rol;
  permisos: string[];
  navegacion: NavGrupo[];
  empresa: EmpresaSesion;
  agencia: AgenciaSesion | null;
  agencias: AgenciaSesion[];
}

interface Estado {
  dataset: Dataset;
  rol: Rol;
  sesion: { usuario: { id: string; nombre: string; fotoUrl?: string | null }; rolId: string };
  permisos: string[];
  navegacion: NavGrupo[];
  navegacionVisible: NavGrupo[];
  puede: (permiso: string) => boolean;
  cerrarSesion: () => Promise<void>;
  refrescarDatos: () => Promise<void>;
  /** Vuelve a pedir /auth/yo (tras cambiar nombre, foto o permisos). */
  recargarSesion: () => Promise<void>;
  empresa: EmpresaSesion;
  agencia: AgenciaSesion | null;
  agencias: AgenciaSesion[];
  /** Trabaja en otra agencia: cambian el rol, los permisos, el menú y los datos. */
  cambiarAgencia: (agenciaId: string) => Promise<void>;
}

const Ctx = createContext<Estado | null>(null);

type Fase =
  | { tipo: 'cargando' }
  | { tipo: 'sin-sesion' }
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'listo'; yo: Yo; dataset: Dataset };

/** Pantalla de carga de index.html: se funde con lo que haya detrás en vez de cortarse. */
export function mostrarCarga(visible: boolean) {
  document.getElementById('arranque')?.classList.toggle('is-fuera', !visible);
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [fase, setFase] = useState<Fase>({ tipo: 'cargando' });

  useEffect(() => { mostrarCarga(fase.tipo === 'cargando'); }, [fase.tipo]);

  const cargar = useCallback(async () => {
    // Atajo de desarrollo para revisar pantallas: /?usuario=x&clave=y.
    // Solo existe en el servidor de desarrollo; en el build de producción no se compila.
    if (import.meta.env.DEV && !leerAcceso()) {
      const p = new URLSearchParams(window.location.search);
      const u = p.get('usuario');
      const c = p.get('clave');
      // Las credenciales no quedan en la barra ni en el historial del navegador.
      if (u || c) window.history.replaceState(null, '', window.location.pathname);
      if (u && c) {
        try {
          const { login } = await import('./api');
          const r = await login(u, c);
          // Si el perfil pide segundo factor, se deja que la pantalla de acceso lo resuelva.
          if (!('accessToken' in r)) {
            setFase({ tipo: 'sin-sesion' });
            return;
          }
        } catch { /* se muestra el login normal */ }
      }
    }
    setFase({ tipo: 'cargando' });
    try {
      if (!leerAcceso() && !(await refrescar())) {
        setFase({ tipo: 'sin-sesion' });
        return;
      }
      const [yo, dataset] = await Promise.all([
        api<Yo>('/auth/yo'),
        api<Dataset>('/datos'),
      ]);
      setFase({ tipo: 'listo', yo, dataset });
    } catch (e) {
      // Solo una sesión rechazada lleva al login; una caída de red o del servidor se reintenta.
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        borrarAcceso();
        setFase({ tipo: 'sin-sesion' });
      } else {
        setFase({ tipo: 'error', mensaje: e instanceof ApiError ? e.message : 'Revisa tu conexión a internet.' });
      }
    }
  }, []);

  useEffect(() => { void cargar(); }, [cargar]);
  // Servidor reiniciándose o corte breve: se reintenta solo, sin quedarse en el aviso.
  useEffect(() => {
    if (fase.tipo !== 'error') return;
    const t = setTimeout(() => void cargar(), 5000);
    return () => clearTimeout(t);
  }, [fase, cargar]);
  useEffect(() => {
    const expiro = () => setFase((f) => (f.tipo === 'listo' ? { tipo: 'sin-sesion' } : f));
    window.addEventListener('dermofarm:sesion-expirada', expiro);
    return () => window.removeEventListener('dermofarm:sesion-expirada', expiro);
  }, []);

  const cerrarSesion = useCallback(async () => {
    await logoutApi();
    // Recarga completa: borra de memoria los datos del usuario anterior y vuelve al inicio,
    // así el siguiente usuario no aterriza en la última pantalla del anterior.
    window.location.replace('/');
  }, []);

  const refrescarDatos = useCallback(async () => {
    const dataset = await api<Dataset>('/datos');
    setFase((f) => (f.tipo === 'listo' ? { ...f, dataset } : f));
  }, []);

  const recargarSesion = useCallback(async () => {
    const yo = await api<Yo>('/auth/yo');
    setFase((f) => (f.tipo === 'listo' ? { ...f, yo } : f));
  }, []);

  const cambiarAgencia = useCallback(async (agenciaId: string) => {
    if (fase.tipo !== 'listo') return;
    await cambiarAgenciaApi(fase.yo.empresa.id, agenciaId);
    // Recarga completa: ningún dato ni pantalla de la agencia anterior queda en memoria.
    window.location.replace('/panel');
  }, [fase]);

  const valor = useMemo<Estado | null>(() => {
    if (fase.tipo !== 'listo') return null;
    const { yo, dataset } = fase;
    const set = new Set(yo.permisos);
    const rol: Rol = { ...yo.rol, permisos: yo.permisos };
    return {
      dataset,
      rol,
      sesion: { usuario: yo.usuario, rolId: yo.rol.id },
      permisos: yo.permisos,
      navegacion: yo.navegacion,
      navegacionVisible: yo.navegacion,
      puede: (p: string) => set.has(p),
      cerrarSesion,
      refrescarDatos,
      recargarSesion,
      empresa: yo.empresa,
      agencia: yo.agencia,
      agencias: yo.agencias ?? [],
      cambiarAgencia,
    };
  }, [fase, cerrarSesion, refrescarDatos, recargarSesion, cambiarAgencia]);

  if (fase.tipo === 'cargando') return null; // se ve la pantalla de carga de index.html

  if (fase.tipo === 'error') {
    return (
      <div className="arranque" role="alert">
        <div className="arranque__nombre">Dermofarm</div>
        <div className="arranque__lema">Soluciones en Dermatología</div>
        <p className="arranque__estado">{fase.mensaje}</p>
        <Boton variant="primary" onClick={() => void cargar()}>Reintentar</Boton>
      </div>
    );
  }

  if (fase.tipo === 'sin-sesion') {
    return <Acceso onSesion={() => void cargar()} />;
  }

  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}

export function useApp(): Estado {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useApp debe usarse dentro de AppProvider');
  return ctx;
}

/** Renderiza children solo si el rol activo tiene el permiso. */
export function Gate({ permiso, children, siNo = null }: { permiso: string; children: ReactNode; siNo?: ReactNode }) {
  const { puede } = useApp();
  return <>{puede(permiso) ? children : siNo}</>;
}
