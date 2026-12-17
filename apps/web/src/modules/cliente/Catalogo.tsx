import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/core/app-state';
import { money } from '@/core/format';
import { Boton, Buscador, Encabezado, Insignia, Tarjeta, Vacio } from '@/ui/primitives';
import { Paginador, usePaginado } from '@/ui/Paginador';
import { Icon } from '@/ui/icons';
import { NuevoPedido } from '@/modules/ventas/NuevoPedido';
import { api, urlApi } from '@/core/api';

/** pedible = false (Parámetros → ofertas_pedido_cliente): el cliente solo ve el aviso y la pide a su vendedor. */
interface Promo { id: string; productoId: string; producto: string; titulo: string; precioConIgv: number; precioNormal: number; hasta: string; disponible: number; pedible?: boolean }

export function Catalogo() {
  const { dataset, puede, refrescarDatos } = useApp();
  const [cat, setCat] = useState('todas');
  const [q, setQ] = useState('');
  const [carrito, setCarrito] = useState<Record<string, number>>({});
  const [confirmando, setConfirmando] = useState(false);
  const [registrado, setRegistrado] = useState<string | null>(null);
  // Promociones: salen del stock disponible, con precio propio (la cantidad la valida el servidor).
  const [promos, setPromos] = useState<Promo[]>([]);
  const [enPromo, setEnPromo] = useState<Record<string, number>>({});
  const cargarPromos = () => api<Promo[]>('/promociones/vigentes').then(setPromos).catch(() => {});
  useEffect(() => { void cargarPromos(); }, []);
  const sumarPromo = (x: Promo) => setEnPromo((c) => ({ ...c, [x.id]: Math.min((c[x.id] ?? 0) + 1, x.disponible) }));

  const productos = dataset.categorias.flatMap((c) =>
    dataset.productos.filter((p) => p.categoriaId === c.id && p.estado === 'ACTIVO' && !p.insumoId).map((p) => ({ ...p, categoria: c.nombre })),
  );

  const normal = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const buscado = normal(q.trim());
  const lista = productos.filter((p) => (cat === 'todas' || p.categoriaId === cat)
    && (!buscado || normal(`${p.nombre} ${p.codigo ?? ''} ${p.categoria}`).includes(buscado)));
  // Cada hoja trae 4 filas completas según las columnas que caben (7 columnas → 28), así no quedan huecos.
  const rejilla = useRef<HTMLDivElement>(null);
  const [columnas, setColumnas] = useState(6);
  useEffect(() => {
    const el = rejilla.current;
    if (!el) return;
    const medir = () => setColumnas(Math.max(1, getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length));
    medir();
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pag = usePaginado(lista, columnas * 4);
  useEffect(() => { document.querySelector('.main')?.scrollTo({ top: 0, behavior: 'smooth' }); }, [pag.pagina]);
  const items = [...Object.values(carrito), ...Object.values(enPromo)].reduce((s, n) => s + n, 0);
  const total = useMemo(
    () => productos.reduce((s, p) => s + (carrito[p.id] ?? 0) * p.precioConIgv, 0) + promos.reduce((s, x) => s + (enPromo[x.id] ?? 0) * x.precioConIgv, 0),
    [carrito, productos, enPromo, promos],
  );

  const sumar = (id: string) => setCarrito((c) => ({ ...c, [id]: (c[id] ?? 0) + 1 }));

  // El pedido más reciente del propio cliente, tal como lo devuelve el servidor.
  const ultimo = dataset.misPedidos?.[0];

  return (
    <>
      <Encabezado
        titulo="Catálogo"
        descripcion="Elige tus productos y la cantidad · te lo llevamos a tu tienda"
        acciones={registrado && <Insignia tono="ok" punto>Pedido {registrado} registrado</Insignia>}
      />

      {promos.length > 0 && (
        <section className="promos" aria-label="Promociones">
          {promos.map((x) => (
            <article className="promo" key={x.id}>
              <div><Insignia tono="ok">Promoción</Insignia><h3>{x.titulo}</h3>
                <p>{x.producto} · <s>{money(x.precioNormal)}</s> <strong>{money(x.precioConIgv)}</strong></p>
                <small>Quedan {x.disponible} · hasta el {x.hasta.split('-').reverse().join('/')}</small></div>
              {x.pedible ? <button className="prod__add" disabled={(enPromo[x.id] ?? 0) >= x.disponible} onClick={() => sumarPromo(x)} aria-label={`Agregar ${x.titulo}`}><Icon name="plus" size={16} /></button>
                : <small className="t-muted">Pídesela a tu vendedor</small>}
            </article>
          ))}
        </section>
      )}

      <div className="catalogo__barra">
      <div className="chips">
        <button className={`chipfilter ${cat === 'todas' ? 'is-active' : ''}`} onClick={() => setCat('todas')}>Todo <b>{productos.length}</b></button>
        {/* Solo las categorías con productos a la venta: una vacía (aún sin clasificar nada en ella) no se ofrece como filtro. */}
        {dataset.categorias.map((c) => ({ ...c, n: productos.filter((p) => p.categoriaId === c.id).length })).filter((c) => c.n > 0).map((c) => (
          <button key={c.id} className={`chipfilter ${cat === c.id ? 'is-active' : ''}`} onClick={() => setCat(c.id)}>{c.nombre} <b>{c.n}</b></button>
        ))}
      </div>
        <Buscador valor={q} onChange={setQ} placeholder="Buscar producto o código…" />
      </div>

      {pag.total === 0 && <Vacio titulo="Sin resultados" detalle={q ? `Nada coincide con «${q}».` : 'No hay productos en esta categoría.'} icono="search" />}
      <div className="grid grid--auto catalogo__rejilla" ref={rejilla}>
        {pag.visibles.map((p) => (
          <article className="prod" key={p.id}>
            <div className={`prod__tile prod__tile--${p.categoriaId}`}>
              {p.imagenUrl ? <img className="prod__img" src={urlApi(p.imagenUrl)} alt={p.nombre} loading="lazy" /> : <span className="prod__inicial">{p.nombre.charAt(0)}</span>}
              <Insignia tono="neutral">{p.categoria}</Insignia>
            </div>
            <div className="prod__body">
              <h3 className="prod__nombre">{p.nombre}</h3>
              <p className="prod__unidad">por {p.unidad.toLowerCase()}</p>
              <div className="prod__foot">
                <strong className="prod__precio">{money(p.precioConIgv)}</strong>
                <button className="prod__add" onClick={() => sumar(p.id)} aria-label={`Agregar ${p.nombre}`}>
                  <Icon name="plus" size={16} />
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
      <Paginador {...pag} />

      {items > 0 && (
        <div className="carrito">
          <div className="carrito__info">
            <span className="carrito__badge">{items}</span>
            <div>
              <strong>{items} {items === 1 ? 'producto' : 'productos'}</strong>
              <p>Total {money(total)}</p>
            </div>
          </div>
          {puede('pedidos.crear') && <Boton variant="primary" size="lg" iconoDer="chevron" onClick={() => setConfirmando(true)}>Confirmar pedido</Boton>}
        </div>
      )}

      {confirmando && (
        <NuevoPedido elegirCliente={!dataset.misPedidos && puede('pedidos.gestionar')}
          inicial={[...Object.entries(carrito).filter(([, n]) => n > 0).map(([productoId, cantidad]) => ({ productoId, cantidad })),
            ...promos.filter((x) => enPromo[x.id] > 0).map((x) => ({ productoId: x.productoId, cantidad: enPromo[x.id], promocionId: x.id, nombre: x.titulo, precio: x.precioConIgv }))]}
          onCerrar={(codigo) => { setConfirmando(false); if (codigo) { setRegistrado(codigo); setCarrito({}); setEnPromo({}); void cargarPromos(); void refrescarDatos(); } }} />
      )}

      {ultimo && (
        <Tarjeta className="aviso-pedido">
          <Icon name="clock" size={18} />
          <div>
            <strong>Tu último pedido</strong>
            <p>{ultimo.codigo} · {money(ultimo.total)} · entrega el {ultimo.fechaEntrega}</p>
          </div>
          <Insignia tono={ultimo.estado === 'ENTREGADO' ? 'ok' : 'warn'} punto>
            {ultimo.estado === 'ENTREGADO' ? 'Entregado' : ultimo.estado === 'EN_PRODUCCION' ? 'En producción' : ultimo.estado}
          </Insignia>
        </Tarjeta>
      )}
    </>
  );
}
