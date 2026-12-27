import { Link, useNavigate } from 'react-router-dom';
import { useApp } from '@/core/app-state';
import { money, num, pct, semaforo } from '@/core/format';
import { Boton, Encabezado, Insignia, Kpi, Tarjeta, TarjetaTitulo } from '@/ui/primitives';
import { Icon, type NombreIcono } from '@/ui/icons';
import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { useEnVivo, aQuery, rango as rangoDias } from '@/ui/Filtros';
import { SelectorFechas, etiquetaRango, type Rango } from '@/ui/SelectorFechas';

interface Prep { id: string; codigo: string; estado: string; formula: string; paciente: string | null }
const ESTADO_PREP: Record<string, { texto: string; tono: 'info' | 'warn' | 'ok' }> = {
  PENDIENTE: { texto: 'Por preparar', tono: 'info' }, EN_PREPARACION: { texto: 'En preparación', tono: 'warn' },
  PREPARADA: { texto: 'Por verificar', tono: 'warn' }, VERIFICADA: { texto: 'Lista', tono: 'ok' },
};

export function Panel() {
  const { dataset, rol, sesion, navegacionVisible, puede } = useApp();
  const navegar = useNavigate();
  const hoyIso = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
  const bajasHoy = dataset.movimientos.filter((m) => m.cantidad < 0 && m.fecha.startsWith(hoyIso)).length;
  // La vista sale de los permisos, no del nombre del rol: un rol creado desde
  // Roles y permisos (o el Superadmin) recibe el panel que le corresponde.
  const vista = puede('costos.ver') ? 'GERENCIA' : puede('produccion.ejecutar') ? 'PRODUCCION'
    : puede('inventario.mover') ? 'ALMACEN' : puede('cobranza.ver') ? 'VENDEDOR' : puede('catalogo.ver') ? 'CLIENTE' : 'SOPORTE';
  const k = dataset.kpis;
  // Mostrador y laboratorio siguen las preparaciones de su agencia.
  const conPreps = (vista === 'PRODUCCION' || vista === 'VENDEDOR') && (puede('produccion.ver') || puede('recetas_medicas.ver'));
  const [preps, setPreps] = useState<Prep[] | null>(null);
  useEffect(() => { if (conPreps) api<Prep[]>('/preparaciones').then(setPreps).catch(() => {}); }, [conPreps]);
  const enEstado = (...e: string[]) => (preps ?? []).filter((x) => e.includes(x.estado));
  const cuantas = (...e: string[]) => (preps ? num(enEstado(...e).length) : '—'); // sin dato no se muestra un cero
  const pendientes = vista === 'VENDEDOR' ? enEstado('VERIFICADA', 'PREPARADA', 'EN_PREPARACION', 'PENDIENTE') : enEstado('PREPARADA', 'EN_PREPARACION', 'PENDIENTE');
  // Ventas y utilidad del rango elegido, recalculadas cada 30 s (solo perfiles con tablero).
  const conTablero = puede('dashboard.ver');
  const [rango, setRango] = useState<Rango>(() => rangoDias(30));
  const [res, setRes] = useState<Record<string, { actual: number; variacion: number }> | null>(null);
  const hace = useEnVivo(async () => {
    if (!conTablero) return;
    const r = await api<{ filas: Array<{ indicador: string; actual: number; variacion: number }> }>(`/reportes/G-01${aQuery(rango)}`);
    setRes(Object.fromEntries(r.filas.map((x) => [x.indicador, x])));
  }, [rango.desde, rango.hasta, conTablero], 30);
  const ventas = res?.['Ventas netas'] ?? { actual: k.ventasNetas, variacion: k.variacionVentas };
  const utilidad = res?.['Utilidad bruta']?.actual ?? k.utilidadBruta;
  const margen = res?.['Margen bruto %']?.actual ?? k.margen;
  const hora = new Date().getHours();
  const saludo = hora < 12 ? 'Buenos días' : hora < 19 ? 'Buenas tardes' : 'Buenas noches';
  const primerNombre = sesion.usuario.nombre.split(' ')[0];

  const accesos = navegacionVisible.flatMap((g) => g.items).filter((i) => i.ruta !== '/panel').slice(0, 4);

  return (
    <div className="inicio">
      <div className="saludo">
        <div>
          <h1 className="saludo__title">{saludo}, {primerNombre}</h1>
          <p className="saludo__sub">{rol.nombre} · {rol.descripcion}</p>
        </div>
        {conTablero && (
          <div className="saludo__acciones">
            <span className="en-vivo" title="Se actualiza solo cada 30 segundos"><i />En vivo · {hace === null ? 'cargando' : hace < 5 ? 'recién actualizado' : `hace ${hace} s`}</span>
            <SelectorFechas valor={rango} onChange={setRango} />
          </div>
        )}
      </div>

      {vista === 'SOPORTE' ? (
        <Tarjeta>
          <TarjetaTitulo titulo="Acceso de soporte" subtitulo="Break-glass sin datos de negocio" />
          <p className="t-muted">
            Este perfil no puede ver pedidos, ventas, costos ni clientes. Solo métricas del sistema, registros
            de aplicación y configuración. Cada acceso requiere aprobación del Gerente y queda auditado.
          </p>
        </Tarjeta>
      ) : (
        <>
          <div className="grid grid--auto">
            {vista === 'GERENCIA' && (
              <>
                <Kpi label="Ventas netas" valor={money(ventas.actual)} delta={pct(ventas.variacion)} deltaTono={ventas.variacion >= 0 ? 'up' : 'down'} nota={`${etiquetaRango(rango).toLowerCase()} · vs. período anterior`} icono="up" />
                <Kpi label="Utilidad bruta" valor={money(utilidad)} nota={pct(margen) + ' de margen'} icono="spark" />
                <Kpi label="Por cobrar" valor={money(k.porCobrar)} nota={money(k.vencido) + ' vencido'} icono="wallet" />
                <Kpi label="Productos activos" valor={num(dataset.productos.length)} nota="en el catálogo" icono="tag" />
              </>
            )}
            {vista === 'PRODUCCION' && (
              <>
                <Kpi label="Por preparar" valor={cuantas('PENDIENTE')} nota="esperan al laboratorio" icono="clipboard" />
                <Kpi label="En preparación" valor={cuantas('EN_PREPARACION')} nota="en curso" icono="flask" />
                <Kpi label="Por verificar" valor={cuantas('PREPARADA')} nota="firma del químico" icono="check" />
                <Kpi label="Insumos bajo mínimo" valor={num(dataset.insumos.filter((i) => i.estado === 'BAJO_MINIMO').length)} nota="avisar a almacén" icono="sack" />
              </>
            )}
            {vista === 'ALMACEN' && (
              <>
                <Kpi label="Insumos" valor={num(dataset.insumos.length)} nota={`${dataset.insumos.filter((i) => i.estado === 'BAJO_MINIMO').length} bajo mínimo`} icono="sack" />
                <Kpi label="Salidas de hoy" valor={num(bajasHoy)} nota="consumos, ventas y mermas" icono="ledger" />
                <Kpi label="Valor del stock" valor={money(dataset.insumos.reduce((s, i) => s + i.valorizado, 0))} nota="al CPP" icono="box" />
                <Kpi label="Merma valorizada" valor={money(k.mermaValorizada)} nota={pct(k.mermaPct)} icono="alert" />
              </>
            )}
            {vista === 'VENDEDOR' && (
              <>
                <Kpi label="Listas para entregar" valor={cuantas('VERIFICADA')} nota="preparaciones verificadas" icono="check" />
                <Kpi label="En laboratorio" valor={cuantas('PENDIENTE', 'EN_PREPARACION', 'PREPARADA')} nota="preparaciones en curso" icono="flask" />
                <Kpi label="Cartera" valor={money(k.porCobrar)} nota={money(k.vencido) + ' vencido'} icono="wallet" />
                <Kpi label="Clientes activos" valor={num(dataset.clientes.length)} nota="con y sin deuda" icono="user" />
              </>
            )}
            {vista === 'CLIENTE' && (() => {
              const mios = dataset.misPedidos ?? [];
              const ultimo = mios[0];
              return (
                <>
                  <Kpi label="Mi saldo" valor={money(dataset.miSaldo ?? 0)} nota="cuentas por pagar" icono="wallet" />
                  <Kpi label="Mis pedidos" valor={String(mios.length)} nota="últimos registrados" icono="clipboard" />
                  <Kpi
                    label="Último pedido"
                    valor={ultimo ? ultimo.codigo.replace('PED-2026-', '#') : '—'}
                    nota={ultimo ? money(ultimo.total) : 'sin pedidos'}
                    icono="bread"
                  />
                  <Kpi
                    label="Entrega"
                    valor={ultimo ? ultimo.fechaEntrega : '—'}
                    nota={ultimo ? ultimo.estado.toLowerCase().replace('_', ' ') : ''}
                    icono="truck"
                  />
                </>
              );
            })()}
          </div>

          <div className="grid grid--12">
            {vista !== 'CLIENTE' && <Tarjeta className="col-7" padding="none">
              <div className="card__head card__head--padded">
                <div>
                  <h3 className="card__title">
                    {vista === 'ALMACEN' ? 'Stock crítico' : vista === 'GERENCIA' ? 'Productos por margen' : 'Preparaciones pendientes'}
                  </h3>
                  <p className="card__sub">Lo que requiere tu atención ahora</p>
                </div>
                <Boton variant="ghost" iconoDer="chevron" onClick={() => navegar(vista === 'ALMACEN' ? '/almacen' : vista === 'GERENCIA' ? '/gerencia/dashboard' : '/produccion/preparaciones')}>Ver todo</Boton>
              </div>

              {vista === 'ALMACEN' ? (
                <ul className="listado">
                  {dataset.insumos.filter((i) => i.estado === 'BAJO_MINIMO').slice(0, 5).map((i) => (
                    <li key={i.id}>
                      <span className="listado__icono"><Icon name="sack" size={16} /></span>
                      <div className="listado__txt">
                        <strong>{i.nombre}</strong>
                        <span>{num(i.stock)} {i.unidad} · mínimo {num(i.minimo)}</span>
                      </div>
                      <Insignia tono={i.estado === 'BAJO_MINIMO' ? 'danger' : 'ok'} punto>
                        {i.estado === 'BAJO_MINIMO' ? 'Reponer' : 'OK'}
                      </Insignia>
                    </li>
                  ))}
                </ul>
              ) : vista !== 'GERENCIA' ? (
                <ul className="listado">
                  {preps && pendientes.length === 0 && <li><div className="listado__txt"><span>No hay preparaciones pendientes.</span></div></li>}
                  {pendientes.slice(0, 6).map((x) => (
                    <li key={x.id}>
                      <span className="listado__icono"><Icon name="flask" size={16} /></span>
                      <div className="listado__txt">
                        <strong>{x.formula}</strong>
                        <span>{x.codigo}{x.paciente ? ` · ${x.paciente}` : ''}</span>
                      </div>
                      <Insignia tono={ESTADO_PREP[x.estado].tono} punto>{ESTADO_PREP[x.estado].texto}</Insignia>
                    </li>
                  ))}
                </ul>
              ) : (
                <ul className="listado">
                  {dataset.topProductos.slice(0, 5).map((p) => {
                    const s = semaforo(p.margen, p.margenObjetivo);
                    return (
                      <li key={p.id}>
                        <span className="listado__icono"><Icon name="tag" size={16} /></span>
                        <div className="listado__txt">
                          <strong>{p.nombre}</strong>
                          <span>{money(p.ventas)} · {num(p.unidades)} u</span>
                        </div>
                        <Insignia tono={s === 'ok' ? 'ok' : s === 'warn' ? 'warn' : 'danger'}>{pct(p.margen)}</Insignia>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Tarjeta>}

            <div className={`${vista === 'CLIENTE' ? 'col-12' : 'col-5'} apilar`}>
              <Tarjeta>
                <TarjetaTitulo titulo="Accesos rápidos" />
                <div className="accesos">
                  {accesos.map((a) => (
                    <Link key={a.id} to={a.ruta} className="acceso-card">
                      <Icon name={a.icono as NombreIcono} size={18} />
                      <span>{a.etiqueta}</span>
                      <Icon name="chevron" size={14} />
                    </Link>
                  ))}
                </div>
              </Tarjeta>

              <Tarjeta>
                <TarjetaTitulo titulo="Mi sesión" />
                <dl className="datos">
                  <div><dt>Perfil</dt><dd>{rol.nombre}</dd></div>
                  <div><dt>Acceso</dt><dd>{rol.perfil === 'web' ? 'Navegador' : rol.perfil === 'tablet' ? 'Tablet de planta' : 'App móvil'}</dd></div>
                  <div><dt>Permisos</dt><dd>{rol.permisos.length}</dd></div>
                  <div><dt>Última sincronización</dt><dd>{hace === null ? 'cargando…' : hace < 5 ? 'recién' : hace < 60 ? `hace ${hace} s` : `hace ${Math.floor(hace / 60)} min`}</dd></div>
                </dl>
              </Tarjeta>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
