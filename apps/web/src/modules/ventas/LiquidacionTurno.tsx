import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { money } from '@/core/format';
import { imprimirSolo } from '@/core/exportar';
import { Dialogo } from '@/ui/Dialogo';
import { Boton, BrandMark, Insignia, PilaEsqueleto } from '@/ui/primitives';

interface Detalle {
  id: string; codigo: string; estado: string; cajero: string; agencia: string; direccion: string; caja: string; abiertoEn: string; cerradoEn: string | null; montoInicial: number;
  ventasPorMedio: Array<{ medio: string; monto: number }>; porTipo: Array<{ tipo: string; cantidad: number; total: number; gratuita: number }>;
  movimientos: Array<{ tipo: string; monto: number; concepto: string; creado_en: string; aCajaGrande: boolean }>;
  devoluciones: Array<{ comprobante: string; cliente: string; motivo: string; medios: string; monto: number; nota: string | null }>;
  cuadre: Array<{ medio: string; esperado: number; contado: number | null; diferencia: number | null }>; diferencia: number | null; observacion: string;
  comprobantes: Array<{ id: string; tipo: string; comprobante: string; cliente: string; medios: string; total: number; anulado: boolean }>;
  enCajaGrande: boolean; cajaGrande: Array<{ codigo: string; cuenta: string; medio: string; monto: number }>; impresiones: number; firmas: string[];
}
const TIPO: Record<string, [string, string]> = { NOTA_PEDIDO: ['Nota de pedido', 'Notas de pedido'], BOLETA: ['Boleta', 'Boletas'], FACTURA: ['Factura', 'Facturas'], CORTESIA: ['Cortesía', 'Cortesías'] };
const fechaHora = (x: string) => new Date(x).toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' }); // con año: es un documento
const suma = (l: number[]) => Math.round(l.reduce((s, x) => s + x, 0) * 100) / 100;

function Bloque({ titulo, filas, total, vacio }: { titulo: string; filas: Array<[string, string]>; total?: number; vacio: string }) {
  return (
    <table className="table table--compacta liqt__bloque">
      <thead><tr><th>{titulo}</th><th className="t-right">Monto</th></tr></thead>
      <tbody>{filas.length ? filas.map(([a, b], i) => <tr key={i}><td>{a}</td><td className="t-right">{b}</td></tr>) : <tr><td colSpan={2} className="t-muted">{vacio}</td></tr>}</tbody>
      {total !== undefined && filas.length > 0 && <tfoot><tr><td><b>Total</b></td><td className="t-right"><b>{money(total)}</b></td></tr></tfoot>}
    </table>
  );
}

