import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Buscador, Encabezado, Insignia, Segmentado, Tarjeta, TablaEsqueleto, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { money } from '@/core/format';
import { exportarExcel } from '@/core/exportar';
import { enviarWhatsapp } from '@/modules/atencion/comun';
import { CSS_TICKET, htmlTicket, imagenTicket, imprimirTicket, NOMBRE_TIPO, type DatosComprobante } from './Ticket';
import { CampoFecha } from '@/ui/CampoFecha';

interface Fila { id: string; ventaId: string; tipo: string; serie: string; numero: number; fecha: string; clienteDoc: string; cliente: string; total: string; gratuita: string;
  estado: string; estadoSunat: string; sunatMensaje: string; bajaEstado: string; intentos: number; agencia: string; venta: string; estadoVenta: string; emitidoPor: string }
const TONO_SUNAT: Record<string, 'ok' | 'warn' | 'danger' | 'neutral' | 'info'> = { ACEPTADO: 'ok', PENDIENTE: 'warn', RECHAZADO: 'danger', OBSERVADO: 'warn', NO_APLICA: 'neutral' };
const TXT_SUNAT: Record<string, string> = { ACEPTADO: 'Aceptado', PENDIENTE: 'Pendiente', RECHAZADO: 'Rechazado', OBSERVADO: 'Observado', NO_APLICA: 'Interno' };
const TXT_BAJA: Record<string, string> = { ACEPTADO: 'Baja aceptada', PENDIENTE: 'Baja pendiente', RECHAZADO: 'Baja rechazada' };
/** Lo que importa ante SUNAT: si el comprobante se anuló sin nota de crédito, el estado de su baja. */
const sunatDe = (x: { estadoSunat: string; bajaEstado: string }) => (x.estadoSunat === 'ACEPTADO' && TXT_BAJA[x.bajaEstado]
  ? { estado: x.bajaEstado, txt: TXT_BAJA[x.bajaEstado], tono: x.bajaEstado === 'ACEPTADO' ? 'neutral' as const : TONO_SUNAT[x.bajaEstado] } : { estado: x.estadoSunat, txt: TXT_SUNAT[x.estadoSunat], tono: TONO_SUNAT[x.estadoSunat] });
const hoy = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
const hace = (d: number) => new Date(Date.now() - 5 * 3_600_000 - d * 86_400_000).toISOString().slice(0, 10);

