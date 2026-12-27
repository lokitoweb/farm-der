import { VerComprobante } from '@/ui/VerComprobante';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { useCatalogos } from '@/core/catalogos';
import { money } from '@/core/format';
import { ComprobanteInput } from '@/modules/almacen/Deudas';
import { Dialogo } from '@/ui/Dialogo';
import { InputNumero } from '@/ui/InputNumero';
import { Boton, Encabezado, Insignia, PilaEsqueleto, Tarjeta, Vacio } from '@/ui/primitives';
import { CampoFecha } from '@/ui/CampoFecha';

const aNumero = (x: string): number | '' => (x === '' ? '' : Number(x));

interface Gasto { codigo: string; concepto: string; fecha: string; monto: number; medio: string; estado: string; usuario: string; comprobanteUrl: string | null;
  tipoGastoNombre: string | null; docTipo: string | null; docSerie: string | null; docNumero: string | null; autorizadoPor: string | null; caja: string; apertura: string | null }
type Caja = 'TURNO' | 'CHICA' | 'GRANDE';
interface Origen { id: Caja; nombre: string; efectivo?: number }

const hoy = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
const nuevo = (caja: Caja | '') => ({ caja, fecha: hoy(), docTipo: '', serie: '', numero: '', tipo: '', glosa: '', monto: '', autorizado: '', medio: '', operacion: '', imagen: null as string | null });

