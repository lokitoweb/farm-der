import { useEffect, useMemo, useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Encabezado, Insignia, Segmentado, Tarjeta, TablaEsqueleto, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { fechaHora } from '@/core/format';

interface Almacen { id: string; nombre: string; tipo: 'INSUMOS' | 'PRODUCTOS'; agenciaId: string; agencia: string; principal: boolean; puedeEnviar: boolean }
interface Stock { itemTipo: string; itemId: string; codigo: string; nombre: string; unidad: string; cantidad: number; proximoVencimiento: string | null; lotes: number }
interface Trf { id: string; codigo: string; estado: 'EN_TRANSITO' | 'RECIBIDA' | 'ANULADA'; guia: string; conDiferencias: boolean; enviadoEn: string; recibidoEn: string | null;
  origen: string; agenciaOrigen: string; destino: string; agenciaDestino: string; enviadoPor: string; recibidoPor: string | null; lineas: number; puedeRecibir: boolean; puedeAnular: boolean }
interface Detalle { id: string; codigo: string; estado: string; guia: string; observacion: string; observacionRecepcion: string; origen: string; destino: string;
  lineas: Array<{ id: number; codigo: string; nombre: string; unidad: string; lote: string; venceEn: string | null; enviada: number; recibida: number | null }> }

const ESTADO: Record<Trf['estado'], { tono: 'warn' | 'ok' | 'danger'; texto: string }> = {
  EN_TRANSITO: { tono: 'warn', texto: 'En tránsito' }, RECIBIDA: { tono: 'ok', texto: 'Recibida' }, ANULADA: { tono: 'danger', texto: 'Anulada' },
};
const dia = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');

/** Transferencias entre agencias (RF-02) y stock por almacén. Envía tu agencia; recibe la agencia de destino. */
export function Transferencias() {
  const { puede } = useApp();
  const [vista, setVista] = useState<'trf' | 'stock'>('trf');
  const [almacenes, setAlmacenes] = useState<Almacen[]>([]);
  const [lista, setLista] = useState<Trf[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nueva, setNueva] = useState(false);
  const [det, setDet] = useState<Detalle | null>(null);
  const [verStock, setVerStock] = useState('');
  const [stock, setStock] = useState<Stock[] | null>(null);

  const cargar = () => api<Trf[]>('/transferencias').then(setLista).catch((e: Error) => setError(e.message));
  useEffect(() => { void cargar(); api<Almacen[]>('/stock/almacenes').then((a) => { setAlmacenes(a); setVerStock((v) => v || a.find((x) => x.puedeEnviar)?.id || a[0]?.id || ''); }).catch(() => {}); }, []);
  useEffect(() => { if (!verStock) return; setStock(null); api<Stock[]>(`/stock/almacenes/${verStock}`).then(setStock).catch((e: Error) => setError(e.message)); }, [verStock]);

  const abrir = async (id: string) => { setError(null); try { setDet(await api<Detalle>(`/transferencias/${id}`)); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir.'); } };
  const nombreAlm = (a: Almacen) => `${a.agencia} · ${a.nombre}`;

  return (
    <>
      <Encabezado titulo="Transferencias" descripcion="Mercadería entre agencias: el envío descuenta en el origen (lotes que vencen antes primero) y la recepción suma en el destino con el mismo lote y vencimiento."
        acciones={puede('transferencias.enviar') && <Boton variant="primary" icono="swap" onClick={() => { setError(null); setNueva(true); }}>Nueva transferencia</Boton>} />
      {error && !det && !nueva && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}
      <div style={{ marginBottom: 12 }}>
        <Segmentado valor={vista} onChange={setVista} opciones={[{ id: 'trf', etiqueta: 'Transferencias' }, { id: 'stock', etiqueta: 'Stock por almacén' }]} />
      </div>

      {vista === 'trf' ? (
        <Tarjeta padding="none">
          {lista === null ? <TablaEsqueleto columnas={6} /> : lista.length === 0 ? <Vacio titulo="Sin transferencias" detalle="Las que envíe o reciba tu agencia aparecerán aquí." icono="swap" /> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Código</th><th>Origen</th><th>Destino</th><th>Enviada</th><th>Líneas</th><th>Estado</th><th /></tr></thead>
                <tbody>
                  {lista.map((t) => (
                    <tr key={t.id} className="is-clickable" onClick={() => void abrir(t.id)}>
                      <td className="mono">{t.codigo}{t.guia && <><br /><small className="t-muted">Guía {t.guia}</small></>}</td>
                      <td>{t.agenciaOrigen}<br /><small className="t-muted">{t.origen}</small></td>
                      <td>{t.agenciaDestino}<br /><small className="t-muted">{t.destino}</small></td>
                      <td>{fechaHora(t.enviadoEn)}<br /><small className="t-muted">{t.enviadoPor}</small></td>
                      <td>{t.lineas}</td>
                      <td><Insignia tono={ESTADO[t.estado].tono} punto>{ESTADO[t.estado].texto}</Insignia>{t.conDiferencias && <> <Insignia tono="danger">Con diferencias</Insignia></>}</td>
                      <td>{t.estado === 'EN_TRANSITO' && t.puedeRecibir && puede('transferencias.recibir') && <Insignia tono="info">Por recibir</Insignia>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Tarjeta>
      ) : (
        <Tarjeta padding="none">
          <div className="card__head card__head--padded">
            <div><h3 className="card__title">Stock por almacén</h3><p className="card__sub">Suma de los lotes con saldo; el próximo vencimiento es el del lote que sale primero.</p></div>
            <select className="field__input" style={{ maxWidth: 320 }} value={verStock} onChange={(e) => setVerStock(e.target.value)} aria-label="Almacén">
              {almacenes.map((a) => <option key={a.id} value={a.id}>{nombreAlm(a)}</option>)}
            </select>
          </div>
          {stock === null ? <TablaEsqueleto columnas={5} /> : stock.length === 0 ? <Vacio titulo="Sin stock" detalle="Este almacén no tiene lotes con saldo." icono="box" /> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Código</th><th>Ítem</th><th className="t-right">Cantidad</th><th>Lotes</th><th>Próximo vencimiento</th></tr></thead>
                <tbody>{stock.map((s) => (
                  <tr key={s.itemId}><td className="mono">{s.codigo}</td><td>{s.nombre}</td>
                    <td className="t-right">{s.cantidad.toLocaleString('es-PE', { maximumFractionDigits: 3 })} {s.unidad.toLowerCase()}</td>
                    <td>{s.lotes}</td><td>{dia(s.proximoVencimiento)}</td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Tarjeta>
      )}

      {nueva && <NuevaTransferencia almacenes={almacenes} onCerrar={(ok) => { setNueva(false); if (ok) void cargar(); }} />}
      {det && <DetalleTransferencia det={det} fila={lista?.find((t) => t.id === det.id)} onCerrar={(cambio) => { setDet(null); if (cambio) void cargar(); }} />}
    </>
  );
}

function NuevaTransferencia({ almacenes, onCerrar }: { almacenes: Almacen[]; onCerrar: (ok: boolean) => void }) {
  const origenes = almacenes.filter((a) => a.puedeEnviar);
  const [origen, setOrigen] = useState(origenes[0]?.id ?? '');
  const [destino, setDestino] = useState('');
  const [guia, setGuia] = useState('');
  const [obs, setObs] = useState('');
  const [stock, setStock] = useState<Stock[]>([]);
  const [cant, setCant] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const tipo = almacenes.find((a) => a.id === origen)?.tipo;
  const destinos = useMemo(() => almacenes.filter((a) => a.id !== origen && a.tipo === tipo), [almacenes, origen, tipo]);
  useEffect(() => { setDestino((d) => (destinos.some((x) => x.id === d) ? d : destinos.find((x) => x.agenciaId !== almacenes.find((a) => a.id === origen)?.agenciaId)?.id ?? destinos[0]?.id ?? '')); }, [destinos, origen, almacenes]);
  useEffect(() => { if (origen) api<Stock[]>(`/stock/almacenes/${origen}`).then(setStock).catch(() => setStock([])); setCant({}); }, [origen]);

  const items = Object.entries(cant).map(([itemId, v]) => ({ itemId, cantidad: Number(v) })).filter((x) => x.cantidad > 0);
  const enviar = async () => {
    setEnviando(true); setError(null);
    try { await api('/transferencias', { method: 'POST', body: { origenAlmacenId: origen, destinoAlmacenId: destino, guia, observacion: obs, items } }); onCerrar(true); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo enviar.'); }
    finally { setEnviando(false); }
  };

  return (
    <Dialogo abierto titulo="Nueva transferencia" descripcion="Indica cuánto envías de cada ítem: el sistema toma los lotes que vencen antes (nunca vencidos)."
      onCerrar={() => !enviando && onCerrar(false)}
      acciones={<><Boton onClick={() => onCerrar(false)} disabled={enviando}>Cancelar</Boton>
        <Boton variant="primary" icono="swap" disabled={enviando || !origen || !destino || items.length === 0} onClick={() => void enviar()}>{enviando ? 'Enviando…' : `Enviar ${items.length} ítem(s)`}</Boton></>}>
      <div className="form form--compacto">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        {origenes.length === 0 && <p className="form__error">Tu agencia no tiene almacenes desde los que enviar.</p>}
        <div className="form__fila">
          <label className="field"><span className="field__label">Desde (tu agencia)</span>
            <select className="field__input" value={origen} onChange={(e) => setOrigen(e.target.value)}>{origenes.map((a) => <option key={a.id} value={a.id}>{a.agencia} · {a.nombre}</option>)}</select></label>
          <label className="field"><span className="field__label">Hacia</span>
            <select className="field__input" value={destino} onChange={(e) => setDestino(e.target.value)}>{destinos.map((a) => <option key={a.id} value={a.id}>{a.agencia} · {a.nombre}</option>)}</select></label>
        </div>
        <div className="form__fila">
          <label className="field"><span className="field__label">Guía interna (opcional)</span><input className="field__input" maxLength={40} value={guia} onChange={(e) => setGuia(e.target.value)} /></label>
          <label className="field"><span className="field__label">Observación</span><input className="field__input" maxLength={300} value={obs} onChange={(e) => setObs(e.target.value)} /></label>
        </div>
        <p className="form__seccion">Ítems del almacén de origen</p>
        {stock.length === 0 ? <p className="t-muted">Sin stock en este almacén.</p> : (
          <div className="table-wrap table-wrap--densa">
            <table className="table">
              <thead><tr><th>Ítem</th><th className="t-right">Disponible</th><th>Vence</th><th className="t-right">Enviar</th></tr></thead>
              <tbody>{stock.map((s) => (
                <tr key={s.itemId}><td>{s.nombre}<br /><small className="t-muted">{s.codigo}</small></td>
                  <td className="t-right">{s.cantidad.toLocaleString('es-PE', { maximumFractionDigits: 3 })} {s.unidad.toLowerCase()}</td><td>{dia(s.proximoVencimiento)}</td>
                  <td className="t-right"><input className="field__input" style={{ width: 96, textAlign: 'right' }} type="number" min="0" max={s.cantidad} step="any"
                    value={cant[s.itemId] ?? ''} onChange={(e) => setCant((c) => ({ ...c, [s.itemId]: e.target.value }))} aria-label={`Cantidad de ${s.nombre}`} /></td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </Dialogo>
  );
}

function DetalleTransferencia({ det, fila, onCerrar }: { det: Detalle; fila?: Trf; onCerrar: (cambio: boolean) => void }) {
  const { puede } = useApp();
  const recibe = det.estado === 'EN_TRANSITO' && fila?.puedeRecibir && puede('transferencias.recibir');
  const anula = det.estado === 'EN_TRANSITO' && fila?.puedeAnular && puede('transferencias.enviar');
  const [rec, setRec] = useState<Record<number, string>>(Object.fromEntries(det.lineas.map((l) => [l.id, String(l.enviada)])));
  const [obs, setObs] = useState('');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const difs = det.lineas.filter((l) => Number(rec[l.id]) !== l.enviada).length;

  const hacer = async (fn: () => Promise<unknown>) => {
    setTrabajando(true); setError(null);
    try { await fn(); onCerrar(true); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar.'); } finally { setTrabajando(false); }
  };

  return (
    <Dialogo abierto titulo={`Transferencia ${det.codigo}`} descripcion={`${det.origen} → ${det.destino}${det.guia ? ` · guía ${det.guia}` : ''}`}
      onCerrar={() => onCerrar(false)}
      acciones={<><Boton onClick={() => onCerrar(false)}>Cerrar</Boton>
        {recibe && <Boton variant="primary" icono="check" disabled={trabajando || (difs > 0 && obs.trim().length < 5)}
          onClick={() => void hacer(() => api(`/transferencias/${det.id}/recibir`, { method: 'POST', body: { observacion: obs, lineas: det.lineas.map((l) => ({ detalleId: l.id, cantidadRecibida: Number(rec[l.id] || 0) })) } }))}>
          {difs ? `Recibir con ${difs} diferencia(s)` : 'Recibir todo'}</Boton>}</>}>
      <div className="form form--compacto">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        {det.observacion && <p className="ficha__texto"><b>Envío:</b> {det.observacion}</p>}
        {det.observacionRecepcion && <p className="ficha__texto"><b>Recepción:</b> {det.observacionRecepcion}</p>}
        <div className="table-wrap table-wrap--densa">
          <table className="table">
            <thead><tr><th>Ítem</th><th>Lote</th><th>Vence</th><th className="t-right">Enviado</th><th className="t-right">Recibido</th></tr></thead>
            <tbody>{det.lineas.map((l) => (
              <tr key={l.id}><td>{l.nombre}<br /><small className="t-muted">{l.codigo}</small></td><td className="mono">{l.lote}</td><td>{dia(l.venceEn)}</td>
                <td className="t-right">{l.enviada} {l.unidad.toLowerCase()}</td>
                <td className="t-right">{recibe
                  ? <input className="field__input" style={{ width: 90, textAlign: 'right' }} type="number" min="0" max={l.enviada} step="any" value={rec[l.id]} onChange={(e) => setRec((r) => ({ ...r, [l.id]: e.target.value }))} aria-label={`Recibido de ${l.nombre}`} />
                  : l.recibida === null ? '—' : <span className={l.recibida !== l.enviada ? 't-neg' : ''}>{l.recibida}</span>}</td></tr>
            ))}</tbody>
          </table>
        </div>
        {recibe && <label className="field"><span className="field__label">Observación de recepción {difs > 0 && '(obligatoria: hay diferencias)'}</span>
          <input className="field__input" maxLength={300} value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Qué llegó distinto y por qué" /></label>}
        {anula && (
          <div className="acciones-fila acciones-fila--campo">
            <label className="field"><span className="field__label">Motivo para anular el envío</span>
              <input className="field__input" maxLength={300} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Mínimo 5 caracteres" /></label>
            <Boton variant="danger" disabled={trabajando || motivo.trim().length < 5} onClick={() => void hacer(() => api(`/transferencias/${det.id}/anular`, { method: 'POST', body: { motivo } }))}>Anular envío</Boton>
          </div>
        )}
      </div>
    </Dialogo>
  );
}
