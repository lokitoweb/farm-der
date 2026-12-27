import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '@/core/api';
import { usePreciosCliente } from './preciosCliente';
import { useApp } from '@/core/app-state';
import { Boton, Buscador, Encabezado, Insignia, Segmentado, Tarjeta, TablaEsqueleto, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { money } from '@/core/format';
import { enviarWhatsapp } from '@/modules/atencion/comun';

interface Fila { id: string; codigo: string; creadoEn: string; venceEn: string; estado: string; total: string; cliente: string; clienteDoc: string; paciente: string; vendedor: string; venta: string | null }
interface Linea { productoId: string | null; formulaId: string | null; descripcion: string; cantidad: number; precio: number; descuento: number; precioActual: number | null }
interface Detalle { id: string; codigo: string; creadoEn: string; venceEn: string; estado: string; total: number; observacion: string; clienteTipoDoc: string; clienteDoc: string; cliente: string;
  whatsapp: string; correo: string; paciente: string; medico: string; vendedor: string; agencia: string; agenciaDireccion: string; agenciaTelefono: string; agenciaWhatsapp: string; lineas: Linea[] }
interface Catalogo { productos: Array<{ id: string; codigo: string; nombre: string; marca: string; precio: number }>; formulas: Array<{ id: string; codigo: string; nombre: string; forma: string; precio: number | null }> }
interface Nueva { productoId?: string; formulaId?: string; descripcion: string; cantidad: number; precio: number; precioLibre: boolean; descuento: number }

const TONO: Record<string, 'ok' | 'warn' | 'danger' | 'neutral' | 'info'> = { EMITIDA: 'neutral', ENVIADA: 'info', ACEPTADA: 'ok', CONVERTIDA: 'ok', VENCIDA: 'warn', ANULADA: 'danger' };
const TXT: Record<string, string> = { EMITIDA: 'Emitida', ENVIADA: 'Enviada', ACEPTADA: 'Aceptada', CONVERTIDA: 'Vendida', VENCIDA: 'Vencida', ANULADA: 'Anulada' };
const fecha = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');
const esc = (s: string) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Cotizaciones (RF-27): crear, enviar por WhatsApp o impresa, seguimiento y venta en el POS sin reingresar datos. */
export function Cotizaciones() {
  const { puede } = useApp();
  const [estado, setEstado] = useState('');
  const [q, setQ] = useState('');
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [det, setDet] = useState<Detalle | null>(null);
  const [creando, setCreando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cargar = () => api<Fila[]>(`/cotizaciones?estado=${estado}&q=${encodeURIComponent(q.trim())}`).then(setFilas).catch((e: Error) => setError(e.message));
  useEffect(() => { const t = setTimeout(() => void cargar(), 250); return () => clearTimeout(t); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [estado, q]);
  const abrir = async (id: string) => { try { setDet(await api<Detalle>(`/cotizaciones/${id}`)); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir.'); } };

  return (
    <>
      <Encabezado titulo="Cotizaciones" descripcion="Productos y preparaciones con vigencia. Envíala por WhatsApp o impresa y conviértela en venta sin volver a digitar."
        acciones={puede('cotizaciones.gestionar') && <Boton variant="primary" icono="plus" onClick={() => setCreando(true)}>Nueva cotización</Boton>} />
      {error && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}
      <Tarjeta padding="none">
        <div className="card__head card__head--padded" style={{ flexWrap: 'wrap', gap: 10 }}>
          <Segmentado valor={estado} onChange={setEstado} opciones={[{ id: '', etiqueta: 'Todas' }, { id: 'EMITIDA', etiqueta: 'Emitidas' }, { id: 'ENVIADA', etiqueta: 'Enviadas' },
            { id: 'ACEPTADA', etiqueta: 'Aceptadas' }, { id: 'VENCIDA', etiqueta: 'Vencidas' }, { id: 'CONVERTIDA', etiqueta: 'Vendidas' }]} />
          <Buscador valor={q} onChange={setQ} placeholder="Código, cliente, documento o paciente…" />
        </div>
        {filas === null ? <TablaEsqueleto columnas={6} /> : filas.length === 0 ? <Vacio titulo="Sin cotizaciones" detalle="Crea la primera con «Nueva cotización»." icono="report" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Cotización</th><th>Cliente / paciente</th><th>Vence</th><th className="t-right">Total</th><th>Estado</th><th>Vendedor</th></tr></thead>
            <tbody>{filas.map((f) => (
              <tr key={f.id} className="is-clickable" onClick={() => void abrir(f.id)}>
                <td className="mono">{f.codigo}<br /><small className="t-muted">{fecha(f.creadoEn)}</small></td>
                <td>{f.cliente || 'Sin cliente'}{f.paciente && <><br /><small className="t-muted">Paciente: {f.paciente}</small></>}</td>
                <td>{fecha(f.venceEn)}</td>
                <td className="t-right">{money(Number(f.total))}</td>
                <td><Insignia tono={TONO[f.estado]} punto>{TXT[f.estado] ?? f.estado}</Insignia>{f.venta && <><br /><small className="t-muted">{f.venta}</small></>}</td>
                <td>{f.vendedor}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Tarjeta>
      {creando && <NuevaCotizacion onCerrar={() => setCreando(false)} onCreada={async (id) => { setCreando(false); await cargar(); await abrir(id); }} />}
      {det && <DetalleCotizacion c={det} onCerrar={() => setDet(null)} onCambio={async () => { await cargar(); await abrir(det.id); }} />}
    </>
  );
}

function NuevaCotizacion({ onCerrar, onCreada }: { onCerrar: () => void; onCreada: (id: string) => Promise<void> }) {
  const [cli, setCli] = useState({ tipoDoc: '-', numero: '', nombre: '' });
  const [whatsapp, setWhatsapp] = useState('');
  const [dias, setDias] = useState('');
  const [obs, setObs] = useState('');
  const [puestas, setLineas] = useState<Nueva[]>([]);
  const { lista: listaCliente, precios: deLista } = usePreciosCliente(cli.tipoDoc, cli.numero);
  const lineas = puestas.map((l) => (l.productoId ? { ...l, precio: deLista[l.productoId] ?? l.precio } : l));
  const [busca, setBusca] = useState('');
  const [cat, setCat] = useState<Catalogo>({ productos: [], formulas: [] });
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  useEffect(() => { const t = setTimeout(() => { api<Catalogo>(`/cotizaciones/catalogo?q=${encodeURIComponent(busca.trim())}`).then(setCat).catch(() => {}); }, 200); return () => clearTimeout(t); }, [busca]);
  const total = r2(lineas.reduce((s, l) => s + l.precio * l.cantidad - l.descuento, 0));
  const cambiar = (i: number, x: Partial<Nueva>) => setLineas((ls) => ls.map((l, j) => (j === i ? { ...l, ...x } : l)));
  const guardar = async () => {
    setGuardando(true); setError(null);
    try {
      const r = await api<{ id: string }>('/cotizaciones', { method: 'POST', body: {
        cliente: cli, whatsapp: whatsapp.replace(/\D/g, ''), observacion: obs, ...(Number(dias) > 0 ? { diasVigencia: Number(dias) } : {}),
        lineas: lineas.map((l) => (l.productoId ? { productoId: l.productoId, cantidad: l.cantidad, descuento: l.descuento }
          : { formulaId: l.formulaId, descripcion: l.descripcion, cantidad: l.cantidad, precio: l.precio, descuento: l.descuento })) } });
      await onCreada(r.id);
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); } finally { setGuardando(false); }
  };
  return (
    <Dialogo abierto titulo="Nueva cotización" descripcion={`Los productos van ${listaCliente ? `con los precios de ${listaCliente}` : 'a precio de catálogo'}; las preparaciones, al precio que indiques.`} onCerrar={onCerrar}
      acciones={<><Boton onClick={onCerrar}>Cancelar</Boton><Boton variant="primary" disabled={guardando || !lineas.length || lineas.some((l) => !(l.cantidad > 0) || (l.precioLibre && !(l.precio > 0)))}
        onClick={() => void guardar()}>Guardar · {money(total)}</Boton></>}>
      <div className="form form--compacto">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        <div className="form__fila">
          <label className="field field--corto"><span className="field__label">Documento</span>
            <select className="field__input" value={cli.tipoDoc} onChange={(e) => setCli({ ...cli, tipoDoc: e.target.value })}><option value="-">Sin documento</option><option>DNI</option><option>CE</option><option>RUC</option></select></label>
          <label className="field field--corto"><span className="field__label">Número</span>
            <input className="field__input" value={cli.numero} disabled={cli.tipoDoc === '-'} onChange={(e) => setCli({ ...cli, numero: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '') })} placeholder={cli.tipoDoc === 'RUC' ? '11 dígitos' : cli.tipoDoc === '-' ? '—' : '8 dígitos'} /></label>
          <label className="field field--ancho"><span className="field__label">Cliente</span>
            <input className="field__input" value={cli.nombre} onChange={(e) => setCli({ ...cli, nombre: e.target.value })} placeholder="Nombre o razón social" /></label>
        </div>
        <div className="form__fila">
          <label className="field"><span className="field__label">WhatsApp</span>
            <input className="field__input" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="51 987 654 321" inputMode="tel" /></label>
          <label className="field field--corto"><span className="field__label">Vigencia (días)</span>
            <input className="field__input" type="number" min={1} max={90} value={dias} onChange={(e) => setDias(e.target.value)} placeholder="Según Parámetros" /></label>
        </div>
        <label className="field"><span className="field__label">Agregar producto o fórmula</span>
          <div className="field__grupo field__grupo--icono"><Icon name="search" size={16} />
            <input className="field__input" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Escribe el nombre o el código…" /></div></label>
        {busca.trim() && (
          <ul className="receta-items">
            {cat.productos.slice(0, 6).map((p) => <li key={p.id} className="is-clickable" onClick={() => { setLineas((l) => [...l, { productoId: p.id, descripcion: p.nombre, cantidad: 1, precio: p.precio, precioLibre: false, descuento: 0 }]); setBusca(''); }}>
              <div><b>{p.nombre}</b><small>{p.marca || p.codigo}</small></div><b>{money(deLista[p.id] ?? p.precio)}</b></li>)}
            {cat.formulas.slice(0, 6).map((f) => <li key={f.id} className="is-clickable" onClick={() => { setLineas((l) => [...l, { formulaId: f.id, descripcion: f.nombre, cantidad: 1, precio: f.precio ?? 0, precioLibre: true, descuento: 0 }]); setBusca(''); }}>
              <div><b>{f.nombre}</b><small>Preparación magistral · {f.forma}</small></div>{f.precio !== null ? <b>{money(f.precio)}</b> : <small className="t-muted">precio libre</small>}</li>)}
          </ul>
        )}
        {lineas.length > 0 && (
          <div className="table-wrap table-wrap--densa"><table className="table">
            <thead><tr><th>Ítem</th><th className="t-right">Cant.</th><th className="t-right">Precio</th><th className="t-right">Desc. S/</th><th className="t-right">Importe</th><th /></tr></thead>
            <tbody>{lineas.map((l, i) => (
              <tr key={i}>
                <td>{l.formulaId ? <input className="field__input" value={l.descripcion} maxLength={200} onChange={(e) => cambiar(i, { descripcion: e.target.value })} aria-label="Descripción" /> : l.descripcion}</td>
                <td className="t-right"><input className="field__input" style={{ width: 70, textAlign: 'right' }} type="number" min={1} value={l.cantidad} onChange={(e) => cambiar(i, { cantidad: Number(e.target.value) })} aria-label="Cantidad" /></td>
                <td className="t-right">{l.precioLibre ? <input className="field__input" style={{ width: 90, textAlign: 'right' }} type="number" min={0} step="0.1" value={l.precio || ''} onChange={(e) => cambiar(i, { precio: Number(e.target.value) })} aria-label="Precio" /> : money(l.precio)}</td>
                <td className="t-right"><input className="field__input" style={{ width: 80, textAlign: 'right' }} type="number" min={0} step="0.1" value={l.descuento || ''} onChange={(e) => cambiar(i, { descuento: Number(e.target.value) || 0 })} aria-label="Descuento" /></td>
                <td className="t-right">{money(l.precio * l.cantidad - l.descuento)}</td>
                <td><button type="button" className="pos-linea__quitar" aria-label="Quitar" onClick={() => setLineas((x) => x.filter((_, j) => j !== i))}><Icon name="close" size={14} /></button></td>
              </tr>))}</tbody>
          </table></div>
        )}
        <label className="field"><span className="field__label">Observación <small className="t-muted">(opcional)</small></span>
          <input className="field__input" maxLength={500} value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Aparece en la cotización impresa" /></label>
      </div>
    </Dialogo>
  );
}

function DetalleCotizacion({ c, onCerrar, onCambio }: { c: Detalle; onCerrar: () => void; onCambio: () => Promise<void> }) {
  const { puede } = useApp();
  const ir = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const viva = ['EMITIDA', 'ENVIADA', 'ACEPTADA'].includes(c.estado);
  const gestiona = puede('cotizaciones.gestionar');
  const estado = async (e: string) => { setError(null); try { await api(`/cotizaciones/${c.id}/estado`, { method: 'POST', body: { estado: e } }); await onCambio(); } catch (x) { setError(x instanceof Error ? x.message : 'No se pudo.'); } };
  const texto = [`*${c.agencia}* · Cotización ${c.codigo}`, ...c.lineas.map((l) => `• ${l.cantidad} × ${l.descripcion}: S/ ${(l.precio * l.cantidad - l.descuento).toFixed(2)}`),
    `*Total: S/ ${c.total.toFixed(2)}*`, `Válida hasta el ${fecha(c.venceEn)}.`].join('\n');
  const whatsapp = () => {
    void enviarWhatsapp({ tipo: 'COTIZACION', telefono: c.whatsapp, nombre: c.cliente, referencia: c.codigo, texto })
      .then(() => { if (c.estado === 'EMITIDA' && gestiona) void estado('ENVIADA'); }).catch((e: Error) => setError(e.message));
  };
  const imprimir = () => {
    const w = window.open('', '_blank', 'width=800,height=900');
    if (!w) { setError('El navegador bloqueó la ventana: permite ventanas emergentes para este sitio.'); return; }
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(c.codigo)}</title><style>
      body{font:13px system-ui,sans-serif;color:#1d2a36;margin:24px}h1{font-size:20px;margin:0}table{width:100%;border-collapse:collapse;margin:16px 0}
      th,td{padding:6px 8px;border-bottom:1px solid #dde3ea;text-align:left}td.n,th.n{text-align:right}.tot{font-size:16px;font-weight:700;text-align:right}.mut{color:#6b7a89}</style></head><body>
      <h1>${esc(c.agencia)}</h1><p class="mut">${esc(c.agenciaDireccion)} ${c.agenciaTelefono ? '· ' + esc(c.agenciaTelefono) : ''}</p>
      <h2>Cotización ${esc(c.codigo)}</h2><p>Fecha: ${fecha(c.creadoEn)} · <b>Válida hasta: ${fecha(c.venceEn)}</b></p>
      <p>Cliente: ${esc(c.cliente || '—')} ${c.clienteDoc ? `(${esc(c.clienteTipoDoc)} ${esc(c.clienteDoc)})` : ''}${c.paciente ? `<br>Paciente: ${esc(c.paciente)}` : ''}${c.medico ? `<br>Médico: ${esc(c.medico)}` : ''}</p>
      <table><thead><tr><th>Descripción</th><th class="n">Cant.</th><th class="n">P. unit.</th><th class="n">Desc.</th><th class="n">Importe</th></tr></thead><tbody>
      ${c.lineas.map((l) => `<tr><td>${esc(l.descripcion)}</td><td class="n">${l.cantidad}</td><td class="n">${l.precio.toFixed(2)}</td><td class="n">${l.descuento ? l.descuento.toFixed(2) : ''}</td><td class="n">${(l.precio * l.cantidad - l.descuento).toFixed(2)}</td></tr>`).join('')}
      </tbody></table><p class="tot">Total S/ ${c.total.toFixed(2)} <span class="mut">(incluye IGV)</span></p>${c.observacion ? `<p>${esc(c.observacion)}</p>` : ''}
      <p class="mut">Precios sujetos a stock. Las preparaciones magistrales se elaboran con receta médica. Atendido por ${esc(c.vendedor)}.</p></body></html>`);
    w.document.close();
    setTimeout(() => { w.focus(); w.print(); }, 400);
  };
  const cambioPrecio = c.lineas.some((l) => l.precioActual !== null && Math.abs(l.precioActual - l.precio) > 0.005);
  return (
    <Dialogo abierto titulo={`Cotización ${c.codigo}`} descripcion={`${TXT[c.estado] ?? c.estado} · vence el ${fecha(c.venceEn)} · ${c.vendedor}`} onCerrar={onCerrar}
      acciones={<><Boton onClick={onCerrar}>Cerrar</Boton><Boton icono="download" onClick={imprimir}>Imprimir / PDF</Boton>
        {c.whatsapp && puede('whatsapp.enviar') && <Boton onClick={whatsapp}>WhatsApp</Boton>}
        {viva && puede('pos.vender') && <Boton variant="primary" icono="wallet" onClick={() => ir(`/ventas/pos?cotizacion=${c.id}`)}>Vender en el POS</Boton>}</>}>
      <div className="ficha">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        <p className="ficha__texto">Cliente: <b>{c.cliente || '—'}</b> {c.clienteDoc && `(${c.clienteTipoDoc} ${c.clienteDoc})`}{c.paciente && <> · Paciente: <b>{c.paciente}</b></>}</p>
        <div className="table-wrap table-wrap--densa"><table className="table">
          <thead><tr><th>Ítem</th><th className="t-right">Cant.</th><th className="t-right">Precio</th><th className="t-right">Desc.</th><th className="t-right">Importe</th></tr></thead>
          <tbody>{c.lineas.map((l, i) => (
            <tr key={i}><td>{l.descripcion}{l.formulaId && <><br /><small className="t-muted">Preparación magistral</small></>}</td><td className="t-right">{l.cantidad}</td>
              <td className="t-right">{money(l.precio)}{l.precioActual !== null && Math.abs(l.precioActual - l.precio) > 0.005 && <><br /><small className="t-neg">hoy {money(l.precioActual)}</small></>}</td>
              <td className="t-right">{l.descuento ? money(l.descuento) : '—'}</td><td className="t-right">{money(l.precio * l.cantidad - l.descuento)}</td></tr>))}</tbody>
          <tfoot><tr><td colSpan={4} className="t-right"><b>Total</b></td><td className="t-right"><b>{money(c.total)}</b></td></tr></tfoot>
        </table></div>
        {cambioPrecio && viva && <p className="field__ayuda"><Icon name="alert" size={12} /> El precio de lista cambió: en el POS se cobra el precio de hoy.</p>}
        {c.observacion && <p className="ficha__texto">{c.observacion}</p>}
        {viva && gestiona && (
          <div className="acciones-fila" style={{ justifyContent: 'flex-start' }}>
            {c.estado !== 'ACEPTADA' && <Boton size="sm" onClick={() => void estado(c.estado === 'EMITIDA' ? 'ENVIADA' : 'ACEPTADA')}>{c.estado === 'EMITIDA' ? 'Marcar enviada' : 'Marcar aceptada'}</Boton>}
            <Boton size="sm" variant="danger" onClick={() => void estado('ANULADA')}>Anular</Boton>
          </div>
        )}
        {c.estado === 'VENCIDA' && gestiona && <Boton size="sm" variant="danger" onClick={() => void estado('ANULADA')}>Anular</Boton>}
      </div>
    </Dialogo>
  );
}
