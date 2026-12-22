import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Buscador, Encabezado, Insignia, Segmentado, Tarjeta, TablaEsqueleto, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';
import { fechaHora, money } from '@/core/format';
import { enviarWhatsapp } from '@/modules/atencion/comun';
import { CSS_ETIQUETA, htmlEtiqueta, imprimirEtiquetas, type DatosEtiqueta } from './Etiqueta';

type Estado = 'PENDIENTE' | 'EN_PREPARACION' | 'PREPARADA' | 'VERIFICADA' | 'RECHAZADA' | 'ENTREGADA' | 'ANULADA';
interface Fila { id: string; codigo: string; numero: string; tipo: 'DEMANDA' | 'ANTICIPADA'; estado: Estado; cantidadTotal: string; unidad: string; unidades: number;
  fechaVencimiento: string | null; creadoEn: string; formula: string; formulaCodigo: string; version: number; paciente: string | null; receta: string | null; agencia: string; preparador: string | null; qf: string | null }
interface Consumo { id: number; insumoId: string; insumo: string; modo: string; esActivo: boolean; porcentaje: number | null; teorica: number; real: number | null; unidad: string; costoUnitario?: number | null; lotes: Array<{ lote: string; venceEn: string | null; cantidad: number }> }
export interface Detalle { id: string; codigo: string; numero: string; tipo: string; estado: Estado; cantidadTotal: number; unidad: string; unidades: number; indicaciones: string; lote: string | null;
  fechaElaboracion: string | null; fechaVencimiento: string | null; checklist: Record<string, unknown>; observacionCalidad: string; verificadoEn: string | null; motivoAnulacion: string;
  costoInsumos?: number; costoManoObra?: number; costoTotal?: number; formula: string; formulaCodigo: string; version: number; formaFarmaceutica: string; instrucciones: string;
  vigenciaMeses: number; paciente: string | null; pacienteId: string | null; receta: string | null; agencia: string; preparador: string | null; qf: string | null; aprobadaPor: string | null; creadoPor: string; deMiAgencia: boolean;
  precio?: number | null; magistral?: boolean;
  consumo: Consumo[]; impresiones: Array<{ copias: number; motivo: string; impresoEn: string; usuario: string }> }

export const ESTADO_PREP: Record<Estado, { tono: 'neutral' | 'info' | 'warn' | 'ok' | 'danger'; texto: string }> = {
  PENDIENTE: { tono: 'neutral', texto: 'Pendiente' }, EN_PREPARACION: { tono: 'info', texto: 'En preparación' }, PREPARADA: { tono: 'warn', texto: 'Por aprobar' },
  VERIFICADA: { tono: 'ok', texto: 'Aprobada' }, RECHAZADA: { tono: 'danger', texto: 'Rechazada' }, ENTREGADA: { tono: 'ok', texto: 'Entregada' }, ANULADA: { tono: 'danger', texto: 'Anulada' },
};
const CHECKLIST: Array<[string, string]> = [['aspecto', 'Aspecto'], ['color', 'Color'], ['olor', 'Olor'], ['homogeneidad', 'Homogeneidad'], ['envase', 'Envase y cierre'], ['rotulado', 'Datos del rótulo']];
const dia = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');
const n4 = (v: number) => v.toLocaleString('es-PE', { maximumFractionDigits: 4 });