/** Gastos (menú, movilidad, útiles…): salen del turno abierto y entran a su arqueo; Administración también paga desde Cuentas y bancos. */
export function Gastos() {
  const cat = useCatalogos();
  const { puede } = useApp();
  const tipos = cat.tiposGasto;
  // De dónde puede salir: su turno, una caja chica que siga abierta o Cuentas y bancos. null = aún se está leyendo.
  const [origenes, setOrigenes] = useState<Origen[] | null>(null);
  const [anular, setAnular] = useState<{ codigo: string; motivo: string } | null>(null);
  const [lista, setLista] = useState<Gasto[] | null>(null);
  const [cargaError, setCargaError] = useState<string | null>(null);
  const [form, setForm] = useState<ReturnType<typeof nuevo> | null>(null);
  const [aviso, setAviso] = useState<{ tono: 'ok' | 'danger'; texto: string } | null>(null);
  const [guardando, setGuardando] = useState(false);

  const cargar = () => api<Gasto[]>('/pagos-costos').then((l) => { setLista(l.filter((x) => x.tipoGastoNombre)); setCargaError(null); }).catch((e) => setCargaError(e.message));
  useEffect(() => { void cargar(); }, []);
  const abrir = async () => {
    setAviso(null);
    try {
      const [turno, chica] = await Promise.all([
        puede('caja.turno') ? api<{ codigo: string; caja: string; esperado: Record<string, number> } | null>('/caja/turno') : null,
        puede('caja.abrir') ? api<{ abierta: { codigo: string; saldo: number } | null }>('/cajas/chica') : null]);
      const l: Origen[] = [];
      if (turno) l.push({ id: 'TURNO', nombre: `${turno.caja} · turno ${turno.codigo}`, efectivo: turno.esperado.EFECTIVO ?? 0 });
      if (chica?.abierta) l.push({ id: 'CHICA', nombre: `Caja chica ${chica.abierta.codigo}`, efectivo: chica.abierta.saldo });
      if (puede('compras.pagar')) l.push({ id: 'GRANDE', nombre: 'Cuentas y bancos' });
      setOrigenes(l); setForm(nuevo(l[0]?.id ?? ''));
    } catch (e) { setAviso({ tono: 'danger', texto: e instanceof Error ? e.message : 'No se pudieron leer las cajas.' }); }
  };
  const confirmarAnular = async () => {
    if (!anular) return;
    setGuardando(true);
    try {
      await api(`/pagos-costos/${anular.codigo}/anular`, { method: 'POST', body: { motivo: anular.motivo.trim() } });
      setAviso({ tono: 'ok', texto: `Gasto ${anular.codigo} anulado: el dinero volvió a su caja.` });
      setAnular(null);
      await cargar();
    } catch (e) { setAviso({ tono: 'danger', texto: e instanceof Error ? e.message : 'No se pudo anular.' }); }
    finally { setGuardando(false); }
  };

  // Informe QA #02, caso 01: de la caja, efectivo o un medio con n.° de operación (Yape, Plin…); de Cuentas y bancos, cualquiera habilitado para pagos.
  const medios = cat.mediosPago.filter((m) => m.enCompras && !m.esCredito && (form?.caja === 'GRANDE' ? !!m.cuentaCaja : m.cajaChica || m.requiereOperacion));
  const origen = origenes?.find((o) => o.id === form?.caja);

  const medioSel = medios.find((m) => m.codigo === form?.medio);
  const noAlcanza = !!medioSel?.cajaChica && origen?.efectivo !== undefined && Number(form?.monto) > origen.efectivo + 0.005;
  const valido = form && origen && !noAlcanza && form.tipo && form.glosa.trim().length >= 2 && Number(form.monto) > 0 && form.autorizado.trim().length >= 2 && medioSel
    && (!medioSel.requiereOperacion || form.operacion.trim().length >= 3);
  const guardar = async () => {
    if (!form) return;
    setGuardando(true);
    try {
      const r = await api<{ codigo: string }>('/pagos-costos', { method: 'POST', conIdempotencia: true, body: {
        concepto: form.glosa.trim(), fechaOperacion: form.fecha, periodoMes: Number(form.fecha.slice(5, 7)), periodoAnio: Number(form.fecha.slice(0, 4)), monto: Number(form.monto),
        caja: form.caja, medio: form.medio, nroOperacion: form.operacion.trim(), tipoGasto: form.tipo, docTipo: form.docTipo || null, docSerie: form.serie, docNumero: form.numero, autorizadoPor: form.autorizado.trim(), comprobante: form.imagen } });
      setForm(null);
      setAviso({ tono: 'ok', texto: `Gasto ${r.codigo} registrado.` });
      await cargar();
    } catch (e) { setAviso({ tono: 'danger', texto: e instanceof Error ? e.message : 'No se pudo registrar.' }); }
    finally { setGuardando(false); }
  };

  return (
    <>
      <Encabezado titulo="Gastos" descripcion="Menú, movilidad, útiles y otros gastos del día: salen de tu caja y entran a su liquidación."
        acciones={<Boton variant="primary" icono="plus" onClick={() => void abrir()}>Registrar gasto</Boton>} />
      {aviso && <div className={`aviso aviso--${aviso.tono}`} role="status"><span className="aviso__icono">{aviso.tono === 'ok' ? '✓' : '!'}</span><div><p>{aviso.texto}</p></div></div>}

      <Dialogo abierto={form !== null} titulo="Registrar gasto" onCerrar={() => setForm(null)}
        acciones={<><Boton onClick={() => setForm(null)}>Cancelar</Boton><Boton variant="primary" disabled={!valido || guardando} onClick={() => void guardar()}>{guardando ? 'Registrando…' : 'Registrar gasto'}</Boton></>}>
        {form && origenes?.length === 0 && <p className="dialogo__desc">No tienes un turno abierto en esta agencia. {puede('caja.turno') ? <>Ábrelo en <Link to="/caja/turnos">Caja por turno</Link> y vuelve a registrar el gasto.</> : 'Pide que te den acceso a Caja por turno.'}</p>}
        {form && !!origenes?.length && <div className="form form--2col form--dialogo">
          <label className="field field--ancho"><span className="field__label">Sale de</span>
            <select className="field__input" value={form.caja} onChange={(e) => setForm({ ...form, caja: e.target.value as Caja, medio: '', operacion: '' })}>{origenes.map((o) => <option key={o.id} value={o.id}>{o.nombre}{o.efectivo !== undefined ? ` · ${money(o.efectivo)} en efectivo` : ''}</option>)}</select>
            {origen?.id === 'GRANDE' && puede('caja.turno') && !origenes.some((o) => o.id === 'TURNO') && <span className="field__ayuda">Para pagarlo con el efectivo de tu caja, abre antes tu turno en Caja por turno.</span>}</label>
          <label className="field"><span className="field__label">Fecha</span><CampoFecha max={hoy()} value={form.fecha} onChange={(v) => setForm({ ...form, fecha: v })} /></label>
          <label className="field"><span className="field__label">Tipo de gasto</span>
            <select className="field__input" value={form.tipo} onChange={(e) => setForm({ ...form, tipo: e.target.value })}><option value="">Elige</option>{tipos.map((t) => <option key={t.codigo} value={t.codigo}>{t.nombre}</option>)}</select></label>
          <label className="field"><span className="field__label">Documento</span>
            <select className="field__input" value={form.docTipo} onChange={(e) => setForm({ ...form, docTipo: e.target.value })}><option value="">Sin documento</option>{cat.tiposDocumento.map((t) => <option key={t.codigo} value={t.codigo}>{t.nombre}</option>)}</select></label>
          <div className="pago-linea">
            <label className="field"><span className="field__label">Serie</span><input className="field__input" maxLength={10} value={form.serie} onChange={(e) => setForm({ ...form, serie: e.target.value })} /></label>
            <label className="field"><span className="field__label">N.°</span><input className="field__input" maxLength={20} value={form.numero} onChange={(e) => setForm({ ...form, numero: e.target.value })} /></label>
          </div>
          <label className="field field--ancho"><span className="field__label">Glosa</span><input className="field__input" maxLength={120} placeholder="Gasto de menú" value={form.glosa} onChange={(e) => setForm({ ...form, glosa: e.target.value })} /></label>
          <label className="field"><span className="field__label">Monto (S/)</span><InputNumero className="field__input" valor={aNumero(form.monto)} onValor={(n) => { const v = String(n); setForm({ ...form, monto: v }); }} /></label>
          <label className="field"><span className="field__label">Autorizado por</span><input className="field__input" maxLength={80} value={form.autorizado} onChange={(e) => setForm({ ...form, autorizado: e.target.value })} /></label>
          <label className="field"><span className="field__label">Medio de pago</span>
            <select className="field__input" required value={form.medio} onChange={(e) => setForm({ ...form, medio: e.target.value })}><option value="">Elige</option>{medios.map((m) => <option key={m.codigo} value={m.codigo}>{m.nombre}</option>)}</select>
            <span className="field__ayuda">{!medioSel ? 'Con qué se pagó' : noAlcanza ? <b className="t-neg">No alcanza: hay {money(origen?.efectivo ?? 0)} en efectivo</b> : form.caja === 'GRANDE' ? 'Sale de la cuenta de ese medio' : medioSel.cajaChica ? 'Sale del efectivo de la caja' : 'Sale de su cuenta; no descuenta el efectivo de la caja'}</span></label>
          {medioSel?.requiereOperacion && <label className="field"><span className="field__label">N.° de operación</span>
            <input className="field__input" maxLength={60} value={form.operacion} onChange={(e) => setForm({ ...form, operacion: e.target.value })} /></label>}
          <ComprobanteInput valor={form.imagen} onChange={(imagen) => setForm({ ...form, imagen })} onError={(t) => setAviso({ tono: 'danger', texto: t })} />
        </div>}
      </Dialogo>

      <Dialogo abierto={anular !== null} titulo={`Anular ${anular?.codigo ?? ''}`} descripcion="El gasto no se borra: queda anulado con su motivo y el dinero vuelve a la caja de donde salió." onCerrar={() => setAnular(null)}
        acciones={<><Boton onClick={() => setAnular(null)}>Volver</Boton><Boton variant="danger" disabled={!anular || anular.motivo.trim().length < 5 || guardando} onClick={() => void confirmarAnular()}>Anular gasto</Boton></>}>
        {anular && <label className="field"><span className="field__label">Motivo</span><input className="field__input" autoFocus maxLength={300} value={anular.motivo} onChange={(e) => setAnular({ ...anular, motivo: e.target.value })} /></label>}
      </Dialogo>

      <Tarjeta padding="none">
        {cargaError ? <Vacio titulo="No se pudo cargar" detalle={cargaError} onReintentar={() => void cargar()} />
          : lista === null ? <PilaEsqueleto lineas={4} />
          : lista.length === 0 ? <Vacio titulo="Aún no hay gastos registrados" icono="wallet" /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Código</th><th>Fecha</th><th>Documento</th><th>Tipo</th><th>Glosa</th><th>Salió de</th><th>Autorizó</th><th className="t-right">Monto</th><th>Estado</th>{puede('compras.pagar') && <th />}</tr></thead>
              <tbody>{lista.map((g) => <tr key={g.codigo}><td className="celda-fecha">{g.codigo}{g.comprobanteUrl && <div><VerComprobante url={g.comprobanteUrl} texto="Ver imagen" titulo={`Gasto ${g.codigo}`} /></div>}</td>
                <td>{g.fecha.split('-').reverse().join('/')}</td><td>{[g.docTipo, g.docSerie, g.docNumero].filter(Boolean).join(' ') || '—'}</td><td>{g.tipoGastoNombre}</td><td>{g.concepto}</td><td>{g.caja === 'GRANDE' ? 'Cuentas y bancos' : g.apertura}</td><td>{g.autorizadoPor}</td>
                <td className="t-right"><strong>{money(g.monto)}</strong></td><td><Insignia tono={g.estado === 'VIGENTE' ? 'ok' : 'danger'} punto>{g.estado === 'VIGENTE' ? 'Vigente' : 'Anulado'}</Insignia></td>
                {puede('compras.pagar') && <td>{g.estado === 'VIGENTE' && <Boton size="sm" onClick={() => { setAviso(null); setAnular({ codigo: g.codigo, motivo: '' }); }}>Anular</Boton>}</td>}</tr>)}</tbody>
            </table></div>
          )}
      </Tarjeta>
    </>
  );
}
