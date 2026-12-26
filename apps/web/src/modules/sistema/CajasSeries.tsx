import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { Boton, Insignia, Segmentado, TablaEsqueleto } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';

interface Caja { id: string; nombre: string; seriesPropias: boolean; estado: 'ACTIVA' | 'INACTIVA'; abiertaPor: string | null }
interface Serie { cajaId: string | null; tipo: string; serie: string; proximo: number; emitido: number }
const DE_AGENCIA = 'agencia';
const NOMBRE: Record<string, string> = { BOLETA: 'Boleta', FACTURA: 'Factura', NC_BOLETA: 'Nota de crédito (boletas)', NC_FACTURA: 'Nota de crédito (facturas)', NOTA_PEDIDO: 'Nota de pedido', CORTESIA: 'Cortesía' };

/**
 * Puntos de atención (cajas) de una agencia y la numeración de sus comprobantes. Todas las cajas comparten la serie de la
 * agencia, salvo las que se marcan con series propias. El próximo número se edita para seguir la numeración de otro sistema.
 */
export function CajasSeries({ agencia, onCerrar }: { agencia: { id: string; nombre: string }; onCerrar: () => void }) {
  const [cajas, setCajas] = useState<Caja[] | null>(null);
  const [series, setSeries] = useState<Serie[]>([]);
  const [edicion, setEdicion] = useState<Record<string, { serie: string; proximo: string }>>({});
  const [vista, setVista] = useState(DE_AGENCIA);
  const [nombre, setNombre] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const cargar = async () => {
    const r = await api<{ cajas: Caja[]; series: Serie[] }>(`/agencias/${agencia.id}/cajas`);
    setCajas(r.cajas); setSeries(r.series);
  };
  useEffect(() => { cargar().catch((e: Error) => setError(e.message)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [agencia.id]);
  const hacer = async (fn: () => Promise<unknown>, ok: string) => {
    setOcupado(true); setError(null); setAviso(null);
    try { await fn(); await cargar(); setAviso(ok); return true; }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); return false; }
    finally { setOcupado(false); }
  };
  const cambiarCaja = (c: Caja, d: Partial<Pick<Caja, 'nombre' | 'seriesPropias' | 'estado'>>, ok: string) => hacer(() => api(`/cajas/${c.id}`, { method: 'PATCH', body: d }), ok);

  const conSeries = (cajas ?? []).filter((c) => c.seriesPropias);
  const actual = conSeries.some((c) => c.id === vista) ? vista : DE_AGENCIA;
  const cajaId = actual === DE_AGENCIA ? null : actual;
  const visibles = series.filter((s) => s.cajaId === cajaId);
  const de = (s: Serie) => edicion[s.tipo] ?? { serie: s.serie, proximo: String(s.proximo) };
  const cambiadas = visibles.filter((s) => de(s).serie !== s.serie || de(s).proximo !== String(s.proximo));
  const elegir = (v: string) => { setVista(v); setEdicion({}); setError(null); setAviso(null); };
  const guardar = async () => {
    const ok = await hacer(() => api(`/agencias/${agencia.id}/series`, { method: 'PUT', body: { cajaId, series: cambiadas.map((s) => ({ tipo: s.tipo, serie: de(s).serie, proximo: Number(de(s).proximo) })) } }), 'Series guardadas.');
    if (ok) setEdicion({});
  };

  return (
    <Dialogo abierto titulo={`Cajas y series · ${agencia.nombre}`} descripcion="Puntos de atención de la agencia y con qué serie y número emite cada uno." onCerrar={onCerrar}
      acciones={<><Boton onClick={onCerrar}>Cerrar</Boton><Boton variant="primary" icono="check" disabled={ocupado || !cambiadas.length} onClick={() => void guardar()}>Guardar series</Boton></>}>
      <div className="cajas-series">
        {cajas === null ? (!error && <TablaEsqueleto filas={4} columnas={4} />) : <>
          <section>
            <h4>Cajas</h4>
            <div className="table-wrap"><table className="table table--compacta">
              <thead><tr><th>Caja</th><th>Emite con</th><th>Turno</th><th>Estado</th></tr></thead>
              <tbody>{cajas.map((c) => (
                <tr key={c.id}>
                  <td><input className="field__input" aria-label="Nombre de la caja" key={c.nombre} defaultValue={c.nombre} maxLength={40} disabled={ocupado}
                    onBlur={(e) => { const n = e.target.value.trim(); if (n.length < 2) e.target.value = c.nombre; else if (n !== c.nombre) void cambiarCaja(c, { nombre: n }, 'Nombre guardado.'); }} /></td>
                  <td><select className="field__input" aria-label={`Serie de ${c.nombre}`} value={c.seriesPropias ? 'propia' : DE_AGENCIA} disabled={ocupado}
                    onChange={(e) => { const propias = e.target.value === 'propia'; void cambiarCaja(c, { seriesPropias: propias }, propias ? `${c.nombre} ya tiene sus propias series: revisa la numeración.` : `${c.nombre} emite con la serie de la agencia.`).then((ok) => { if (ok) { setVista(propias ? c.id : DE_AGENCIA); setEdicion({}); } }); }}>
                    <option value={DE_AGENCIA}>Serie de la agencia</option><option value="propia">Serie propia</option></select></td>
                  <td>{c.abiertaPor ? <Insignia tono="info" punto>{c.abiertaPor}</Insignia> : <span className="t-muted">Libre</span>}</td>
                  <td><select className="field__input" aria-label={`Estado de ${c.nombre}`} value={c.estado} disabled={ocupado}
                    onChange={(e) => void cambiarCaja(c, { estado: e.target.value as Caja['estado'] }, 'Estado guardado.')}>
                    <option value="ACTIVA">Activa</option><option value="INACTIVA">Inactiva</option></select></td>
                </tr>))}</tbody>
            </table></div>
            <form className="cajas-series__nueva" onSubmit={(e) => { e.preventDefault(); if (nombre.trim().length >= 2 && !ocupado) void hacer(() => api(`/agencias/${agencia.id}/cajas`, { method: 'POST', body: { nombre } }), 'Caja agregada.').then((ok) => { if (ok) setNombre(''); }); }}>
              <input className="field__input" aria-label="Nombre de la caja nueva" placeholder="Caja 2, Mostrador, Laboratorio…" maxLength={40} value={nombre} onChange={(e) => setNombre(e.target.value)} />
              <Boton type="submit" icono="plus" disabled={ocupado || nombre.trim().length < 2}>Agregar caja</Boton>
            </form>
          </section>
          <section>
            <h4>Series y numeración</h4>
            {conSeries.length > 0 && <Segmentado valor={actual} onChange={elegir} opciones={[{ id: DE_AGENCIA, etiqueta: 'De la agencia' }, ...conSeries.map((c) => ({ id: c.id, etiqueta: c.nombre }))]} />}
            <div className="table-wrap"><table className="table table--compacta">
              <thead><tr><th>Comprobante</th><th>Serie</th><th>Próximo número</th><th className="t-right">Último emitido</th></tr></thead>
              <tbody>{visibles.map((s) => (
                <tr key={s.tipo}>
                  <td>{NOMBRE[s.tipo] ?? s.tipo}</td>
                  <td><input className="field__input mono" aria-label={`Serie de ${NOMBRE[s.tipo] ?? s.tipo}`} maxLength={4} value={de(s).serie} disabled={ocupado}
                    onChange={(e) => setEdicion({ ...edicion, [s.tipo]: { ...de(s), serie: e.target.value.toUpperCase() } })} /></td>
                  <td><input className="field__input" aria-label={`Próximo número de ${NOMBRE[s.tipo] ?? s.tipo}`} inputMode="numeric" maxLength={8} value={de(s).proximo} disabled={ocupado}
                    onChange={(e) => setEdicion({ ...edicion, [s.tipo]: { ...de(s), proximo: e.target.value.replace(/\D/g, '') } })} /></td>
                  <td className="t-right">{s.emitido ? `${s.serie}-${s.emitido}` : <span className="t-muted">Ninguno</span>}</td>
                </tr>))}</tbody>
            </table></div>
            <p className="field__ayuda">Si vienes de otro sistema con la misma serie, escribe el número que sigue al último que emitiste allá. Un número ya emitido no se repite.</p>
          </section>
        </>}
        {error && <p className="form__error" role="alert">{error}</p>}
        {aviso && <p className="cajas-series__ok" role="status">{aviso}</p>}
      </div>
    </Dialogo>
  );
}
