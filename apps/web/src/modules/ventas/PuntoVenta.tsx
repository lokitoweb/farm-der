import { useCallback, useEffect, useRef, useState } from 'react';
import { api, urlApi } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Esqueleto, Insignia, Segmentado } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { GaleriaProducto } from '@/modules/maestros/GaleriaProducto';
import { money } from '@/core/format';
import { alTeclear, RecetaPos, type PacientePos, type Prep } from './RecetaPos';
import { edad } from '@/modules/atencion/comun';
import { imprimirTicket, NOMBRE_TIPO, type DatosComprobante } from './Ticket';

interface Prod { id: string; codigo: string; sku: string | null; nombre: string; marca: string; laboratorio: string; tipo: string; afectacionIgv: string; requiereReceta: boolean; precio: number; stock: number; imagenUrl: string | null; categoria: string | null }
interface Linea { clave: string; productoId?: string; preparacionId?: string; nombre: string; detalle: string; precio: number; precioEditable: boolean; cantidad: number; max: number; descuento: number; afectacion: string; recetaId?: string | null; pacienteId?: string | null; medicoId?: string | null; requiereReceta?: boolean; imagenUrl?: string | null }
interface CotLinea { productoId: string | null; productoCodigo: string | null; formulaId: string | null; descripcion: string; cantidad: number; precio: number; descuento: number }
interface Cot { id: string; codigo: string; estado: string; clienteTipoDoc: string; clienteDoc: string; cliente: string; lineas: CotLinea[] }
interface Pago { medio: string; monto: string; referencia: string }
interface Turno { id: string; codigo: string; montoInicial: number; ventas: number; esperado: Record<string, number> }
type Comp = 'BOLETA' | 'FACTURA' | 'NOTA_PEDIDO' | 'CORTESIA';

const MEDIOS = [{ id: 'EFECTIVO', txt: 'Efectivo', ref: false }, { id: 'YAPE', txt: 'Yape', ref: true }, { id: 'PLIN', txt: 'Plin', ref: true },
  { id: 'TARJETA', txt: 'Tarjeta', ref: true }, { id: 'TRANSFERENCIA', txt: 'Transferencia', ref: true }];
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Punto de venta (RF-23): productos en lista (nombre, código o lector de barras) y la receta del paciente en la misma
 * pantalla; venta mixta, pago mixto y comprobante. El paciente y el cliente del comprobante son personas distintas:
 * pasar los datos de uno al otro es un botón. Atajos: F4 buscar · F2 cobrar.
 */
