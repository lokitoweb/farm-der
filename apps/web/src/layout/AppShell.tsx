import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useApp } from '@/core/app-state';
import { Avatar, BrandMark, Credito } from '@/ui/primitives';
import { Icon, type NombreIcono } from '@/ui/icons';
import { useCerrarAfuera } from '@/ui/useCerrarAfuera';
import { Campana } from './Campana';

export function AppShell() {
  const { rol, sesion, navegacionVisible, cerrarSesion, empresa, agencia, agencias, cambiarAgencia } = useApp();
  const [menu, setMenu] = useState(false);
  const refCuenta = useCerrarAfuera(menu, () => setMenu(false));
  const [menuAgencia, setMenuAgencia] = useState(false);
  const refAgencia = useCerrarAfuera(menuAgencia, () => setMenuAgencia(false));
  const [cambiando, setCambiando] = useState<string | null>(null);
  const irAAgencia = async (id: string) => {
    if (id === agencia?.id) { setMenuAgencia(false); return; }
    setCambiando(id);
    try { await cambiarAgencia(id); } catch { setCambiando(null); }
  };
  const [menuMovil, setMenuMovil] = useState(false);
  // Preferencia de cada usuario en su navegador; sin almacenamiento, el menú arranca colapsado.
  const [fijo, setFijo] = useState(() => { try { return localStorage.getItem('dermofarm.menu.fijo') === '1'; } catch { return false; } });
  // Tras colapsar con el botón, el hover no lo reabre hasta que el mouse salga del menú.
  const [forzarCierre, setForzarCierre] = useState(false);
  const alternarFijo = (e: React.MouseEvent<HTMLButtonElement>) => {
    const nuevo = !fijo;
    try { localStorage.setItem('dermofarm.menu.fijo', nuevo ? '1' : '0'); } catch { /* sin almacenamiento */ }
    setFijo(nuevo);
    if (!nuevo) { setForzarCierre(true); e.currentTarget.blur(); }
  };
  const loc = useLocation();

  const { grupo, item } = useMemo(() => {
    // La ruta más específica gana: /almacen/transferencias no es «Stock» (/almacen).
    let mejor: { grupo: string; item: (typeof navegacionVisible)[number]['items'][number] | undefined } = { grupo: '', item: undefined };
    for (const g of navegacionVisible) {
      for (const i of g.items) {
        if ((loc.pathname === i.ruta || loc.pathname.startsWith(i.ruta + '/')) && i.ruta.length > (mejor.item?.ruta.length ?? -1)) mejor = { grupo: g.titulo, item: i };
      }
    }
    return mejor;
  }, [navegacionVisible, loc.pathname]);

  return (
    <div className={`shell ${menuMovil ? 'shell--menu' : ''} ${fijo ? 'shell--fijo' : ''} ${forzarCierre ? 'shell--cerrado' : ''}`}>
      <a href="#contenido" className="saltar-contenido">Saltar al contenido</a>

      <aside className="sidebar" onMouseLeave={() => setForzarCierre(false)}>
        <div className="sidebar__brand">
          <span className="sidebar__logo"><BrandMark variant="dark" size="sm" /></span>
          <button className="sidebar__fijar" onClick={alternarFijo} aria-pressed={fijo}
            aria-label={fijo ? 'Colapsar menú' : 'Mantener menú abierto'} title={fijo ? 'Colapsar menú' : 'Mantener menú abierto'}>
            <Icon name="panel" size={18} />
          </button>
        </div>

        <nav className="sidebar__nav">
          {navegacionVisible.map((g) => (
            <div className="navgroup" key={g.titulo}>
              {g.titulo && <p className="navgroup__title">{g.titulo}</p>}
              {g.items.map((i) => (
                <NavLink
                  key={i.id}
                  to={i.ruta}
                  end
                  className={({ isActive }) => `navitem ${isActive ? 'is-active' : ''}`}
                  onClick={() => setMenuMovil(false)}
                  title={i.etiqueta}
                >
                  <Icon name={i.icono as NombreIcono} size={18} />
                  <span>{i.etiqueta}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar__foot">
          <div className="perfil">
            <NavLink to="/perfil" className="perfil__link" title="Mi perfil" onClick={() => setMenuMovil(false)}>
              <Avatar nombre={sesion.usuario.nombre} fotoUrl={sesion.usuario.fotoUrl} />
              <div className="perfil__txt">
                <p className="perfil__nombre">{sesion.usuario.nombre}</p>
                <p className="perfil__rol">{rol.nombre}</p>
              </div>
            </NavLink>
          </div>
          <Credito donde="enMenu" />
        </div>
      </aside>

      {menuMovil && <button type="button" className="sidebar__velo" aria-label="Cerrar menú" onClick={() => setMenuMovil(false)} />}

      <div className="main">
        <header className="topbar">
          <div className="topbar__left">
            <button className="topbar__menu" onClick={() => setMenuMovil((v) => !v)} aria-label="Menú">
              <Icon name="menu" size={20} />
            </button>
            <nav className="crumbs" aria-label="Ruta">
              {grupo && <span className="crumbs__item">{grupo}</span>}
              {item && <>{grupo && <Icon name="chevron" size={12} />}<span className="crumbs__item crumbs__item--actual">{item.etiqueta}</span></>}
            </nav>
          </div>

          <div className="topbar__right">
            <span className="chip chip--empresa" title={`${empresa.razonSocial || empresa.nombre}${empresa.ruc ? ' · RUC ' + empresa.ruc : ''}`}
              style={{ '--empresa-color': empresa.color } as React.CSSProperties}>
              <span className="chip__punto" aria-hidden />
              <span className="chip__txt">{empresa.nombre}</span>
            </span>
            {agencia && (
              <div className="selector-agencia" ref={refAgencia}>
                <button className="selector-agencia__boton" onClick={() => agencias.length > 1 && setMenuAgencia((v) => !v)}
                  aria-haspopup={agencias.length > 1 ? 'menu' : undefined} aria-expanded={menuAgencia}
                  title={agencias.length > 1 ? 'Cambiar de agencia' : 'Agencia de trabajo'} disabled={agencias.length < 2}>
                  <Icon name="store" size={15} />
                  <span className="selector-agencia__txt"><b>{agencia.nombre}</b></span>
                  {agencias.length > 1 && <Icon name="down" size={13} />}
                </button>
                {menuAgencia && (
                  <div className="selector-agencia__menu" role="menu">
                    <p className="selector-agencia__titulo">Cambiar de agencia</p>
                    {agencias.map((a) => (
                      <button key={a.id} role="menuitemradio" aria-checked={a.id === agencia.id} disabled={cambiando !== null}
                        className={`selector-agencia__item ${a.id === agencia.id ? 'is-actual' : ''}`} onClick={() => void irAAgencia(a.id)}>
                        <span><b>{a.nombre}</b><small>{a.rol_nombre}</small></span>
                        {cambiando === a.id ? <Icon name="sync" size={14} /> : a.id === agencia.id ? <Icon name="check" size={14} /> : null}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <span className="chip chip--sync" title="Conectado">
              <Icon name="sync" size={14} />
              <span className="chip__txt">En línea</span>
            </span>
            <Campana />
            <div className="cuenta" ref={refCuenta}>
              <button className="cuenta__boton" onClick={() => setMenu((v) => !v)} aria-expanded={menu} aria-haspopup="menu">
                <Avatar nombre={sesion.usuario.nombre} fotoUrl={sesion.usuario.fotoUrl} />
                <span className="cuenta__txt">
                  <b>{sesion.usuario.nombre}</b>
                  <small>{rol.nombre}</small>
                </span>
                <Icon name="down" size={14} />
              </button>
              {menu && (
                  <div className="cuenta__menu" role="menu">
                    <div className="cuenta__cabeza">
                      <b>{sesion.usuario.nombre}</b>
                      <small>{rol.nombre}</small>
                    </div>
                    <NavLink role="menuitem" className="cuenta__item" to="/perfil" onClick={() => setMenu(false)}>
                      <Icon name="user" size={16} /> Mi cuenta
                    </NavLink>
                    <hr />
                    <button role="menuitem" className="cuenta__item" onClick={() => void cerrarSesion()}>
                      <Icon name="logout" size={16} /> Cerrar sesión
                    </button>
                  </div>
              )}
            </div>
          </div>
        </header>

        <main className="content" id="contenido" tabIndex={-1}>
          <Outlet />
        </main>
        <BarraEstado />
      </div>
    </div>
  );
}

/** Barra de estado inferior, como en un programa de escritorio: atajos de teclado y hora. No repite lo de la barra superior. */
function BarraEstado() {
  const [ahora, setAhora] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setAhora(new Date()), 30_000); return () => clearInterval(t); }, []);
  return (
    <footer className="barra-estado" aria-label="Barra de estado">
      <span className="barra-estado__listo"><i /> Listo</span>
      <span className="barra-estado__atajos">
        <span><kbd>Enter</kbd> siguiente campo</span>
        <span><kbd>F2</kbd> nuevo</span>
        <span><kbd>F3</kbd> buscar</span>
        <span><kbd>F10</kbd> guardar</span>
        <span><kbd>F4</kbd> calendario</span>
        <span><kbd>Esc</kbd> cerrar</span>
      </span>
      <span className="barra-estado__hora">
        {ahora.toLocaleDateString('es-PE', { weekday: 'short', day: '2-digit', month: 'short' })} · {ahora.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}
      </span>
    </footer>
  );
}