/** Liquidación de un turno (informe del 26/12/2026): se consulta en pantalla y se imprime en A4 o ticket para firmar. */
export function LiquidacionTurno({ id, onCerrar, onReabierto }: { id: string; onCerrar: () => void; onReabierto: () => void }) {
  const { puede, dataset } = useApp();
  const n = dataset.negocio;
  const [d, setD] = useState<Detalle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [papel, setPapel] = useState<{ ancho: 'A4' | '80mm'; copia: boolean; numero: number; usuario: string } | null>(null);
  const [motivo, setMotivo] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => { api<Detalle>(`/caja/turnos/${id}`).then(setD).catch((e: Error) => setError(e.message)); }, [id]);

  const hacer = async (fn: () => Promise<void>) => { setOcupado(true); setError(null); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar.'); } finally { setOcupado(false); } };
  const imprimir = (ancho: 'A4' | '80mm') => hacer(async () => {
    const r = await api<{ numero: number; copia: boolean; usuario: string }>(`/caja/turnos/${id}/imprimir`, { method: 'POST', body: {} });
    flushSync(() => setPapel({ ...r, ancho }));
    const hoja = document.createElement('style');
    hoja.textContent = ancho === 'A4' ? '@page{size:A4;margin:12mm}' : '@page{size:80mm 297mm;margin:3mm}';
    document.head.append(hoja);
    window.addEventListener('afterprint', () => hoja.remove(), { once: true });
    imprimirSolo('liquidacion-turno', `Liquidacion-${d!.codigo}${r.copia ? '-COPIA' : ''}`);
  });
  const reabrir = () => hacer(async () => { await api(`/caja/turnos/${id}/reabrir`, { method: 'POST', body: { motivo } }); onReabierto(); });

  const cerrado = d?.estado === 'CERRADO';
  const ventas = suma((d?.ventasPorMedio ?? []).map((x) => x.monto)), devuelto = suma((d?.devoluciones ?? []).map((x) => x.monto));
  const mov = (t: string) => suma((d?.movimientos ?? []).filter((m) => m.tipo === t).map((m) => m.monto));
  return (
    <Dialogo abierto titulo={`Liquidación ${d?.codigo ?? ''}`} onCerrar={onCerrar}
      acciones={motivo !== null ? <><Boton onClick={() => setMotivo(null)}>Volver</Boton><Boton variant="danger" disabled={ocupado || motivo.trim().length < 5} onClick={() => void reabrir()}>Reabrir turno</Boton></> : <>
        {cerrado && puede('caja.turnos.reabrir') && <Boton icono="sync" onClick={() => setMotivo('')}>Reabrir turno</Boton>}
        {cerrado && <Boton icono="report" disabled={ocupado} onClick={() => void imprimir('80mm')}>Ticket 80 mm</Boton>}
        {cerrado && <Boton variant="primary" icono="report" disabled={ocupado} onClick={() => void imprimir('A4')}>Imprimir para firmar</Boton>}
        {!cerrado && <Boton variant="primary" onClick={onCerrar}>Cerrar</Boton>}</>}>
      {error && <p className="form__error" role="alert">{error}</p>}
      {motivo !== null && d ? (
        <div className="form form--dialogo">
          <p>El turno vuelve a {d.cajero} para corregirlo y cerrarlo de nuevo.{d.enCajaGrande && ' Sus ingresos en Caja grande quedan anulados con este motivo.'}</p>
          <label className="field"><span className="field__label">Motivo</span>
            <input className="field__input" autoFocus maxLength={250} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Mínimo 5 caracteres" /></label>
        </div>
      ) : !d ? !error && <PilaEsqueleto /> : (
        <div id="liquidacion-turno" className={`edc liqt ${papel?.ancho === '80mm' ? 'liqt--80' : ''}`}>
          <header className="edc__membrete">
            <div className="liqt__logo solo-papel"><BrandMark size="md" /></div>
            <div><strong className="edc__empresa">{n.nombre}</strong>{n.ruc && <span>RUC {n.ruc}</span>}<span>{d.agencia}{d.direccion ? ` · ${d.direccion}` : ''}</span></div>
            <div className="edc__doc"><span className="edc__etiqueta">Liquidación de turno</span><b>{d.codigo}</b>
              {papel?.copia && <strong className="liqt__copia">COPIA</strong>}
              {!cerrado && <Insignia tono="info" punto>Turno abierto</Insignia>}</div>
          </header>
          <dl className="liq__datos liqt__datos">
            {[['Caja', d.caja], ['Cajero', d.cajero], ['Apertura', fechaHora(d.abiertoEn)], ['Cierre', d.cerradoEn ? fechaHora(d.cerradoEn) : '—'], ['Monto inicial', money(d.montoInicial)],
              ['En Caja grande', !cerrado ? 'Al cerrar' : d.enCajaGrande ? 'Sí' : 'No, por ingresar']].map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
          <table className="table table--compacta">
            <thead><tr><th>Cuadre</th><th className="t-right">Esperado</th><th className="t-right">Contado</th><th className="t-right">Diferencia</th></tr></thead>
            <tbody>{d.cuadre.map((x) => <tr key={x.medio}><td>{x.medio}</td><td className="t-right">{money(x.esperado)}</td><td className="t-right">{x.contado === null ? '—' : money(x.contado)}</td>
              <td className={`t-right ${x.diferencia && Math.abs(x.diferencia) > 0.005 ? 't-neg' : ''}`}>{x.diferencia === null ? '—' : money(x.diferencia)}</td></tr>)}</tbody>
            <tfoot><tr><td><b>Total</b></td><td className="t-right"><b>{money(suma(d.cuadre.map((x) => x.esperado)))}</b></td><td className="t-right"><b>{cerrado ? money(suma(d.cuadre.map((x) => x.contado ?? 0))) : '—'}</b></td>
              <td className="t-right"><b>{d.diferencia === null ? '—' : Math.abs(d.diferencia) < 0.005 ? 'Cuadró' : `${d.diferencia < 0 ? 'Faltante' : 'Sobrante'} ${money(Math.abs(d.diferencia))}`}</b></td></tr></tfoot>
          </table>
          <p className="edc__nota liqt__cuenta">Esperado = inicial {money(d.montoInicial)} + ventas {money(ventas)} + ingresos {money(mov('INGRESO'))} − egresos {money(mov('EGRESO'))} − devoluciones {money(devuelto)}</p>
          <div className="liqt__par">
            <Bloque titulo="Ventas por medio de pago" vacio="Sin ventas" total={ventas} filas={d.ventasPorMedio.map((x) => [x.medio, money(x.monto)])} />
            <Bloque titulo="Ventas por comprobante" vacio="Sin ventas" total={suma(d.porTipo.map((x) => x.total))}
              filas={d.porTipo.map((x) => [`${x.cantidad} ${(TIPO[x.tipo] ?? [x.tipo, x.tipo])[x.cantidad === 1 ? 0 : 1]}`, x.tipo === 'CORTESIA' ? `valor ${money(x.gratuita)}` : money(x.total)])} />
            <Bloque titulo="Ingresos y egresos" vacio="Sin movimientos" filas={d.movimientos.map((m) => [`${m.concepto}${m.aCajaGrande ? ' (a Caja grande)' : ''}`, `${m.tipo === 'EGRESO' ? '−' : '+'}${money(m.monto)}`])} />
            <Bloque titulo="Anulaciones y devoluciones" vacio="Ninguna" filas={d.devoluciones.map((x) => [`${x.comprobante}${x.nota ? ` · nota ${x.nota}` : ''} · ${x.cliente}${x.motivo ? ` · ${x.motivo}` : ''}`, `−${money(x.monto)}`])} />
            {d.cajaGrande.length > 0 && <Bloque titulo="Ingresó a Caja grande" vacio="" total={suma(d.cajaGrande.map((x) => x.monto))} filas={d.cajaGrande.map((x) => [`${x.medio} → ${x.cuenta} (${x.codigo})`, money(x.monto)])} />}
          </div>
          {d.observacion && <p className="liqt__obs"><b>Observación:</b> {d.observacion}</p>}
          <div className="liq__firmas liqt__firmas solo-papel">
            {/* Quiénes firman se elige en Parámetros; el primero es quien cerró la caja. */}
            {d.firmas.map((cargo, i) => <div key={i}><span />{i === 0 ? d.cajero : 'Nombre: __________________'}<small>{cargo}<br />Fecha: ____ / ____ / ______</small></div>)}
          </div>
          {papel && <p className="edc__nota solo-papel">{d.codigo} · Emitido por {papel.usuario} el {fechaHora(new Date().toISOString())} · Impresión n.º {papel.numero}</p>}
          <div className="liqt__anexo">
            <table className="table table--compacta">
              <thead><tr><th>Comprobantes del turno ({d.comprobantes.length})</th><th>Cliente</th><th>Pago</th><th className="t-right">Total</th></tr></thead>
              <tbody>{d.comprobantes.length ? d.comprobantes.map((c) => <tr key={c.id} className={c.anulado ? 'is-anulado' : ''}><td><span className="mono">{c.comprobante}</span> · {(TIPO[c.tipo] ?? [c.tipo])[0]}{c.anulado ? ' · anulada' : ''}</td><td>{c.cliente}</td><td>{c.medios || '—'}</td><td className="t-right">{money(c.total)}</td></tr>)
                : <tr><td colSpan={4} className="t-muted">Sin comprobantes</td></tr>}</tbody>
            </table>
          </div>
        </div>
      )}
    </Dialogo>
  );
}
