import { useEffect, useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Insignia, Segmentado, TablaEsqueleto } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';

interface Caja { id: string; nombre: string; seriesPropias: boolean; estado: 'ACTIVA' | 'INACTIVA'; abiertaPor: string | null }
interface Serie { cajaId: string | null; tipo: string; serie: string; proximo: number; emitido: number }
/** auto: sigue al último emitido (o empieza en 1); si no, empieza en el número escrito. */
interface Edicion { serie: string; auto: boolean; proximo: string }
const DE_AGENCIA = 'agencia';
const NOMBRE: Record<string, string> = { BOLETA: 'Boleta', FACTURA: 'Factura', NC_BOLETA: 'Nota de crédito (boletas)', NC_FACTURA: 'Nota de crédito (facturas)', NOTA_PEDIDO: 'Nota de pedido', CORTESIA: 'Cortesía' };

/**
 * Puntos de atención (cajas) de una agencia y la numeración de sus comprobantes. Cada caja nueva nace con su propia serie; también
 * puede compartir la de la agencia. La numeración es automática o empieza en el número que se indique (para seguir la de otro sistema).
 */
export function CajasSeries({ agencia, onCerrar }: { agencia: { id: string; nombre: string }; onCerrar: () => void }) {
  const { puede } = useApp();
  const [cajas, setCajas] = useState<Caja[] | null>(null);
  const [maximo, setMaximo] = useState(3);
  const [series, setSeries] = useState<Serie[]>([]);
  const [edicion, setEdicion] = useState<Record<string, Edicion>>({});
  const [vista, setVista] = useState(DE_AGENCIA);
  const [nombre, setNombre] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const cargar = async () => {
    const r = await api<{ maximo: number; cajas: Caja[]; series: Serie[] }>(`/agencias/${agencia.id}/cajas`);
    setMaximo(r.maximo); setCajas(r.cajas); setSeries(r.series);
  };
  useEffect(() => { cargar().catch((e: Error) => setError(e.message)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [agencia.id]);
  const hacer = async (fn: () => Promise<unknown>, ok: string) => {
    setOcupado(true); setError(null); setAviso(null);
    try { await fn(); await cargar(); setAviso(ok); return true; }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); return false; }
    finally { setOcupado(false); }
  };
  const cambiarCaja = (c: Caja, d: Partial<Pick<Caja, 'nombre' | 'seriesPropias' | 'estado'>>, ok: string) => hacer(() => api(`/cajas/${c.id}`, { method: 'PATCH', body: d }), ok);

  const activas = (cajas ?? []).filter((c) => c.estado === 'ACTIVA').length;
  const lleno = activas >= maximo;
  const boleta = (cajaId: string | null) => { const s = series.find((x) => x.cajaId === cajaId && x.tipo === 'BOLETA')?.serie; return s ? ` · ${s}` : ''; };
  const comparten = (cajas ?? []).filter((c) => !c.seriesPropias && c.estado === 'ACTIVA').map((c) => c.nombre).join(', ');
  const conSeries = (cajas ?? []).filter((c) => c.seriesPropias);
  const actual = conSeries.some((c) => c.id === vista) ? vista : DE_AGENCIA;
  const cajaId = actual === DE_AGENCIA ? null : actual;
  const visibles = series.filter((s) => s.cajaId === cajaId);
  const guardada = (s: Serie): Edicion => ({ serie: s.serie, auto: s.proximo === s.emitido + 1, proximo: String(s.proximo) });
  const de = (s: Serie) => edicion[s.tipo] ?? guardada(s);
  const editar = (s: Serie, d: Partial<Edicion>) => setEdicion({ ...edicion, [s.tipo]: { ...de(s), ...d } });
  const cambiadas = visibles.filter((s) => { const a = de(s), b = guardada(s); return a.serie !== b.serie || a.auto !== b.auto || (!a.auto && a.proximo !== b.proximo); });
  const elegir = (v: string) => { setVista(v); setEdicion({}); setError(null); setAviso(null); };
  const guardar = async () => {
    const ok = await hacer(() => api(`/agencias/${agencia.id}/series`, { method: 'PUT', body: { cajaId, series: cambiadas.map((s) => ({ tipo: s.tipo, serie: de(s).serie, proximo: de(s).auto ? null : Number(de(s).proximo) })) } }), 'Series guardadas.');
    if (ok) setEdicion({});
  };

  return (
    <Dialogo abierto titulo={`Cajas y series · ${agencia.nombre}`} descripcion="Puntos de atención de la agencia y con qué serie y número emite cada uno." onCerrar={onCerrar}
      acciones={<><Boton onClick={onCerrar}>Cerrar</Boton><Boton variant="primary" icono="check" disabled={ocupado || !cambiadas.length} onClick={() => void guardar()}>Guardar series</Boton></>}>
      <div className="cajas-series">
        {cajas === null ? (!error && <TablaEsqueleto filas={4} columnas={4} />) : <>
          <section>
            <div className="cajas-series__cab"><h4>Cajas</h4><span>{activas} de {maximo} activas</span>
              {puede('cajas.limite') && puede('parametros.gestionar') && <label>Máximo por agencia
                <input className="field__input" type="number" min={1} max={50} key={maximo} defaultValue={maximo} disabled={ocupado}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                  onBlur={(e) => { const v = e.target.value; if (v === '') e.target.value = String(maximo); else if (Number(v) !== maximo) void hacer(() => api('/parametros/cajas_por_agencia', { method: 'PATCH', body: { valor: v } }), `Cada agencia puede tener hasta ${v} cajas activas.`); }} /></label>}
            </div>
            <div className="table-wrap"><table className="table table--compacta">
              <thead><tr><th>Caja</th><th>Emite con</th><th>Turno</th><th>Estado</th></tr></thead>
              <tbody>{cajas.map((c) => (
                <tr key={c.id}>
                  <td><input className="field__input" aria-label="Nombre de la caja" key={c.nombre} defaultValue={c.nombre} maxLength={40} disabled={ocupado}
                    onBlur={(e) => { const n = e.target.value.trim(); if (n.length < 2) e.target.value = c.nombre; else if (n !== c.nombre) void cambiarCaja(c, { nombre: n }, 'Nombre guardado.'); }} /></td>
                  <td><select className="field__input" aria-label={`Serie de ${c.nombre}`} value={c.seriesPropias ? 'propia' : DE_AGENCIA} disabled={ocupado}
                    onChange={(e) => { const propias = e.target.value === 'propia'; void cambiarCaja(c, { seriesPropias: propias }, propias ? `${c.nombre} ya tiene sus propias series: revisa la numeración.` : `${c.nombre} emite con la serie de la agencia.`).then((ok) => { if (ok) { setVista(propias ? c.id : DE_AGENCIA); setEdicion({}); } }); }}>
                    <option value="propia">Serie propia{boleta(c.id)}</option><option value={DE_AGENCIA}>Serie de la agencia{boleta(null)}</option></select></td>
                  <td>{c.abiertaPor ? <Insignia tono="info" punto>{c.abiertaPor}</Insignia> : <span className="t-muted">Libre</span>}</td>
                  <td><select className="field__input" aria-label={`Estado de ${c.nombre}`} value={c.estado} disabled={ocupado}
                    onChange={(e) => void cambiarCaja(c, { estado: e.target.value as Caja['estado'] }, 'Estado guardado.')}>
                    <option value="ACTIVA" disabled={c.estado === 'INACTIVA' && lleno}>Activa</option><option value="INACTIVA">Inactiva</option></select></td>
                </tr>))}</tbody>
            </table></div>
            <form className="cajas-series__nueva" onSubmit={(e) => { e.preventDefault(); if (nombre.trim().length < 2 || ocupado || lleno) return; let nueva = '';
              void hacer(async () => { nueva = (await api<{ id: string }>(`/agencias/${agencia.id}/cajas`, { method: 'POST', body: { nombre } })).id; }, `${nombre.trim()} agregada con su propia serie, que empieza en 1. Cámbiala aquí si vienes de otro sistema.`).then((ok) => { if (ok) { setNombre(''); setVista(nueva); setEdicion({}); } }); }}>
              <input className="field__input" aria-label="Nombre de la caja nueva" placeholder={lleno ? `Límite: ${maximo} activas` : 'Caja 2, Mostrador…'} maxLength={40} disabled={lleno} value={nombre} onChange={(e) => setNombre(e.target.value)} />
              <Boton type="submit" icono="plus" disabled={ocupado || lleno || nombre.trim().length < 2}>Agregar caja</Boton>
            </form>
          </section>
          <section>
            <h4>Series y numeración</h4>
            {conSeries.length > 0 && <Segmentado valor={actual} onChange={elegir} opciones={[{ id: DE_AGENCIA, etiqueta: comparten ? `De la agencia · ${comparten}` : 'De la agencia' }, ...conSeries.map((c) => ({ id: c.id, etiqueta: c.nombre }))]} />}
            <div className="table-wrap"><table className="table table--compacta">
              <thead><tr><th>Comprobante</th><th>Serie</th><th>Numeración</th><th>Próximo número</th><th className="t-right">Último emitido</th></tr></thead>
              <tbody>{visibles.map((s) => (
                <tr key={s.tipo}>
                  <td>{NOMBRE[s.tipo] ?? s.tipo}</td>
                  <td><input className="field__input mono" aria-label={`Serie de ${NOMBRE[s.tipo] ?? s.tipo}`} maxLength={4} value={de(s).serie} disabled={ocupado}
                    onChange={(e) => editar(s, { serie: e.target.value.toUpperCase() })} /></td>
                  <td><select className="field__input" aria-label={`Numeración de ${NOMBRE[s.tipo] ?? s.tipo}`} value={de(s).auto ? 'auto' : 'manual'} disabled={ocupado}
                    onChange={(e) => editar(s, { auto: e.target.value === 'auto' })}>
                    <option value="auto">Automática</option><option value="manual">Empieza en…</option></select></td>
                  <td><input className="field__input" aria-label={`Próximo número de ${NOMBRE[s.tipo] ?? s.tipo}`} inputMode="numeric" maxLength={8} disabled={ocupado || de(s).auto}
                    value={!de(s).auto ? de(s).proximo : de(s).serie === s.serie ? String(s.emitido + 1) : ''} placeholder="Al guardar"
                    onChange={(e) => editar(s, { proximo: e.target.value.replace(/\D/g, '') })} /></td>
                  <td className="t-right">{s.emitido ? `${s.serie}-${s.emitido}` : <span className="t-muted">Ninguno</span>}</td>
                </tr>))}</tbody>
            </table></div>
            <p className="field__ayuda">Automática: empieza en 1 y sigue sola. «Empieza en…»: escribe el número que sigue al último que emitiste en otro sistema. Un número ya emitido nunca se repite.</p>
          </section>
        </>}
        {error && <p className="form__error" role="alert">{error}</p>}
        {aviso && <p className="cajas-series__ok" role="status">{aviso}</p>}
      </div>
    </Dialogo>
  );
}