export function PuntoVenta() {
  const { puede, agencia } = useApp();
  const [turno, setTurno] = useState<Turno | null | undefined>(undefined);
  const [inicial, setInicial] = useState('0');
  const [q, setQ] = useState('');
  const [vista, setVista] = useState<'productos' | 'receta'>('productos');
  // Lista o cuadros con imagen: preferencia de cada computadora.
  const [forma, setForma] = useState<'lista' | 'cuadros'>(() => { try { return localStorage.getItem('dermofarm.pos.forma') === 'cuadros' ? 'cuadros' : 'lista'; } catch { return 'lista'; } });
  const cambiarForma = (f: 'lista' | 'cuadros') => { setForma(f); try { localStorage.setItem('dermofarm.pos.forma', f); } catch { /* sin almacenamiento */ } };
  const [fotosDe, setFotosDe] = useState<Prod | null>(null);
  const [qPac, setQPac] = useState('');
  const [paciente, setPaciente] = useState<PacientePos | null>(null);
  const [prods, setProds] = useState<Prod[]>([]);
  const [preps, setPreps] = useState<Prep[]>([]);
  const [lineas, setLineas] = useState<Linea[]>([]);
  const [comp, setComp] = useState<Comp>('BOLETA');
  const [cli, setCli] = useState({ tipoDoc: '-', numero: '', nombre: '', direccion: '' });
  const [consultando, setConsultando] = useState(false);
  const [pagos, setPagos] = useState<Pago[]>([{ medio: 'EFECTIVO', monto: '', referencia: '' }]);
  const [error, setError] = useState<string | null>(null);
  const [cobrando, setCobrando] = useState(false);
  const [cot, setCot] = useState<Cot | null>(null);
  const [hecho, setHecho] = useState<{ comprobante: DatosComprobante; vuelto: number } | null>(null);
  const buscar = useRef<HTMLInputElement>(null);

  const cargarTurno = () => api<Turno | null>('/caja/turno').then(setTurno).catch(() => setTurno(null));
  useEffect(() => { void cargarTurno(); }, []);
  useEffect(() => {
    const t = setTimeout(() => { api<Prod[]>(`/pos/catalogo?q=${encodeURIComponent(q.trim())}`).then(setProds).catch((e: Error) => setError(e.message)); }, 200);
    return () => clearTimeout(t);
  }, [q]);
  const cargarPreps = () => api<Prep[]>('/pos/preparaciones').then((l) => { setPreps(l); return l; }).catch(() => [] as Prep[]);
  useEffect(() => { void cargarPreps(); }, []);

  // RF-27: /ventas/pos?cotizacion=<id> carga la cotización en el carrito sin reingresar datos.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('cotizacion');
    if (!id) return;
    void (async () => {
      try {
        const c = await api<Cot>(`/cotizaciones/${id}`);
        if (!['EMITIDA', 'ENVIADA', 'ACEPTADA'].includes(c.estado)) { setError(`La cotización ${c.codigo} está ${c.estado.toLowerCase()}: no se puede vender.`); return; }
        const nuevas: Linea[] = [];
        for (const l of c.lineas.filter((x) => x.productoId && x.productoCodigo)) {
          const p = (await api<Prod[]>(`/pos/catalogo?q=${encodeURIComponent(l.productoCodigo!)}`)).find((x) => x.id === l.productoId);
          if (!p || p.stock <= 0) { setError(`${l.descripcion}: sin stock vigente en tu agencia.`); continue; }
          nuevas.push({ clave: p.id, productoId: p.id, nombre: p.nombre, detalle: [p.marca, p.laboratorio].filter(Boolean).join(' · '), precio: p.precio, precioEditable: false,
            cantidad: Math.min(l.cantidad, p.stock), max: p.stock, descuento: l.descuento, afectacion: p.afectacionIgv, requiereReceta: p.requiereReceta, imagenUrl: p.imagenUrl });
        }
        setLineas(nuevas);
        setCli({ tipoDoc: c.clienteTipoDoc, numero: c.clienteDoc, nombre: c.cliente, direccion: '' });
        setComp(c.clienteTipoDoc === 'RUC' ? 'FACTURA' : 'BOLETA');
        setCot(c);
        if (c.lineas.some((x) => x.formulaId)) setVista('receta');
      } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo cargar la cotización.'); }
    })();
  }, []);

  // Atajos de teclado del mostrador.
  const cobrarRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (document.querySelector('.dialogo')) return; // con una ventana abierta, F4 es su calendario y no se cobra por detrás
      if (e.key === 'F4') { e.preventDefault(); buscar.current?.focus(); }
      if (e.key === 'F2') { e.preventDefault(); cobrarRef.current(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const agregar = useCallback((p: Prod) => {
    setError(null);
    if (p.stock <= 0) { setError(`${p.nombre} no tiene stock vigente en ${agencia?.nombre ?? 'tu agencia'}.`); return; }
    setLineas((l) => {
      const ya = l.find((x) => x.productoId === p.id);
      if (ya) return l.map((x) => (x === ya ? { ...x, cantidad: Math.min(x.max, x.cantidad + 1) } : x));
      return [...l, { clave: p.id, productoId: p.id, nombre: p.nombre, detalle: [p.marca, p.laboratorio].filter(Boolean).join(' · '), precio: p.precio, precioEditable: false,
        cantidad: 1, max: p.stock, descuento: 0, afectacion: p.afectacionIgv, requiereReceta: p.requiereReceta, imagenUrl: p.imagenUrl }];
    });
  }, [agencia]);
  const agregarPrep = (p: Prep) => {
    setError(null);
    if (lineas.some((x) => x.preparacionId === p.id)) return;
    if (lineas.some((x) => x.pacienteId && p.pacienteId && x.pacienteId !== p.pacienteId)) { setError('Esa receta es de otro paciente: véndela en otra venta.'); return; }
    // Si viene de una cotización con esa fórmula, se respeta el precio cotizado (precio libre o descuento sobre el de lista).
    const cotizada = cot?.lineas.find((x) => x.formulaId === p.formulaId);
    const lista = p.precioSugerido ? Number(p.precioSugerido) : 0;
    const neto = cotizada ? r2(cotizada.precio - cotizada.descuento / cotizada.cantidad) : null;
    setLineas((l) => [...l, { clave: p.id, preparacionId: p.id, nombre: p.formula, detalle: `${p.codigo} · ${p.paciente ?? ''} · ${p.receta ?? ''}`, precio: lista || (neto ?? (p.precioOrden ? Number(p.precioOrden) : 0)),
      precioEditable: !p.precioSugerido, cantidad: 1, max: 1, descuento: lista && neto !== null ? Math.max(0, r2(lista - neto)) : 0, afectacion: p.afectacionIgv, recetaId: p.recetaId, pacienteId: p.pacienteId, medicoId: p.medicoId }]);
  };
  // Lector de código de barras: escribe el código y Enter.
  const alEnter = () => {
    const t = q.trim().toLowerCase();
    const exacto = prods.find((p) => (p.sku ?? '').toLowerCase() === t || p.codigo.toLowerCase() === t);
    if (exacto) { agregar(exacto); setQ(''); } else if (prods.length === 1) { agregar(prods[0]); setQ(''); }
  };

  const total = r2(lineas.reduce((s, l) => s + l.precio * l.cantidad - l.descuento, 0));
  const igv = r2(lineas.filter((l) => l.afectacion === '10').reduce((s, l) => { const b = l.precio * l.cantidad - l.descuento; return s + b - b / 1.18; }, 0));
  const cortesia = comp === 'CORTESIA';
  const pagado = r2(pagos.reduce((s, p) => s + (Number(p.monto) || 0), 0));
  const vuelto = r2(pagado - total);
  const receta = lineas.find((l) => l.recetaId)?.recetaId ?? null;
  const pacienteId = lineas.find((l) => l.pacienteId)?.pacienteId ?? null;
  const medicoId = lineas.find((l) => l.medicoId)?.medicoId ?? null;
  const faltaReceta = lineas.some((l) => l.requiereReceta) && !receta;
  const listo = Boolean(turno) && lineas.length > 0 && !faltaReceta && (cortesia || pagado >= total - 0.001) && lineas.every((l) => !l.precioEditable || l.precio > 0 || cortesia)
    && (comp !== 'FACTURA' || (cli.tipoDoc === 'RUC' && cli.numero.length === 11 && cli.nombre && cli.direccion));

  const [encontrado, setEncontrado] = useState('');
  const consultar = async (tipo = cli.tipoDoc, numero = cli.numero) => {
    if (tipo !== 'DNI' && tipo !== 'RUC') return;
    setConsultando(true); setError(null); setEncontrado('');
    try {
      const d = await api<{ nombre: string; direccion: string; estado: string; condicion: string; simulado?: boolean }>(`/consultas/${tipo.toLowerCase()}/${numero}`);
      setCli((c) => (c.numero === numero ? { ...c, nombre: d.nombre, direccion: d.direccion || c.direccion } : c));
      setEncontrado(`${tipo}${numero}`);
      if (tipo === 'RUC' && d.estado && (d.estado !== 'ACTIVO' || (d.condicion && d.condicion !== 'HABIDO'))) setError(`RUC ${d.estado} / ${d.condicion}: no se podrá facturar.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Sin datos: escríbelos a mano.'); }
    finally { setConsultando(false); }
  };
  // Búsqueda automática: apenas el número está completo (DNI 8 dígitos, RUC 11) se consulta solo, una vez por número.
  const consultado = useRef('');
  useEffect(() => {
    const completo = (cli.tipoDoc === 'DNI' && /^\d{8}$/.test(cli.numero)) || (cli.tipoDoc === 'RUC' && /^\d{11}$/.test(cli.numero));
    const clave = `${cli.tipoDoc}${cli.numero}`;
    if (!completo || !puede('consultas.documento') || consultado.current === clave) return;
    consultado.current = clave;
    void consultar(cli.tipoDoc, cli.numero);
  }, [cli.tipoDoc, cli.numero]);

  const cobrar = async () => {
    if (!listo || cobrando) return;
    setCobrando(true); setError(null);
    try {
      const r = await api<{ id: string; comprobanteId: string; vuelto: number; estadoSunat: string; mensajeSunat: string }>('/pos/ventas', {
        method: 'POST', conIdempotencia: true, body: {
          comprobante: comp, cliente: cli, pacienteId, medicoId, recetaId: receta, cotizacionId: cot?.id ?? null,
          lineas: lineas.map((l) => ({ ...(l.productoId && !l.preparacionId ? { productoId: l.productoId } : { preparacionId: l.preparacionId }), cantidad: l.cantidad, descuento: l.descuento,
            ...(l.precioEditable ? { precio: l.precio } : {}) })),
          pagos: cortesia ? [] : pagos.filter((p) => Number(p.monto) > 0).map((p) => ({ medio: p.medio, monto: Number(p.monto), referencia: p.referencia })),
        },
      });
      const c = await api<DatosComprobante>(`/facturacion/comprobantes/${r.comprobanteId}`);
      setHecho({ comprobante: c, vuelto: r.vuelto });
      if (cot) { setCot(null); window.history.replaceState(null, '', window.location.pathname); }
      setLineas([]); setPagos([{ medio: 'EFECTIVO', monto: '', referencia: '' }]); setCli({ tipoDoc: '-', numero: '', nombre: '', direccion: '' }); setComp('BOLETA'); setPaciente(null); setVista('productos');
      void cargarTurno(); void cargarPreps();
      api<Prod[]>(`/pos/catalogo?q=${encodeURIComponent(q.trim())}`).then(setProds).catch(() => {});
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo registrar la venta.'); }
    finally { setCobrando(false); }
  };
  cobrarRef.current = () => void cobrar();

  // Comprobante a nombre del paciente (o de quien trae al menor): se copian sus datos, no se mezclan las fichas.
  const usarDatos = (d: { doc: string; nombre: string }) => {
    const tipo = /^\d{8}$/.test(d.doc) ? 'DNI' : 'CE';
    consultado.current = `${tipo}${d.doc}`;
    setComp((c) => (c === 'FACTURA' ? 'BOLETA' : c));
    setCli({ tipoDoc: tipo, numero: d.doc, nombre: d.nombre.trim(), direccion: '' });
  };
  const menor = (edad(paciente?.fechaNac) ?? 99) < 18;

  if (turno === undefined) return (
    <div className="pos" aria-busy="true" aria-label="Cargando">
      <div className="pos__cuadros">{Array.from({ length: 10 }, (_, i) => <Esqueleto key={i} variante="bloque" />)}</div>
      <Esqueleto variante="bloque" />
    </div>);
  if (!turno) {
    return (
      <div className="pos-sin-turno">
        <span className="pos-sin-turno__icono"><Icon name="wallet" size={30} /></span>
        <h2>Abre tu turno de caja</h2>
        <p>Cada venta queda en tu turno de {agencia?.nombre}. Indica el sencillo con el que empiezas.</p>
        <div className="acciones-fila" style={{ justifyContent: 'center' }}>
          <input className="field__input" style={{ width: 140, textAlign: 'right' }} type="number" min="0" step="0.1" value={inicial} onChange={(e) => setInicial(e.target.value)} aria-label="Monto inicial" />
          <Boton variant="primary" icono="check" disabled={!puede('caja.turno')} onClick={() => void api('/caja/turno/abrir', { method: 'POST', body: { montoInicial: Number(inicial) || 0 } }).then(cargarTurno).catch((e: Error) => setError(e.message))}>Abrir turno</Boton>
        </div>
        {error && <p className="form__error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="pos">
      <section className="pos__catalogo">
        <div className="pos__barra">
          <div className="pos__buscar">
            <Icon name="search" size={18} />
            {vista === 'productos'
              ? <input key="prod" ref={buscar} autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); alEnter(); }
                  if (e.key === 'ArrowDown') { e.preventDefault(); document.querySelector<HTMLElement>('.pos__lista tbody tr, .pos__cuadros button')?.focus(); }
                }} placeholder="Nombre, marca, código o escanea el código de barras (F4)" aria-label="Buscar producto" />
              : <input key="pac" ref={buscar} autoFocus value={qPac} disabled={paciente !== null} onChange={(e) => setQPac(e.target.value)} onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                  if (e.key === 'ArrowDown') { e.preventDefault(); document.querySelector<HTMLElement>('.rx tbody tr')?.focus(); }
                }} placeholder={paciente ? `${paciente.apellidos} ${paciente.nombres}` : 'DNI o nombre del paciente, o de quien lo trae (F4)'} aria-label="Buscar paciente" />}
          </div>
          {vista === 'productos' && <Segmentado valor={forma} onChange={cambiarForma} opciones={[{ id: 'lista', etiqueta: 'Lista' }, { id: 'cuadros', etiqueta: 'Cuadros' }]} />}
          <Segmentado valor={vista} onChange={setVista} opciones={[{ id: 'productos', etiqueta: 'Productos' }, { id: 'receta', etiqueta: `Receta${preps.length ? ` (${preps.length})` : ''}` }]} />
        </div>
        {vista === 'productos' && forma === 'cuadros' ? (
          <>
            <div className="pos__cuadros">
              {prods.map((p) => (
                <div key={p.id} className="pos-cuadro__caja">
                <button type="button" className={`pos-cuadro ${p.stock <= 0 ? 'is-agotado' : ''}`} onClick={() => agregar(p)}>
                  <span className="pos-cuadro__img">{p.imagenUrl ? <img src={urlApi(p.imagenUrl)} alt="" loading="lazy" /> : <Icon name={p.tipo === 'ELABORADO' ? 'flask' : 'capsule'} size={34} />}
                    {p.requiereReceta && <span className="pos-fila__rx" title="Requiere receta">Rx</span>}</span>
                  <b title={p.nombre}>{p.nombre}</b>
                  <span className="pos-cuadro__pie"><small>{p.stock > 0 ? `Stock ${p.stock}` : <span className="t-neg">Agotado</span>}</small><strong>{money(p.precio)}</strong></span>
                </button>
                {puede('maestros.editar') && <button type="button" className="pos-cuadro__foto" title="Subir o cambiar la foto" aria-label={`Foto de ${p.nombre}`} onClick={() => setFotosDe(p)}><Icon name="camera" size={15} /></button>}
                </div>))}
            </div>
            {fotosDe && <GaleriaProducto producto={fotosDe} edita onCerrar={() => { setFotosDe(null); api<Prod[]>(`/pos/catalogo?q=${encodeURIComponent(q.trim())}`).then(setProds).catch(() => {}); }} />}
            {prods.length === 0 && <p className="rx__vacio">Sin productos para esa búsqueda.</p>}
            {prods.length >= 200 && <p className="pos__tope">Se muestran los primeros 200: escribe para encontrar los demás.</p>}
          </>
        ) : vista === 'productos' ? (
          <div className="table-wrap pos__lista"><table className="table">
            <thead><tr><th>Producto</th><th>Marca</th><th className="t-right">Stock</th><th className="t-right">Precio</th></tr></thead>
            <tbody>
              {prods.map((p) => (
                <tr key={p.id} className={`is-clickable ${p.stock <= 0 ? 'is-agotado' : ''}`} tabIndex={0} onClick={() => agregar(p)} onKeyDown={alTeclear(() => agregar(p))}>
                  <td><span className="pos-fila"><span className="pos-fila__img">{p.imagenUrl ? <img src={urlApi(p.imagenUrl)} alt="" loading="lazy" /> : <Icon name={p.tipo === 'ELABORADO' ? 'flask' : 'capsule'} size={16} />}</span>
                    <span><b>{p.nombre}</b> {p.requiereReceta && <span className="pos-fila__rx" title="Requiere receta">Rx</span>}<small>{p.codigo}</small></span></span></td>
                  <td>{p.marca || <span className="t-muted">—</span>}</td>
                  <td className="t-right t-nowrap">{p.stock > 0 ? p.stock : <span className="t-neg">Agotado</span>}</td>
                  <td className="t-right t-nowrap"><b>{money(p.precio)}</b></td>
                </tr>
              ))}
              {prods.length === 0 && <tr><td colSpan={4} className="t-muted">Sin productos para esa búsqueda.</td></tr>}
            </tbody>
          </table>
          {prods.length >= 200 && <p className="pos__tope">Se muestran los primeros 200: escribe para encontrar los demás.</p>}</div>
        ) : (
          <RecetaPos q={qPac} setQ={setQPac} paciente={paciente} setPaciente={setPaciente} preps={preps} enCarrito={lineas.flatMap((l) => (l.preparacionId ? [l.preparacionId] : []))}
            agregar={agregarPrep} recargar={cargarPreps} />
        )}
        {/* En una sola columna la venta queda debajo de la lista: este botón la tiene siempre a mano. */}
        {lineas.length > 0 && <button type="button" className="pos__ver" onClick={() => document.querySelector('.pos__carrito')?.scrollIntoView({ behavior: 'smooth' })}>
          <span>Ver venta · {lineas.length} {lineas.length === 1 ? 'ítem' : 'ítems'}</span><b>{money(cortesia ? 0 : total)}</b><Icon name="down" size={16} /></button>}
      </section>

      <aside className="pos__carrito">
        <div className="pos__turno"><Icon name="clock" size={14} /> {turno.codigo} · {turno.ventas} venta(s) · {agencia?.nombre}</div>
        {cot && <div className="aviso aviso--info"><span className="aviso__icono">i</span><div><p>Cotización <b>{cot.codigo}</b>{cot.lineas.some((x) => x.formulaId) ? ': agrega sus recetas desde la pestaña «Receta» (se aplica el precio cotizado).' : '.'}</p></div>
          <button type="button" className="pos-linea__quitar" aria-label="Quitar cotización" onClick={() => { setCot(null); window.history.replaceState(null, '', window.location.pathname); }}><Icon name="close" size={14} /></button></div>}
        <div className="pos__lineas">
          {lineas.length === 0 ? <p className="pos__vacio"><Icon name="tag" size={22} /> Agrega productos o una receta</p> : lineas.map((l) => (
            <div key={l.clave} className="pos-linea">
              <div className="pos-linea__txt"><b>{l.nombre}</b><small>{l.detalle}</small>{l.requiereReceta && !receta && <small className="t-neg">Requiere receta</small>}</div>
              <div className="pos-linea__cant">
                {!l.preparacionId && <><button type="button" aria-label="Menos" onClick={() => setLineas((x) => x.map((y) => (y === l ? { ...y, cantidad: Math.max(1, y.cantidad - 1) } : y)))}>−</button>
                  <span>{l.cantidad}</span>
                  <button type="button" aria-label="Más" onClick={() => setLineas((x) => x.map((y) => (y === l ? { ...y, cantidad: Math.min(y.max, y.cantidad + 1) } : y)))}>+</button></>}
              </div>
              <div className="pos-linea__precio">
                {l.precioEditable ? <input className="field__input" type="number" min="0" step="0.1" value={l.precio || ''} placeholder="Precio" onChange={(e) => setLineas((x) => x.map((y) => (y === l ? { ...y, precio: Number(e.target.value) } : y)))} aria-label="Precio" />
                  : <b>{money(l.precio * l.cantidad - l.descuento)}</b>}
                <input className="pos-linea__desc" type="number" min="0" step="0.1" value={l.descuento || ''} placeholder="Desc." title="Descuento en S/"
                  onChange={(e) => setLineas((x) => x.map((y) => (y === l ? { ...y, descuento: Number(e.target.value) || 0 } : y)))} aria-label="Descuento" />
              </div>
              <button type="button" className="pos-linea__quitar" aria-label="Quitar" onClick={() => setLineas((x) => x.filter((y) => y !== l))}><Icon name="close" size={14} /></button>
            </div>
          ))}
        </div>

        <div className="pos__comprobante">
          <div className="segmentado segmentado--sm pos__tipos" role="group" aria-label="Comprobante">
            {(['BOLETA', 'FACTURA', 'NOTA_PEDIDO', ...(puede('pos.cortesia') ? ['CORTESIA'] : [])] as Comp[]).map((t) => (
              <button key={t} type="button" className={comp === t ? 'is-activo' : ''} aria-pressed={comp === t} title={t === 'NOTA_PEDIDO' ? 'Nota de pedido' : undefined}
                onClick={() => { setComp(t); if (t === 'FACTURA') setCli((c) => ({ ...c, tipoDoc: 'RUC' })); }}>
                {t === 'NOTA_PEDIDO' ? 'Nota de pedido' : t === 'CORTESIA' ? 'Cortesía' : t === 'BOLETA' ? 'Boleta' : 'Factura'}</button>))}
          </div>
          <span className="pos__rotulo">Cliente{cli.tipoDoc === '-' ? ' · clientes varios' : ''}</span>
          {paciente && (paciente.nroDoc || paciente.apoderadoDoc) && (
            <div className="pos__copiar">
              {menor && paciente.apoderadoDoc && paciente.apoderadoNombre && <button type="button" className="chipfilter" onClick={() => usarDatos({ doc: paciente.apoderadoDoc, nombre: paciente.apoderadoNombre })}>Usar datos del apoderado</button>}
              {paciente.tipoDoc !== 'SIN_DOC' && <button type="button" className="chipfilter" onClick={() => usarDatos({ doc: paciente.nroDoc, nombre: `${paciente.nombres} ${paciente.apellidos}` })}>Usar datos del paciente</button>}
            </div>)}
          <div className="pos__cliente">
            <select className="field__input" value={cli.tipoDoc} onChange={(e) => setCli({ ...cli, tipoDoc: e.target.value })} aria-label="Tipo de documento" disabled={comp === 'FACTURA'}>
              <option value="-">Sin documento</option><option value="DNI">DNI</option><option value="CE">CE</option><option value="RUC">RUC</option></select>
            {cli.tipoDoc !== '-' && <>
              <input className="field__input" inputMode="numeric" maxLength={cli.tipoDoc === 'RUC' ? 11 : cli.tipoDoc === 'DNI' ? 8 : 12} value={cli.numero}
                onChange={(e) => setCli({ ...cli, numero: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '') })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void consultar(); } }} placeholder="Número" aria-label="Número de documento" />
              {puede('consultas.documento') && (cli.tipoDoc === 'DNI' || cli.tipoDoc === 'RUC') && (
                <span className={`pos__doc-estado ${consultando ? 'is-buscando' : encontrado === cli.tipoDoc + cli.numero ? 'is-ok' : ''}`}
                  title={consultando ? 'Buscando…' : encontrado === cli.tipoDoc + cli.numero ? 'Datos encontrados' : 'Se busca solo al completar el número (Enter para reintentar)'}>
                  <Icon name={encontrado === cli.tipoDoc + cli.numero && !consultando ? 'check' : 'search'} size={16} /></span>)}
            </>}
          </div>
          {cli.tipoDoc !== '-' && <input className="field__input" value={cli.nombre} onChange={(e) => setCli({ ...cli, nombre: e.target.value })} placeholder={cli.tipoDoc === 'RUC' ? 'Razón social' : 'Nombre'} aria-label="Nombre o razón social" />}
          {(comp === 'FACTURA' || cli.tipoDoc === 'RUC') && <input className="field__input" value={cli.direccion} onChange={(e) => setCli({ ...cli, direccion: e.target.value })} placeholder="Dirección fiscal" aria-label="Dirección" />}
        </div>

        <div className="pos__totales">
          {igv > 0 && <div><span>IGV incluido</span><span>{money(igv)}</span></div>}
          <div className="pos__total"><span>Total</span><b>{money(cortesia ? 0 : total)}</b></div>
          {cortesia && <small className="t-muted">Cortesía: valor {money(total)} sin cobro</small>}
        </div>

        {!cortesia && (
          <div className="pos__pagos">
            <span className="pos__rotulo">Pago</span>
            {pagos.map((p, i) => {
              const m = MEDIOS.find((x) => x.id === p.medio);
              return (
                <div key={i} className="pos-pago">
                  <select className="field__input" value={p.medio} onChange={(e) => setPagos((l) => l.map((x, k) => (k === i ? { ...x, medio: e.target.value } : x)))} aria-label="Medio de pago">
                    {MEDIOS.map((x) => <option key={x.id} value={x.id}>{x.txt}</option>)}</select>
                  <input className="field__input" type="number" min="0" step="0.1" value={p.monto} placeholder={money(Math.max(0, total - pagado + (Number(p.monto) || 0)))}
                    onChange={(e) => setPagos((l) => l.map((x, k) => (k === i ? { ...x, monto: e.target.value } : x)))} aria-label="Monto" />
                  {m?.ref && <input className="field__input" value={p.referencia} placeholder="N.° operación" onChange={(e) => setPagos((l) => l.map((x, k) => (k === i ? { ...x, referencia: e.target.value } : x)))} aria-label="Número de operación" />}
                  {pagos.length > 1 && <button type="button" className="pos-linea__quitar" aria-label="Quitar pago" onClick={() => setPagos((l) => l.filter((_, k) => k !== i))}><Icon name="close" size={14} /></button>}
                </div>
              );
            })}
            <div className="pos__pago-acciones">
              <Boton size="sm" onClick={() => setPagos((l) => [...l, { medio: 'YAPE', monto: '', referencia: '' }])}>+ Otro medio</Boton>
              <Boton size="sm" onClick={() => setPagos([{ medio: 'EFECTIVO', monto: String(total), referencia: '' }])}>Efectivo exacto</Boton>
            </div>
            {pagado > 0 && <div className={`pos__vuelto ${vuelto < -0.001 ? 'is-falta' : ''}`}>{vuelto < -0.001 ? `Falta ${money(-vuelto)}` : `Vuelto ${money(vuelto)}`}</div>}
          </div>
        )}
        {faltaReceta && <p className="form__error"><Icon name="alert" size={14} /> Un producto requiere receta: regístrala en Recetas médicas para poder venderlo.</p>}
        {error && <p className="form__error" role="alert"><Icon name="alert" size={14} /> {error}</p>}
        <button type="button" className="pos__cobrar" disabled={!listo || cobrando} onClick={() => void cobrar()}>
          {cobrando ? 'Registrando…' : <>Cobrar {money(cortesia ? 0 : total)} <small>F2</small></>}
        </button>
      </aside>

      {hecho && (
        <Dialogo abierto titulo={`${NOMBRE_TIPO[hecho.comprobante.tipo] ?? hecho.comprobante.tipo} ${hecho.comprobante.serie}-${hecho.comprobante.numero}`}
          descripcion={hecho.comprobante.codigoSunat ? `SUNAT: ${hecho.comprobante.estadoSunat === 'ACEPTADO' ? 'aceptado' : hecho.comprobante.estadoSunat.toLowerCase()} · ${hecho.comprobante.sunatMensaje}` : 'Documento interno'}
          onCerrar={() => { setHecho(null); buscar.current?.focus(); }}
          acciones={<><Boton icono="download" onClick={() => { try { imprimirTicket(hecho.comprobante); } catch (e) { setError((e as Error).message); } }}>Imprimir ticket</Boton>
            <Boton variant="primary" icono="plus" onClick={() => { setHecho(null); buscar.current?.focus(); }}>Nueva venta</Boton></>}>
          <div className="pos-ok">
            <span className="pos-ok__icono"><Icon name="check" size={26} /></span>
            <b>{money(hecho.comprobante.totales.total)}</b>
            {hecho.vuelto > 0 && <p className="pos-ok__vuelto">Vuelto: {money(hecho.vuelto)}</p>}
            {hecho.comprobante.estadoSunat === 'PENDIENTE' && <Insignia tono="warn">Se reenviará a SUNAT automáticamente</Insignia>}
            {hecho.comprobante.estadoSunat === 'RECHAZADO' && <Insignia tono="danger">Rechazado: revísalo en Comprobantes</Insignia>}
          </div>
        </Dialogo>
      )}
    </div>
  );
}