/** Bandeja de preparaciones de la agencia: preparar → registrar consumo → verificación del Q.F. → etiqueta. */
export function Preparaciones() {
  const { dataset, puede } = useApp();
  const [params, setParams] = useSearchParams();
  const [filtro, setFiltro] = useState<'' | Estado>('');
  const [q, setQ] = useState('');
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [det, setDet] = useState<Detalle | null>(null);
  const [nueva, setNueva] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargar = () => api<Fila[]>(`/preparaciones?estado=${filtro}&q=${encodeURIComponent(q.trim())}`).then(setFilas).catch((e: Error) => setError(e.message));
  useEffect(() => { const t = setTimeout(() => void cargar(), 250); return () => clearTimeout(t); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [filtro, q]);
  const abrir = async (id: string) => { setError(null); try { setDet(await api<Detalle>(`/preparaciones/${id}`)); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir.'); } };
  useEffect(() => { const id = params.get('id'); if (id) { void abrir(id); setParams({}, { replace: true }); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [params]);

  const porVerificar = (filas ?? []).filter((f) => f.estado === 'PREPARADA').length;
  return (
    <>
      <Encabezado titulo="Preparaciones" descripcion="Órdenes a demanda (desde la receta) y anticipadas (lote para stock). Se rotulan y entregan cuando están aprobadas."
        acciones={puede('produccion.planificar') && <Boton variant="primary" icono="plus" onClick={() => setNueva(true)}>Producción anticipada</Boton>} />
      {error && !det && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}
      {porVerificar > 0 && (puede('produccion.verificar') || puede('recetas_medicas.aprobar')) && <div className="aviso aviso--warn"><span className="aviso__icono">!</span><div><p><b>{porVerificar}</b> preparación(es) por aprobar.</p></div>
        <Boton size="sm" onClick={() => setFiltro('PREPARADA')}>Ver</Boton></div>}
      <Tarjeta padding="none">
        <div className="card__head card__head--padded">
          <Segmentado<'' | Estado> valor={filtro} onChange={setFiltro} opciones={[{ id: '', etiqueta: 'Todas' }, { id: 'PENDIENTE', etiqueta: 'Pendientes' },
            { id: 'EN_PREPARACION', etiqueta: 'En preparación' }, { id: 'PREPARADA', etiqueta: 'Por aprobar' }, { id: 'VERIFICADA', etiqueta: 'Aprobadas' }]} />
          <Buscador valor={q} onChange={setQ} placeholder="Código, fórmula o paciente…" />
        </div>
        {filas === null ? <TablaEsqueleto columnas={6} /> : filas.length === 0 ? <Vacio titulo="Sin preparaciones" detalle="Se crean desde una receta (Recetas médicas) o como producción anticipada." icono="flask" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>RP</th><th>Fórmula</th><th>Para</th><th>Cantidad</th><th>Vence</th><th>Responsables</th><th>Estado</th></tr></thead>
            <tbody>{filas.map((f) => (
              <tr key={f.id} className="is-clickable" onClick={() => void abrir(f.id)}>
                <td className="mono">{f.codigo}<br /><small className="t-muted">{f.tipo === 'DEMANDA' ? 'A demanda' : 'Anticipada'}</small></td>
                <td><strong>{f.formula}</strong><br /><small className="t-muted">{f.formulaCodigo} v{f.version}</small></td>
                <td>{f.paciente ?? <span className="t-muted">Stock</span>}{f.receta && <><br /><small className="t-muted">{f.receta}</small></>}</td>
                <td>{Number(f.cantidadTotal)} {f.unidad.toLowerCase()}{f.unidades > 1 ? ` × ${f.unidades}` : ''}</td>
                <td>{dia(f.fechaVencimiento)}</td>
                <td><small>{f.preparador ?? '—'}{f.qf ? ` · Q.F. ${f.qf}` : ''}</small></td>
                <td><Insignia tono={ESTADO_PREP[f.estado].tono} punto>{ESTADO_PREP[f.estado].texto}</Insignia></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Tarjeta>
      {nueva && <NuevaAnticipada onCerrar={(id) => { setNueva(false); void cargar(); if (id) void abrir(id); }} />}
      {det && <DetallePreparacion det={det} verCosto={puede('costos.ver')} igv={dataset.negocio.igv} onCambio={async () => { await abrir(det.id); await cargar(); }} onCerrar={() => setDet(null)} />}
    </>
  );
}

function NuevaAnticipada({ onCerrar }: { onCerrar: (id?: string) => void }) {
  const [formulas, setFormulas] = useState<Array<{ id: string; codigo: string; nombre: string; unidadTotal: string; cantidadBase: string; producto: string | null }>>([]);
  const [formulaId, setFormulaId] = useState('');
  const [cantidad, setCantidad] = useState('');
  const [unidades, setUnidades] = useState('1');
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  useEffect(() => { api<typeof formulas>('/formulas').then((l) => setFormulas(l.filter((f) => f.producto))).catch(() => {}); }, []);
  const f = formulas.find((x) => x.id === formulaId);
  const crear = async () => {
    setGuardando(true); setError(null);
    try { const r = await api<{ id: string }>('/preparaciones', { method: 'POST', body: { tipo: 'ANTICIPADA', formulaId, cantidadTotal: Number(cantidad), unidades: Number(unidades) } }); onCerrar(r.id); }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo crear.'); } finally { setGuardando(false); }
  };
  return (
    <Dialogo abierto titulo="Producción anticipada" descripcion="Un lote para stock: al firmarlo el Q.F., las unidades entran al stock vendible de tu agencia con su FF y FV."
      onCerrar={() => onCerrar()} acciones={<><Boton onClick={() => onCerrar()}>Cancelar</Boton>
        <Boton variant="primary" disabled={guardando || !formulaId || !(Number(cantidad) > 0)} onClick={() => void crear()}>{guardando ? 'Creando…' : 'Crear orden'}</Boton></>}>
      <div className="form form--compacto">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        <label className="field"><span className="field__label">Fórmula (con producto de venta)</span>
          <select className="field__input" value={formulaId} onChange={(e) => setFormulaId(e.target.value)}><option value="">Elige…</option>
            {formulas.map((x) => <option key={x.id} value={x.id}>{x.codigo} · {x.nombre} → {x.producto}</option>)}</select></label>
        <div className="form__fila">
          <label className="field"><span className="field__label">Cantidad de cada unidad ({f?.unidadTotal.toLowerCase() ?? '—'})</span>
            <input className="field__input" type="number" min="0" step="any" value={cantidad} onChange={(e) => setCantidad(e.target.value)} placeholder={f ? String(Number(f.cantidadBase)) : ''} /></label>
          <label className="field"><span className="field__label">Unidades (envases)</span><input className="field__input" type="number" min="1" value={unidades} onChange={(e) => setUnidades(e.target.value)} /></label>
        </div>
      </div>
    </Dialogo>
  );
}

/** Ficha de la preparación: consumo, firma del Q.F. y etiqueta (también se abre desde el punto de venta). */
export function DetallePreparacion({ det, verCosto, igv, onCambio, onCerrar }: { det: Detalle; verCosto: boolean; igv: number; onCambio: () => Promise<void>; onCerrar: () => void }) {
  const { puede } = useApp();
  const [reales, setReales] = useState<Record<number, string>>(Object.fromEntries(det.consumo.map((c) => [c.id, String(c.real ?? c.teorica)])));
  const [justif, setJustif] = useState('');
  const [check, setCheck] = useState<Record<string, boolean>>(Object.fromEntries(CHECKLIST.map(([k]) => [k, false])));
  const [obs, setObs] = useState('');
  const [clave, setClave] = useState('');
  const [motivo, setMotivo] = useState('');
  const [etiqueta, setEtiqueta] = useState<DatosEtiqueta | null>(null);
  const [copias, setCopias] = useState('1');
  const [error, setError] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const mia = det.deMiAgencia;
  const yaImpresa = det.impresiones.length > 0;

  useEffect(() => {
    if (!['PREPARADA', 'VERIFICADA', 'ENTREGADA'].includes(det.estado)) return;
    api<DatosEtiqueta>(`/preparaciones/${det.id}/etiqueta`).then(setEtiqueta).catch((e: Error) => setError(e.message));
  }, [det.id, det.estado]);

  const hacer = async (fn: () => Promise<unknown>) => {
    setTrabajando(true); setError(null);
    try { await fn(); await onCambio(); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar.'); } finally { setTrabajando(false); }
  };
  const imprimir = () => hacer(async () => {
    if (!etiqueta || etiqueta.porAprobar) return;
    const n = Math.max(1, Math.min(500, Number(copias) || 1));
    await api(`/preparaciones/${det.id}/etiqueta/impresiones`, { method: 'POST', body: { copias: n, motivo } });
    imprimirEtiquetas(etiqueta, n);
    setMotivo('');
  });

  return (
    <Dialogo abierto titulo={`${det.codigo} · ${det.formula}`} descripcion={`${det.tipo === 'DEMANDA' ? `A demanda · ${det.paciente ?? ''} · ${det.receta ?? ''}` : `Anticipada · ${det.unidades} unidad(es)`} · ${det.cantidadTotal} ${det.unidad.toLowerCase()} · ${det.agencia}`}
      onCerrar={onCerrar} acciones={<>{det.estado === 'VERIFICADA' && det.pacienteId && puede('whatsapp.enviar') && (
        <Boton onClick={() => void enviarWhatsapp({ tipo: 'PREPARACION_LISTA', pacienteId: det.pacienteId, referencia: det.codigo }).catch((e: Error) => setError(e.message))}>Avisar por WhatsApp</Boton>)}
        <Boton onClick={onCerrar}>Cerrar</Boton></>}>
      <div className="ficha">
        {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
        <div className="ficha__bloque">
          <dl className="ficha__datos">
            <div><dt>Estado</dt><dd><Insignia tono={ESTADO_PREP[det.estado].tono} punto>{ESTADO_PREP[det.estado].texto}</Insignia></dd></div>
            <div><dt>Fórmula</dt><dd>{det.formulaCodigo} v{det.version} · {det.formaFarmaceutica}</dd></div>
            <div><dt>Elaboración (FF) · Vencimiento (FV)</dt><dd>{dia(det.fechaElaboracion)} · {dia(det.fechaVencimiento)}</dd></div>
            <div><dt>Preparó · Aprobó</dt><dd>{det.preparador ?? '—'} · {det.qf ? `Q.F. ${det.qf}` : det.aprobadaPor ?? '—'}</dd></div>
            {det.magistral && <div><dt>Precio de la preparación</dt><dd>{det.precio != null ? money(det.precio) : 'A indicar en el punto de venta'}</dd></div>}
            {det.indicaciones && <div style={{ gridColumn: '1 / -1' }}><dt>Indicaciones</dt><dd>{det.indicaciones}</dd></div>}
          </dl>
        </div>
        {det.instrucciones && det.estado === 'EN_PREPARACION' && <div className="ficha__bloque"><p className="ficha__titulo"><Icon name="recipe" size={15} /> Instrucciones</p><p className="ficha__texto">{det.instrucciones}</p></div>}

        {etiqueta && (
          <div className="ficha__bloque">
            <p className="ficha__titulo"><Icon name="tag" size={15} /> Etiqueta {etiqueta.tamano.anchoMm} × {etiqueta.tamano.altoMm} mm</p>
            {etiqueta.sinWhatsapp && <p className="form__error"><Icon name="alert" size={14} /> La agencia no tiene WhatsApp: la etiqueta sale sin QR (Agencias → WhatsApp).</p>}
            <style>{CSS_ETIQUETA}</style>
            <div className="etiqueta-previa" dangerouslySetInnerHTML={{ __html: htmlEtiqueta(etiqueta) }} />
            {etiqueta.porAprobar ? (
              mia && puede('recetas_medicas.aprobar')
                ? <div className="acciones-fila" style={{ marginTop: 10 }}>
                    <Boton variant="primary" icono="check" disabled={trabajando} onClick={() => void hacer(() => api(`/preparaciones/${det.id}/aprobar`, { method: 'POST', body: {} }))}>Aprobar</Boton>
                    <small className="t-muted">Está por aprobar. Al aprobarla se puede imprimir y queda anotado que fuiste tú.</small></div>
                : <p className="form__error" style={{ marginTop: 10 }}><Icon name="alert" size={14} /> {mia && puede('produccion.verificar')
                    ? 'Así saldrá. Para imprimirla, completa la verificación de calidad y firma, más abajo.'
                    : 'Así saldrá. Para imprimirla falta que la apruebe alguien con el permiso «Aprobar recetas» (Roles y permisos).'}</p>
            ) : <div className="acciones-fila acciones-fila--campo" style={{ marginTop: 10 }}>
              <label className="field field--fijo"><span className="field__label">Copias</span>
                <input className="field__input" style={{ width: 80 }} type="number" min="1" max="500" value={copias} onChange={(e) => setCopias(e.target.value)} /></label>
              {yaImpresa && <label className="field"><span className="field__label">Motivo de la reimpresión</span>
                <input className="field__input" maxLength={200} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Mínimo 5 caracteres" /></label>}
              <Boton variant="primary" icono="download" disabled={trabajando || (yaImpresa && (!puede('etiquetas.reimprimir') || motivo.trim().length < 5))} onClick={() => void imprimir()}>
                {yaImpresa ? 'Reimprimir' : 'Imprimir'}</Boton>
            </div>}
            {det.impresiones.length > 0 && <p className="field__ayuda">{det.impresiones.map((i) => `${fechaHora(i.impresoEn)} · ${i.usuario} · ${i.copias} copia(s)${i.motivo ? ` · ${i.motivo}` : ''}`).join(' | ')}</p>}
          </div>
        )}

        <div className="ficha__bloque">
          <p className="ficha__titulo"><Icon name="flask" size={15} /> Insumos {det.estado === 'EN_PREPARACION' ? '— registra lo que usaste' : ''}</p>
          <div className="table-wrap table-wrap--densa"><table className="table">
            <thead><tr><th>Insumo</th><th className="t-right">Receta</th><th className="t-right">Debe llevar</th><th className="t-right">Se usó</th><th>Lotes</th>{verCosto && <th className="t-right">Costo</th>}</tr></thead>
            <tbody>{det.consumo.map((c) => (
              <tr key={c.id}><td>{c.insumo}{c.esActivo && <> <Insignia tono="info">activo</Insignia></>}</td>
                <td className="t-right t-nowrap"><b>{c.porcentaje != null ? `${n4(c.porcentaje)} %` : c.modo === 'CSP' ? 'c.s.p.' : '—'}</b></td>
                <td className="t-right">{n4(c.teorica)} {c.unidad.toLowerCase()}</td>
                <td className="t-right">{det.estado === 'EN_PREPARACION' && mia && puede('produccion.ejecutar')
                  ? <input className="field__input" style={{ width: 96, textAlign: 'right' }} type="number" min="0" step="any" value={reales[c.id]} onChange={(e) => setReales((r) => ({ ...r, [c.id]: e.target.value }))} aria-label={`Consumo real de ${c.insumo}`} />
                  : c.real === null ? '—' : `${n4(c.real)} ${c.unidad.toLowerCase()}`}</td>
                <td><small>{c.lotes.map((l) => `${l.lote} (${n4(l.cantidad)})`).join(' · ') || '—'}</small></td>
                {verCosto && <td className="t-right">{c.real !== null && c.costoUnitario != null ? money(c.real * c.costoUnitario) : '—'}</td>}
              </tr>))}</tbody>
          </table></div>
          {verCosto && det.costoTotal !== undefined && det.estado !== 'PENDIENTE' && det.estado !== 'EN_PREPARACION' && (
            <p className="ficha__texto" style={{ marginTop: 8 }}>Costo: insumos {money(det.costoInsumos ?? 0)} + mano de obra {money(det.costoManoObra ?? 0)} = <b>{money(det.costoTotal)}</b>
              {det.unidades > 1 && <> · {money(det.costoTotal / det.unidades)} por unidad</>} <span className="t-muted">(IGV {Math.round(igv * 100)} % aparte en la venta)</span></p>)}
        </div>

        {mia && det.estado === 'PENDIENTE' && puede('produccion.ejecutar') && <Boton variant="primary" icono="flask" disabled={trabajando} onClick={() => void hacer(() => api(`/preparaciones/${det.id}/iniciar`, { method: 'POST', body: {} }))}>Iniciar preparación</Boton>}
        {mia && det.estado === 'EN_PREPARACION' && puede('produccion.ejecutar') && (
          <div className="ficha__bloque">
            <label className="field"><span className="field__label">Justificación (si el consumo difiere más de lo tolerado)</span>
              <input className="field__input" maxLength={300} value={justif} onChange={(e) => setJustif(e.target.value)} /></label>
            <div className="acciones-fila" style={{ marginTop: 8 }}>
              <Boton variant="primary" icono="check" disabled={trabajando} onClick={() => void hacer(() => api(`/preparaciones/${det.id}/consumo`, { method: 'POST', body: { justificacion: justif, lineas: det.consumo.map((c) => ({ consumoId: c.id, cantidadReal: Number(reales[c.id] || 0) })) } }))}>
                Registrar consumo y enviar al Q.F.</Boton>
            </div>
          </div>
        )}

        {mia && det.estado === 'PREPARADA' && puede('produccion.verificar') && (
          <div className="ficha__bloque verificacion">
            <p className="ficha__titulo"><Icon name="shield" size={15} /> Verificación de calidad del Q.F.</p>
            <div className="verificacion__check">{CHECKLIST.map(([k, txt]) => (
              <label key={k} className="check"><input type="checkbox" checked={check[k]} onChange={(e) => setCheck((c) => ({ ...c, [k]: e.target.checked }))} /> {txt} conforme</label>))}</div>
            <label className="field"><span className="field__label">Observación</span><input className="field__input" maxLength={500} value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Obligatoria si se rechaza" /></label>
            <label className="field"><span className="field__label">Tu contraseña (firma del Q.F.)</span><input className="field__input" type="password" autoComplete="current-password" value={clave} onChange={(e) => setClave(e.target.value)} /></label>
            <div className="acciones-fila">
              <Boton variant="danger" disabled={trabajando || !clave || obs.trim().length < 5} onClick={() => void hacer(() => api(`/preparaciones/${det.id}/verificar`, { method: 'POST', body: { clave, aprobado: false, checklist: check, observacion: obs } }))}>Rechazar</Boton>
              <Boton variant="primary" icono="check" disabled={trabajando || !clave || !Object.values(check).every(Boolean)} onClick={() => void hacer(() => api(`/preparaciones/${det.id}/verificar`, { method: 'POST', body: { clave, aprobado: true, checklist: check, observacion: obs } }))}>Aprobar y firmar</Boton>
            </div>
          </div>
        )}
        {det.observacionCalidad && <p className="ficha__texto"><b>Calidad:</b> {det.observacionCalidad}</p>}

        {mia && ['PENDIENTE', 'EN_PREPARACION'].includes(det.estado) && puede('produccion.planificar') && (
          <div className="acciones-fila acciones-fila--campo">
            <label className="field"><span className="field__label">Motivo para anular</span>
              <input className="field__input" maxLength={300} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Mínimo 5 caracteres" /></label>
            <Boton variant="danger" disabled={trabajando || motivo.trim().length < 5} onClick={() => void hacer(() => api(`/preparaciones/${det.id}/anular`, { method: 'POST', body: { motivo } }))}>Anular</Boton>
          </div>
        )}
      </div>
    </Dialogo>
  );
}
