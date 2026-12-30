import { hoyLima as hoy } from '@/core/fecha';
import { useEffect, useState } from 'react';
import { api, apiArchivo, ApiError } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Buscador, Encabezado, Insignia, Segmentado, Tarjeta, TablaEsqueleto, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { money } from '@/core/format';
import { descargar, exportarExcel } from '@/core/exportar';
import { enviarWhatsapp } from '@/modules/atencion/comun';
import { CSS_TICKET, htmlTicket, imagenTicket, imprimirTicket, NOMBRE_TIPO, type DatosComprobante } from './Ticket';
import { CampoFecha } from '@/ui/CampoFecha';
import { Facturado } from './Facturado';

interface Fila { id: string; ventaId: string; tipo: string; serie: string; numero: number; fecha: string; clienteDoc: string; cliente: string; total: string; gratuita: string;
  estado: string; estadoSunat: string; sunatMensaje: string; retenido: boolean; bajaEstado: string; intentos: number; agencia: string; venta: string; estadoVenta: string; emitidoPor: string; canjeable: boolean }
const TONO_SUNAT: Record<string, 'ok' | 'warn' | 'danger' | 'neutral' | 'info'> = { ACEPTADO: 'ok', PENDIENTE: 'warn', RECHAZADO: 'danger', OBSERVADO: 'warn', NO_APLICA: 'neutral' };
const TXT_SUNAT: Record<string, string> = { ACEPTADO: 'Aceptado', PENDIENTE: 'Pendiente', RECHAZADO: 'Rechazado', OBSERVADO: 'Observado', NO_APLICA: 'Interno' };
const TXT_BAJA: Record<string, string> = { ACEPTADO: 'Baja aceptada', PENDIENTE: 'Baja pendiente', RECHAZADO: 'Baja rechazada' };
/** Lo que importa ante SUNAT: si el comprobante se anuló sin nota de crédito, el estado de su baja; si espera el cierre de caja, que aún no toca enviarlo. */
const sunatDe = (x: { estado: string; estadoSunat: string; bajaEstado: string; retenido: boolean }) => (x.estado === 'CONVERTIDO' ? { estado: 'CANJEADO', txt: 'Canjeado', tono: 'neutral' as const } : x.retenido && x.estado === 'EMITIDO' ? { estado: 'AL_CIERRE', txt: 'Al cerrar caja', tono: 'info' as const }
  : (x.estadoSunat === 'ACEPTADO' || x.retenido) && TXT_BAJA[x.bajaEstado]
  ? { estado: x.bajaEstado, txt: TXT_BAJA[x.bajaEstado], tono: x.bajaEstado === 'ACEPTADO' ? 'neutral' as const : TONO_SUNAT[x.bajaEstado] } : { estado: x.estadoSunat, txt: TXT_SUNAT[x.estadoSunat], tono: TONO_SUNAT[x.estadoSunat] });
const hace = (d: number) => new Date(Date.now() - 5 * 3_600_000 - d * 86_400_000).toISOString().slice(0, 10);