/** Comprobantes emitidos (RF-26): estado SUNAT, reenvío, conversión de notas de pedido, anulación (directa con la caja abierta, con nota de crédito si ya cerró) y reimpresión. */
export function Comprobantes() {
  const { puede } = useApp();
  const [desde, setDesde] = useState(hace(7));
  const [hasta, setHasta] = useState(hoy());
  const [estado, setEstado] = useState('');
  const [q, setQ] = useState('');
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [det, setDet] = useState<DatosComprobante | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cargar = () => api<Fila[]>(`/facturacion/comprobantes?desde=${desde}&hasta=${hasta}&estadoSunat=${estado}&q=${encodeURIComponent(q.trim())}`).then(setFilas).catch((e: Error) => setError(e.message));
  useEffect(() => { const t = setTimeout(() => void cargar(), 250); return () => clearTimeout(t); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [desde, hasta, estado, q]);
  const abrir = async (id: string) => { setError(null); try { setDet(await api<DatosComprobante>(`/facturacion/comprobantes/${id}`)); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir.'); } };
  const pendientes = (filas ?? []).filter((f) => ['PENDIENTE', 'RECHAZADO'].includes(sunatDe(f).estado)).length;

  return (
    <>
      <Encabezado titulo="Comprobantes" descripcion="Notas de pedido, boletas, facturas, cortesías y notas de crédito de tu agencia, con su estado ante SUNAT."
        acciones={<Boton icono="download" onClick={() => exportarExcel('comprobantes', (filas ?? []).map((f) => ({ Fecha: f.fecha, Tipo: NOMBRE_TIPO[f.tipo] ?? f.tipo, Comprobante: `${f.serie}-${f.numero}`,
          Documento: f.clienteDoc, Cliente: f.cliente, Total: Number(f.total), SUNAT: sunatDe(f).txt, Estado: f.estado, Agencia: f.agencia, Venta: f.venta })))}>Excel</Boton>} />
      {error && !det && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}
      {pendientes > 0 && <div className="aviso aviso--warn"><span className="aviso__icono">!</span><div><p><b>{pendientes}</b> comprobante(s) pendientes o rechazados por SUNAT en el período.</p></div>
        <Boton size="sm" onClick={() => setEstado('PENDIENTE')}>Ver pendientes</Boton></div>}
      <Tarjeta padding="none">
        <div className="card__head card__head--padded" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="acciones-fila" style={{ justifyContent: 'flex-start' }}>
            <CampoFecha value={desde} max={hasta} onChange={(v) => setDesde(v)} aria-label="Desde" />
            <CampoFecha value={hasta} min={desde} max={hoy()} onChange={(v) => setHasta(v)} aria-label="Hasta" />
            <Segmentado valor={estado} onChange={setEstado} opciones={[{ id: '', etiqueta: 'Todos' }, { id: 'ACEPTADO', etiqueta: 'Aceptados' }, { id: 'PENDIENTE', etiqueta: 'Pendientes' }, { id: 'RECHAZADO', etiqueta: 'Rechazados' }]} />
          </div>
          <Buscador valor={q} onChange={setQ} placeholder="Serie-número, documento o cliente…" />
        </div>
        {filas === null ? <TablaEsqueleto columnas={6} /> : filas.length === 0 ? <Vacio titulo="Sin comprobantes" detalle="No hay comprobantes en el período." icono="report" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th><th className="t-right">Total</th><th>SUNAT</th><th>Agencia</th></tr></thead>
            <tbody>{filas.map((f) => (
              <tr key={f.id} className="is-clickable" onClick={() => void abrir(f.id)}>
                <td>{f.fecha.split('-').reverse().join('/')}</td>
                <td><span className="mono">{f.serie}-{f.numero}</span><br /><small className="t-muted">{NOMBRE_TIPO[f.tipo] ?? f.tipo}{f.estado !== 'EMITIDO' ? ` · ${f.estado.toLowerCase()}` : ''}</small></td>
                <td>{f.cliente}{f.clienteDoc && <><br /><small className="t-muted">{f.clienteDoc}</small></>}</td>
                <td className="t-right">{Number(f.gratuita) > 0 ? <small className="t-muted">gratuita {money(Number(f.gratuita))}</small> : money(Number(f.total))}</td>
                <td><Insignia tono={sunatDe(f).tono} punto>{sunatDe(f).txt}</Insignia></td>
                <td>{f.agencia}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Tarjeta>
      {det && <DetalleComprobante c={det} puede={puede} onCambio={async (id) => { await cargar(); await abrir(id ?? det.id); }} onCerrar={() => setDet(null)} />}
    </>
  );
}

/** wa.me solo lleva texto: el comprobante viaja como imagen, copiada para pegarla en el chat o compartida como archivo desde el celular. */
function EnvioWhatsapp({ c }: { c: DatosComprobante }) {
  const [tel, setTel] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<{ ok: boolean; txt: string } | null>(null);
  const tactil = matchMedia('(pointer: coarse)').matches;
  const comparte = tactil && !!navigator.canShare?.({ files: [new File([''], 'x.png', { type: 'image/png' })] });
  const nombre = `${c.serie}-${c.numero}.png`;
  const pegar = tactil ? 'mantén presionado el cuadro de mensaje y elige Pegar' : 'presiona Ctrl + V';
  const hacer = async (fn: () => Promise<void>) => {
    setOcupado(true); setAviso(null);
    try { await fn(); } catch (e) { if ((e as Error).name !== 'AbortError') setAviso({ ok: false, txt: e instanceof Error ? e.message : 'No se pudo enviar.' }); }
    finally { setOcupado(false); }
  };
  const enviar = () => hacer(async () => {
    const img = await imagenTicket(c);
    // Se copia antes de abrir el chat: con otra pestaña al frente el navegador ya no deja copiar.
    const copiada = await navigator.clipboard.write([new ClipboardItem({ 'image/png': img })]).then(() => true, () => false);
    if (!copiada) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(img); a.download = nombre; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    }
    await enviarWhatsapp({ tipo: 'COMPROBANTE', telefono: tel, nombre: c.cliente.nombre === 'CLIENTES VARIOS' ? '' : c.cliente.nombre, referencia: `${c.serie}-${c.numero}`, monto: c.totales.total });
    setAviso({ ok: true, txt: copiada ? `Comprobante copiado. En el chat, ${pegar} y envía.` : `Se descargó ${nombre}. Adjúntalo en el chat con el clip.` });
  });
  const compartir = () => hacer(async () => navigator.share({ files: [new File([await imagenTicket(c)], nombre, { type: 'image/png' })] }));
  return (
    <form className="ficha__bloque envio-wa" onSubmit={(e) => { e.preventDefault(); if (tel.length >= 9 && !ocupado) void enviar(); }}>
      <p className="ficha__titulo"><Icon name="whatsapp" size={16} /> Enviar por WhatsApp</p>
      <div className="acciones-fila acciones-fila--campo">
        <label className="field"><span className="field__label">Celular del cliente</span>
          <input className="field__input" type="tel" inputMode="tel" autoComplete="off" maxLength={20} value={tel} onChange={(e) => setTel(e.target.value.replace(/\D/g, '').slice(0, 15))} placeholder="Ej. 987654321" /></label>
        <button type="submit" className="btn btn--md envio-wa__boton" disabled={tel.length < 9 || ocupado}><Icon name="whatsapp" size={16} /><span>{ocupado ? 'Preparando…' : 'Abrir chat'}</span></button>
        {comparte && <Boton icono="up" disabled={ocupado} onClick={() => void compartir()}>Compartir imagen</Boton>}
      </div>
      <p className={`envio-wa__nota ${aviso ? (aviso.ok ? 'is-ok' : 'is-error') : ''}`} role="status">
        {aviso?.txt ?? `Se abre el chat con el mensaje escrito y el comprobante queda copiado como imagen: ${pegar} y envía.`}</p>
    </form>
  );
}

function DetalleComprobante({ c, puede, onCambio, onCerrar }: { c: DatosComprobante; puede: (p: string) => boolean; onCambio: (id?: string) => Promise<void>; onCerrar: () => void }) {
  const [motivo, setMotivo] = useState('');
  const [conv, setConv] = useState<{ tipo: 'BOLETA' | 'FACTURA'; tipoDoc: string; numero: string; nombre: string; direccion: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const hacer = async (fn: () => Promise<{ id?: string; notaCreditoId?: string } | unknown>) => {
    setTrabajando(true); setError(null);
    try { const r = await fn() as { id?: string; notaCreditoId?: string }; await onCambio(r?.notaCreditoId ?? (conv ? r?.id : undefined)); setConv(null); setMotivo(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar.'); } finally { setTrabajando(false); }
  };
  const anulable = c.estadoVenta === 'CONFIRMADA' && !c.tipo.startsWith('NC_') && c.estado !== 'CONVERTIDO' && puede('pos.anular');
  return (
    <Dialogo abierto titulo={`${NOMBRE_TIPO[c.tipo] ?? c.tipo} ${c.serie}-${c.numero}`} descripcion={c.codigoSunat ? `SUNAT: ${sunatDe(c).txt}${(c.bajaMensaje || c.sunatMensaje) ? ` · ${c.bajaMensaje || c.sunatMensaje}` : ''}` : 'Documento interno'}
      onCerrar={onCerrar} acciones={<><Boton onClick={onCerrar}>Cerrar</Boton><Boton icono="download" onClick={() => { try { imprimirTicket(c); } catch (e) { setError((e as Error).message); } }}>Imprimir</Boton></>}>
      <div className="ficha">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        <style>{CSS_TICKET}</style>
        <div className="ticket-previa" dangerouslySetInnerHTML={{ __html: htmlTicket(c) }} />
        {puede('whatsapp.enviar') && c.codigoSunat && <EnvioWhatsapp key={c.id} c={c} />}
        {c.codigoSunat && ['PENDIENTE', 'RECHAZADO'].includes(sunatDe(c).estado) && puede('comprobantes.reenviar') && (
          <Boton icono="sync" disabled={trabajando} onClick={() => void hacer(() => api(`/facturacion/comprobantes/${c.id}/reenviar`, { method: 'POST', body: {} }))}>Reenviar a SUNAT</Boton>)}
        {c.tipo === 'NOTA_PEDIDO' && c.estado === 'EMITIDO' && puede('pos.vender') && (conv ? (
          <div className="ficha__bloque form form--compacto">
            <div className="segmentado segmentado--sm">{(['BOLETA', 'FACTURA'] as const).map((t) => <button key={t} type="button" className={conv.tipo === t ? 'is-activo' : ''}
              onClick={() => setConv({ ...conv, tipo: t, tipoDoc: t === 'FACTURA' ? 'RUC' : conv.tipoDoc })}>{t === 'BOLETA' ? 'Boleta' : 'Factura'}</button>)}</div>
            <div className="form__fila">
              <label className="field field--corto"><span className="field__label">Documento</span>
                <select className="field__input" value={conv.tipoDoc} disabled={conv.tipo === 'FACTURA'} onChange={(e) => setConv({ ...conv, tipoDoc: e.target.value })}><option value="-">Sin documento</option><option value="DNI">DNI</option><option value="RUC">RUC</option></select></label>
              <label className="field"><span className="field__label">Número</span>
                <input className="field__input" value={conv.numero} onChange={(e) => setConv({ ...conv, numero: e.target.value.replace(/\D/g, '') })} placeholder={conv.tipoDoc === 'RUC' ? '11 dígitos' : conv.tipoDoc === 'DNI' ? '8 dígitos' : '—'} /></label>
            </div>
            <label className="field"><span className="field__label">{conv.tipo === 'FACTURA' ? 'Razón social' : 'Nombre del cliente'}</span>
              <input className="field__input" value={conv.nombre} onChange={(e) => setConv({ ...conv, nombre: e.target.value })} /></label>
            {conv.tipo === 'FACTURA' && <label className="field"><span className="field__label">Dirección fiscal</span>
              <input className="field__input" value={conv.direccion} onChange={(e) => setConv({ ...conv, direccion: e.target.value })} /></label>}
            <Boton variant="primary" disabled={trabajando} onClick={() => void hacer(() => api(`/facturacion/comprobantes/${c.id}/convertir`, { method: 'POST', body: { tipo: conv.tipo, cliente: { tipoDoc: conv.tipoDoc, numero: conv.numero, nombre: conv.nombre, direccion: conv.direccion } } }))}>
              Emitir {conv.tipo === 'BOLETA' ? 'boleta' : 'factura'}</Boton>
          </div>
        ) : <Boton icono="report" onClick={() => setConv({ tipo: 'BOLETA', tipoDoc: '-', numero: '', nombre: '', direccion: '' })}>Convertir en boleta o factura</Boton>)}
        {anulable && (
          <div className="ficha__bloque">
            <p className="ficha__titulo"><Icon name="ban" size={15} /> Anular la venta {c.venta}</p>
            <p className="ficha__texto">{c.anulaDirecto
              ? 'La caja de esta venta sigue abierta: se anula sin nota de crédito. El stock vuelve a su lote y el dinero sale de esa misma caja.'
              : `${c.codigoSunat ? 'La caja de esta venta ya se cerró: se emitirá una nota de crédito por el total. ' : ''}El stock vuelve a su lote y la devolución sale de tu turno de caja.`}</p>
            <div className="acciones-fila acciones-fila--campo">
              <label className="field"><span className="field__label">Motivo de la anulación</span>
                <input className="field__input" maxLength={250} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Mínimo 5 caracteres" /></label>
              <Boton variant="danger" disabled={trabajando || motivo.trim().length < 5} onClick={() => void hacer(() => api(`/pos/ventas/${c.ventaId}/anular`, { method: 'POST', body: { motivo } }))}>Anular</Boton>
            </div>
          </div>
        )}
      </div>
    </Dialogo>
  );
}