/** Comprobantes emitidos (RF-26): estado SUNAT, reenvío, conversión de notas de pedido, anulación (directa con la caja abierta, con nota de crédito si ya cerró) y reimpresión. */
export function Comprobantes() {
  const { puede, agencias, agencia: actual } = useApp();
  const [agencia, setAgencia] = useState('');
  const [cuenta, setCuenta] = useState({ pendientes: 0, rechazados: 0 });
  const [envio, setEnvio] = useState<{ hechos: number; total: number } | null>(null);
  const [aviso, setAviso] = useState<{ tono: 'ok' | 'warn'; texto: string } | null>(null);
  const [desde, setDesde] = useState(hace(7));
  const [hasta, setHasta] = useState(hoy());
  const [estado, setEstado] = useState('');
  const [q, setQ] = useState('');
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [det, setDet] = useState<DatosComprobante | null>(null);
  const [error, setError] = useState<string | null>(null);
  const filtros = `desde=${desde}&hasta=${hasta}&estadoSunat=${estado}&q=${encodeURIComponent(q.trim())}&agencia=${agencia}`;
  const cargar = async () => {
    void api<typeof cuenta>('/facturacion/pendientes').then(setCuenta).catch(() => {});
    await api<Fila[]>(`/facturacion/comprobantes?${filtros}`).then(setFilas).catch((e: Error) => setError(e.message));
  };
  useEffect(() => { const t = setTimeout(() => void cargar(), 250); return () => clearTimeout(t); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [desde, hasta, estado, q, agencia]);
  const abrir = async (id: string) => { setError(null); try { setDet(await api<DatosComprobante>(`/facturacion/comprobantes/${id}`)); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir.'); } };
  const reenviables = (filas ?? []).filter((f) => sunatDe(f).estado === 'PENDIENTE');

  // Excel que pide el contador: 9 columnas fijas, con los filtros de la pantalla.
  const excelContador = async () => {
    setError(null);
    try {
      const nombre = (agencias.find((a) => a.id === agencia) ?? (puede('agencias.consolidado') ? null : actual))?.nombre ?? 'Todas';
      descargar(await apiArchivo(`/facturacion/contador?${filtros}`), `Registro_Ventas_${desde.slice(0, 7)}_${nombre.normalize('NFD').replace(/[^\w ]/g, '').trim().replace(/ +/g, '_')}.xlsx`);
    } catch (e) { setError(e instanceof ApiError && e.status === 404 ? 'No hay boletas, facturas ni notas con esos filtros.' : e instanceof Error ? e.message : 'No se pudo descargar.'); }
  };
  // Uno por uno y en orden: el servidor no reenvía lo que SUNAT ya aceptó.
  const reenviar = async (lista: Fila[]) => {
    setError(null); setAviso(null); setEnvio({ hechos: 0, total: lista.length });
    const n = { aceptados: 0, rechazados: 0, pendientes: 0 };
    for (const [i, f] of lista.entries()) {
      try {
        await api(`/facturacion/comprobantes/${f.id}/reenviar`, { method: 'POST', body: {} });
        const x = sunatDe(await api<DatosComprobante>(`/facturacion/comprobantes/${f.id}`)).estado;
        n[x === 'PENDIENTE' ? 'pendientes' : x === 'RECHAZADO' ? 'rechazados' : 'aceptados']++;
      } catch { n.pendientes++; }
      setEnvio({ hechos: i + 1, total: lista.length });
    }
    setEnvio(null);
    setAviso({ tono: n.rechazados || n.pendientes ? 'warn' : 'ok', texto: [n.aceptados && `${n.aceptados} ${n.aceptados === 1 ? 'aceptado' : 'aceptados'}`, n.rechazados && `${n.rechazados} ${n.rechazados === 1 ? 'rechazado: ábrelo' : 'rechazados: ábrelos'} para ver el motivo`,
      n.pendientes && `${n.pendientes} ${n.pendientes === 1 ? 'sigue pendiente' : 'siguen pendientes'}: el sistema lo vuelve a intentar solo`].filter(Boolean).join(' · ') });
    await cargar();
  };

  return (
    <>
      <Encabezado titulo="Comprobantes" descripcion="Todo lo emitido, con su estado ante SUNAT."
        acciones={<><Boton icono="download" onClick={() => void excelContador()}>Excel contador</Boton><Boton icono="download" onClick={() => exportarExcel('comprobantes', (filas ?? []).map((f) => ({ Fecha: f.fecha, Tipo: NOMBRE_TIPO[f.tipo] ?? f.tipo, Comprobante: `${f.serie}-${f.numero}`,
          Documento: f.clienteDoc, Cliente: f.cliente, Total: Number(f.total), SUNAT: sunatDe(f).txt, Estado: f.estado === 'CONVERTIDO' ? 'CANJEADO' : f.estado, Agencia: f.agencia, Venta: f.venta })))}>Excel de la lista</Boton></>} />
      {error && !det && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}
      {aviso && <div className={`aviso aviso--${aviso.tono}`} role="status"><span className="aviso__icono">{aviso.tono === 'ok' ? '✓' : '!'}</span><div><p>{aviso.texto}</p></div></div>}
      <Facturado clave={filas} />
      <Tarjeta padding="none">
        <div className="card__head card__head--padded" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div className="acciones-fila filtros-comprobantes">
            {/* Lo pendiente y lo rechazado se listan completos: ahí las fechas no filtran. */}
            {!['PENDIENTE', 'RECHAZADO'].includes(estado) && <>
              <CampoFecha value={desde} max={hasta} onChange={(v) => setDesde(v)} aria-label="Desde" />
              <CampoFecha value={hasta} min={desde} max={hoy()} onChange={(v) => setHasta(v)} aria-label="Hasta" /></>}
            <Segmentado valor={estado} onChange={setEstado} opciones={[{ id: '', etiqueta: 'Todos' }, { id: 'ACEPTADO', etiqueta: 'Aceptados' }, { id: 'PENDIENTE', etiqueta: `Pendientes${cuenta.pendientes ? ` (${cuenta.pendientes})` : ''}` }, { id: 'RECHAZADO', etiqueta: `Rechazados${cuenta.rechazados ? ` (${cuenta.rechazados})` : ''}` }]} />
            {agencias.length > 1 && puede('agencias.consolidado') && <select className="field__input campo-agencia" aria-label="Agencia" value={agencia} onChange={(e) => setAgencia(e.target.value)}>
              <option value="">Todas las agencias</option>{agencias.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}</select>}
          </div>
          <Buscador valor={q} onChange={setQ} placeholder="Serie-número, documento o cliente…" />
        </div>
        {(estado === 'PENDIENTE' || estado === 'RECHAZADO') && !!filas?.length && (
          <div className="barra-pendientes">
            <p>{estado === 'PENDIENTE' ? 'De cualquier fecha. El sistema los reintenta solo; aquí puedes enviarlos ahora. Los que ya vencieron se canjean por uno nuevo.' : 'De cualquier fecha. Ábrelos para ver el motivo de SUNAT, reenviarlos o canjearlos por uno nuevo.'}</p>
            {envio && <progress max={envio.total} value={envio.hechos} aria-label="Avance del reenvío" />}
            {estado === 'PENDIENTE' && reenviables.length > 0 && puede('comprobantes.reenviar') && <Boton variant="primary" icono="sync" disabled={!!envio} onClick={() => void reenviar(reenviables)}>
              {envio ? `${envio.hechos} de ${envio.total} enviados` : 'Reenviar pendientes a SUNAT'}</Boton>}
          </div>)}
        {filas === null ? <TablaEsqueleto columnas={6} /> : filas.length === 0 ? <Vacio titulo="Sin comprobantes" detalle={estado === 'PENDIENTE' ? 'No hay nada pendiente de enviar a SUNAT.' : estado === 'RECHAZADO' ? 'SUNAT no ha rechazado ninguno.' : 'No hay comprobantes en el período.'} icono="report" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th><th className="t-right">Total</th><th>SUNAT</th><th>Agencia</th></tr></thead>
            <tbody>{filas.map((f) => (
              <tr key={f.id} className="is-clickable" onClick={() => void abrir(f.id)}>
                <td>{f.fecha.split('-').reverse().join('/')}</td>
                <td><span className="mono">{f.serie}-{f.numero}</span><br /><small className="t-muted">{NOMBRE_TIPO[f.tipo] ?? f.tipo}{f.estado === 'ANULADO' ? ' · anulado' : ''}</small></td>
                <td>{f.cliente}{f.clienteDoc && <><br /><small className="t-muted">{f.clienteDoc}</small></>}</td>
                <td className="t-right">{Number(f.gratuita) > 0 ? <small className="t-muted">gratuita {money(Number(f.gratuita))}</small> : money(Number(f.total))}</td>
                <td><div className="sunat-celda"><Insignia tono={sunatDe(f).tono} punto>{sunatDe(f).txt}</Insignia>
                  {sunatDe(f).estado === 'PENDIENTE' && puede('comprobantes.reenviar') && <span onClick={(e) => e.stopPropagation()}><Boton size="sm" disabled={!!envio} onClick={() => void reenviar([f])}>Reenviar</Boton></span>}
                  {f.canjeable && puede('comprobantes.canjear') && <Boton size="sm" onClick={() => void abrir(f.id)}>Canjear</Boton>}</div></td>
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
      <p className={`ficha__texto envio-wa__nota ${aviso ? (aviso.ok ? 'is-ok' : 'is-error') : ''}`} role="status">
        {aviso?.txt ?? `Se abre el chat con el mensaje escrito y el comprobante queda copiado como imagen: ${pegar} y envía.`}</p>
      <div className="acciones-fila acciones-fila--campo">
        <label className="field"><span className="field__label">Celular del cliente</span>
          <input className="field__input" type="tel" inputMode="tel" autoComplete="off" maxLength={20} value={tel} onChange={(e) => setTel(e.target.value.replace(/\D/g, '').slice(0, 15))} placeholder="Ej. 987654321" /></label>
        <button type="submit" className="btn btn--md envio-wa__boton" disabled={tel.length < 9 || ocupado}><Icon name="whatsapp" size={16} /><span>{ocupado ? 'Preparando…' : 'Abrir chat'}</span></button>
        {comparte && <Boton icono="up" disabled={ocupado} onClick={() => void compartir()}>Compartir imagen</Boton>}
      </div>
    </form>
  );
}

/** Canje: la misma venta con un comprobante nuevo, porque SUNAT ya no acepta el anterior. El número lo pone el sistema. */
function Canje({ c, trabajando, onCanjear }: { c: DatosComprobante; trabajando: boolean; onCanjear: (d: { fecha: string; motivo: string; confirmado: boolean }) => void }) {
  const k = c.canje!, vencido = c.estadoSunat === 'PENDIENTE';
  const [abierto, setAbierto] = useState(false);
  const [f, setF] = useState({ fecha: k.hasta, motivo: vencido ? 'Venció el plazo sin llegar a SUNAT' : 'Rechazado por SUNAT', confirmado: false });
  if (!abierto) return <Boton icono="report" disabled={trabajando} onClick={() => setAbierto(true)}>Canjear por uno nuevo</Boton>;
  return (
    <div className="ficha__bloque form form--compacto">
      <p className="ficha__titulo"><Icon name="report" size={15} /> Canjear {c.serie}-{c.numero}</p>
      <p className="ficha__texto">{vencido ? 'Pasó el plazo de SUNAT y ya no lo aceptará. ' : 'SUNAT lo rechazó. Si el error era de configuración, corrígelo y prueba primero con Reenviar. '}
        Se emite uno nuevo con el número siguiente. El anterior queda guardado como canjeado. No cambia el stock ni la caja.</p>
      <div className="form__fila">
        <label className="field field--corto"><span className="field__label">Nueva fecha de emisión</span>
          <CampoFecha value={f.fecha} min={k.desde} max={k.hasta} onChange={(v) => setF({ ...f, fecha: v })} aria-label="Nueva fecha de emisión" /></label>
        <label className="field"><span className="field__label">Motivo</span>
          <input className="field__input" maxLength={250} value={f.motivo} onChange={(e) => setF({ ...f, motivo: e.target.value })} placeholder="Mínimo 5 caracteres" /></label>
      </div>
      {f.fecha.slice(0, 7) !== c.fecha.slice(0, 7) && <div className="aviso aviso--warn"><span className="aviso__icono">!</span><div><p>La venta es de otro mes: avisa a tu contador, porque se declarará en el mes de la nueva fecha.</p></div></div>}
      {k.dudoso && <label className="check"><input type="checkbox" checked={f.confirmado} onChange={(e) => setF({ ...f, confirmado: e.target.checked })} />
        <span>Pudo haber llegado a SUNAT. Ya comprobé en la página de SUNAT que {c.serie}-{c.numero} no está registrado con esta venta.</span></label>}
      <Boton variant="primary" disabled={trabajando || !f.fecha || f.motivo.trim().length < 5 || (k.dudoso && !f.confirmado)} onClick={() => onCanjear(f)}>{trabajando ? 'Canjeando…' : 'Canjear y enviar a SUNAT'}</Boton>
    </div>
  );
}

function DetalleComprobante({ c, puede, onCambio, onCerrar }: { c: DatosComprobante; puede: (p: string) => boolean; onCambio: (id?: string) => Promise<void>; onCerrar: () => void }) {
  const [motivo, setMotivo] = useState('');
  const [conv, setConv] = useState<{ tipo: 'BOLETA' | 'FACTURA'; tipoDoc: string; numero: string; nombre: string; direccion: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const hacer = async (fn: () => Promise<{ id?: string; notaCreditoId?: string } | unknown>) => {
    setTrabajando(true); setError(null);
    try { const r = await fn() as { id?: string; notaCreditoId?: string }; await onCambio(r?.notaCreditoId ?? (conv || c.canje ? r?.id : undefined)); setConv(null); setMotivo(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar.'); } finally { setTrabajando(false); }
  };
  const anulable = c.estadoVenta === 'CONFIRMADA' && !c.tipo.startsWith('NC_') && c.estado !== 'CONVERTIDO' && puede('pos.anular');
  return (
    <Dialogo abierto titulo={`${NOMBRE_TIPO[c.tipo] ?? c.tipo} ${c.serie}-${c.numero}`} descripcion={c.canjeadoPor ? `Canjeado por ${c.canjeadoPor}${c.motivo ? ` · ${c.motivo}` : ''}` : c.codigoSunat ? `SUNAT: ${sunatDe(c).txt}${(c.bajaMensaje || c.sunatMensaje) ? ` · ${c.bajaMensaje || c.sunatMensaje}` : ''}` : 'Documento interno'}
      onCerrar={onCerrar} acciones={<><Boton onClick={onCerrar}>Cerrar</Boton><Boton icono="download" onClick={() => { try { imprimirTicket(c); } catch (e) { setError((e as Error).message); } }}>Imprimir</Boton></>}>
      <div className="ficha">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        <style>{CSS_TICKET}</style>
        <div className="ticket-previa" dangerouslySetInnerHTML={{ __html: htmlTicket(c) }} />
        {c.codigoSunat && ['PENDIENTE', 'RECHAZADO', 'AL_CIERRE'].includes(sunatDe(c).estado) && puede('comprobantes.reenviar') && (
          <Boton icono="sync" disabled={trabajando} onClick={() => void hacer(() => api(`/facturacion/comprobantes/${c.id}/reenviar`, { method: 'POST', body: {} }))}>{c.retenido && c.estado === 'EMITIDO' ? 'Enviar a SUNAT ahora' : 'Reenviar a SUNAT'}</Boton>)}
        {c.canje && puede('comprobantes.canjear') && <Canje key={`canje-${c.id}`} c={c} trabajando={trabajando} onCanjear={(d) => void hacer(() => api(`/facturacion/comprobantes/${c.id}/canjear`, { method: 'POST', body: d }))} />}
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
        <div className="ficha__acciones">
          {puede('whatsapp.enviar') && c.codigoSunat && <EnvioWhatsapp key={c.id} c={c} />}
          {anulable && (
            <div className="ficha__bloque">
              <p className="ficha__titulo"><Icon name="ban" size={15} /> Anular la venta {c.venta}</p>
              <p className="ficha__texto">{c.anulaDirecto
                ? `La caja de esta venta sigue abierta: se anula sin nota de crédito${c.codigoSunat ? ' y a SUNAT se le informa la baja. Pide al cliente que devuelva el comprobante impreso' : ''}. El stock vuelve a su lote y el dinero sale de esa misma caja.`
                : `${c.codigoSunat ? 'La caja de esta venta ya se cerró: se emitirá una nota de crédito por el total. ' : ''}El stock vuelve a su lote y la devolución sale de tu turno de caja.`}</p>
              <div className="acciones-fila acciones-fila--campo">
                <label className="field"><span className="field__label">Motivo de la anulación</span>
                  <input className="field__input" maxLength={250} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Mínimo 5 caracteres" /></label>
                <Boton variant="danger" disabled={trabajando || motivo.trim().length < 5} onClick={() => void hacer(() => api(`/pos/ventas/${c.ventaId}/anular`, { method: 'POST', body: { motivo } }))}>Anular</Boton>
              </div>
            </div>
          )}
        </div>
      </div>
    </Dialogo>
  );
}
