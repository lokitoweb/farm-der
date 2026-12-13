import { useEffect, useMemo, useState } from 'react';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Buscador, Encabezado, Insignia, Tarjeta, TablaEsqueleto, Vacio } from '@/ui/primitives';
import { Dialogo } from '@/ui/Dialogo';
import { Icon } from '@/ui/icons';

interface Fila { id: string; codigo: string; version: number; nombre: string; formaFarmaceutica: string; unidadTotal: string; cantidadBase: string; vigenciaMeses: number; estado: string; producto: string | null; componentes: number; activos: string | null }
interface Comp { insumoId: string; modo: 'PORCENTAJE' | 'CANTIDAD' | 'FIJO' | 'CSP'; valor: string; unidad: string; esActivo: boolean }
interface Form {
  id?: string; nombre: string; formaFarmaceutica: string; viaAplicacion: string; unidadTotal: 'G' | 'ML' | 'UNIDAD'; cantidadBase: string; vigenciaMeses: string; paoMeses: string;
  conservacion: string; advertencias: string; instrucciones: string; productoId: string; componentes: Comp[];
}
interface Linea { insumoId: string; nombre: string; modo: string; cantidad: number; unidad: string; cantidadFormula: number; unidadFormula: string; esActivo: boolean }

const FORMAS = ['CREMA', 'LOCIÓN', 'GEL', 'UNGÜENTO', 'SOLUCIÓN', 'SHAMPOO', 'POMADA', 'EMULSIÓN', 'CÁPSULAS', 'SUSPENSIÓN'];
const VIAS = ['USO EXTERNO', 'ORAL', 'OFTÁLMICO', 'CAPILAR', 'VAGINAL'];
const MODOS: Array<{ id: Comp['modo']; txt: string; ayuda: string }> = [
  { id: 'PORCENTAJE', txt: '% del total', ayuda: 'Ej. azufre 2 %' },
  { id: 'CANTIDAD', txt: 'Cantidad por base', ayuda: 'Ej. 5 g por cada 100 g' },
  { id: 'FIJO', txt: 'Fijo por preparación', ayuda: 'Ej. 1 envase' },
  { id: 'CSP', txt: 'c.s.p.', ayuda: 'Completa el total' },
];
const vacio = (): Form => ({ nombre: '', formaFarmaceutica: 'CREMA', viaAplicacion: 'USO EXTERNO', unidadTotal: 'G', cantidadBase: '100', vigenciaMeses: '6', paoMeses: '6',
  conservacion: 'CONSERVAR A MENOS DE 25 °C', advertencias: 'MANTENER ALEJADO DE LOS NIÑOS / SUSPENDER SU USO SI PRESENTA IRRITACIÓN / USAR SEGÚN INDICACIÓN DEL MÉDICO',
  instrucciones: '', productoId: '', componentes: [{ insumoId: '', modo: 'PORCENTAJE', valor: '', unidad: 'G', esActivo: true }, { insumoId: '', modo: 'CSP', valor: '', unidad: 'G', esActivo: false }] });

/** Fórmulas maestras versionadas (RF-16): % del total, cantidad por base, fijo o c.s.p.; el cálculo se prueba al guardar. */
export function Formulas() {
  const { dataset, puede } = useApp();
  const edita = puede('recetas.editar');
  const [filas, setFilas] = useState<Fila[] | null>(null);
  const [q, setQ] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [prueba, setPrueba] = useState<{ cantidad: string; lineas: Linea[] | null; error: string | null }>({ cantidad: '30', lineas: null, error: null });

  const insumos = useMemo(() => dataset.insumos.filter((i) => i.activo !== false), [dataset.insumos]);
  const elaborados = useMemo(() => dataset.productos.filter((p) => p.tipo === 'ELABORADO' && p.estado === 'ACTIVO'), [dataset.productos]);
  const cargar = () => api<Fila[]>('/formulas').then(setFilas).catch((e: Error) => setError(e.message));
  useEffect(() => { void cargar(); }, []);
  const visibles = (filas ?? []).filter((f) => !q.trim() || `${f.codigo} ${f.nombre} ${f.activos ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()));

  const abrir = async (id?: string) => {
    setError(null); setPrueba({ cantidad: '30', lineas: null, error: null });
    if (!id) { setForm(vacio()); return; }
    try {
      const f = await api<Record<string, unknown> & { componentes: Array<{ insumoId: string; modo: Comp['modo']; valor: number; unidad: string; esActivo: boolean }> }>(`/formulas/${id}`);
      setForm({ id, nombre: String(f.nombre), formaFarmaceutica: String(f.formaFarmaceutica), viaAplicacion: String(f.viaAplicacion), unidadTotal: f.unidadTotal as Form['unidadTotal'],
        cantidadBase: String(f.cantidadBase), vigenciaMeses: String(f.vigenciaMeses), paoMeses: f.paoMeses ? String(f.paoMeses) : '', conservacion: String(f.conservacion),
        advertencias: String(f.advertencias), instrucciones: String(f.instrucciones ?? ''), productoId: String(f.productoId ?? ''),
        componentes: f.componentes.map((c) => ({ insumoId: c.insumoId, modo: c.modo, valor: String(c.valor || ''), unidad: c.unidad, esActivo: c.esActivo })) });
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir la fórmula.'); }
  };
  const cuerpo = (f: Form) => ({
    nombre: f.nombre, formaFarmaceutica: f.formaFarmaceutica, viaAplicacion: f.viaAplicacion, unidadTotal: f.unidadTotal, cantidadBase: Number(f.cantidadBase),
    vigenciaMeses: Number(f.vigenciaMeses), paoMeses: f.paoMeses ? Number(f.paoMeses) : null, conservacion: f.conservacion, advertencias: f.advertencias,
    instrucciones: f.instrucciones, productoId: f.productoId || null,
    componentes: f.componentes.map((c) => ({ insumoId: c.insumoId, modo: c.modo, valor: c.modo === 'CSP' ? 0 : Number(c.valor), unidad: ['PORCENTAJE', 'CSP'].includes(c.modo) ? f.unidadTotal : c.unidad, esActivo: c.esActivo })),
  });
  const guardar = async () => {
    if (!form) return;
    setGuardando(true); setError(null);
    try {
      const r = form.id ? await api<{ id: string }>(`/formulas/${form.id}`, { method: 'PUT', body: cuerpo(form) }) : await api<{ id: string }>('/formulas', { method: 'POST', body: cuerpo(form) });
      await cargar();
      await abrir(r.id);
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.'); }
    finally { setGuardando(false); }
  };
  const probar = async () => {
    if (!form?.id) return;
    try { setPrueba((p) => ({ ...p, error: null, lineas: null })); const l = await api<Linea[]>(`/formulas/${form.id}/calcular`, { method: 'POST', body: { cantidad: Number(prueba.cantidad) } }); setPrueba((p) => ({ ...p, lineas: l })); }
    catch (e) { setPrueba((p) => ({ ...p, error: e instanceof Error ? e.message : 'No se pudo calcular.' })); }
  };
  const setC = (i: number, p: Partial<Comp>) => setForm((f) => f && { ...f, componentes: f.componentes.map((c, k) => (k === i ? { ...c, ...p } : c)) });
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => f && { ...f, [k]: v });
  const uT = form?.unidadTotal.toLowerCase();

  return (
    <>
      <Encabezado titulo="Fórmulas maestras" descripcion="Composición de cada preparación magistral. Editar crea una versión nueva: las preparaciones ya hechas conservan la suya."
        acciones={edita && <Boton variant="primary" icono="plus" onClick={() => void abrir()}>Nueva fórmula</Boton>} />
      {error && !form && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}
      <Tarjeta padding="none">
        <div className="card__head card__head--padded">
          <div><h3 className="card__title">{filas ? `${visibles.length} fórmulas vigentes` : 'Fórmulas'}</h3><p className="card__sub">Clic en una fórmula para ver su composición, probar el cálculo o crear una versión nueva.</p></div>
          <Buscador valor={q} onChange={setQ} placeholder="Código, nombre o activo…" />
        </div>
        {filas === null ? <TablaEsqueleto columnas={5} /> : visibles.length === 0 ? <Vacio titulo="Sin fórmulas" detalle="Crea la primera con «Nueva fórmula»." icono="flask" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Código</th><th>Fórmula</th><th>Forma</th><th>Activos</th><th>Base</th><th>Vigencia</th><th>Producto</th></tr></thead>
            <tbody>{visibles.map((f) => (
              <tr key={f.id} className="is-clickable" onClick={() => void abrir(f.id)}>
                <td className="mono">{f.codigo}<br /><small className="t-muted">v{f.version}</small></td>
                <td><strong>{f.nombre}</strong></td><td>{f.formaFarmaceutica}</td><td>{f.activos ?? '—'}</td>
                <td>{Number(f.cantidadBase)} {f.unidadTotal.toLowerCase()}</td><td>{f.vigenciaMeses} meses</td><td>{f.producto ?? <span className="t-muted">—</span>}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Tarjeta>

      <Dialogo abierto={form !== null} titulo={form?.id ? 'Fórmula maestra' : 'Nueva fórmula'}
        descripcion={form?.id ? 'Al guardar cambios se crea una versión nueva; la anterior queda archivada.' : 'Se valida el cálculo con la cantidad base antes de guardar.'}
        onCerrar={() => !guardando && setForm(null)}
        acciones={<><Boton onClick={() => setForm(null)} disabled={guardando}>Cerrar</Boton>
          {edita && <Boton variant="primary" disabled={guardando || !form?.nombre.trim() || form.componentes.some((c) => !c.insumoId)} onClick={() => void guardar()}>
            {guardando ? 'Guardando…' : form?.id ? 'Guardar como versión nueva' : 'Crear fórmula'}</Boton>}</>}>
        {form && (
          <div className="form form--compacto">
            {error && <p className="form__error" role="alert"><Icon name="alert" size={15} /> {error}</p>}
            <label className="field"><span className="field__label">Nombre</span><input className="field__input" maxLength={160} disabled={!edita} value={form.nombre} onChange={(e) => set('nombre', e.target.value)} placeholder="Ej. Loción azufrada con ácido salicílico" /></label>
            <div className="form__fila">
              <label className="field"><span className="field__label">Forma farmacéutica</span>
                <select className="field__input" disabled={!edita} value={form.formaFarmaceutica} onChange={(e) => set('formaFarmaceutica', e.target.value)}>{[...new Set([form.formaFarmaceutica, ...FORMAS])].map((x) => <option key={x}>{x}</option>)}</select></label>
              <label className="field"><span className="field__label">Vía de aplicación</span>
                <select className="field__input" disabled={!edita} value={form.viaAplicacion} onChange={(e) => set('viaAplicacion', e.target.value)}>{[...new Set([form.viaAplicacion, ...VIAS])].map((x) => <option key={x}>{x}</option>)}</select></label>
            </div>
            <div className="form__fila">
              <label className="field"><span className="field__label">Se expresa en</span>
                <select className="field__input" disabled={!edita} value={form.unidadTotal} onChange={(e) => set('unidadTotal', e.target.value as Form['unidadTotal'])}><option value="G">gramos</option><option value="ML">mililitros</option><option value="UNIDAD">unidades (cápsulas)</option></select></label>
              <label className="field"><span className="field__label">Cantidad base ({uT})</span><input className="field__input" type="number" min="0" disabled={!edita} value={form.cantidadBase} onChange={(e) => set('cantidadBase', e.target.value)} /></label>
            </div>
            <div className="form__fila">
              <label className="field"><span className="field__label">Vigencia (meses desde la elaboración)</span><input className="field__input" type="number" min="1" max="60" disabled={!edita} value={form.vigenciaMeses} onChange={(e) => set('vigenciaMeses', e.target.value)} />
                <span className="field__ayuda">El vencimiento nunca supera al del primer insumo que vence.</span></label>
              <label className="field"><span className="field__label">PAO (meses tras abrir)</span><input className="field__input" type="number" min="1" max="60" disabled={!edita} value={form.paoMeses} onChange={(e) => set('paoMeses', e.target.value)} /></label>
            </div>
            <label className="field"><span className="field__label">Producto de venta (elaborado)</span>
              <select className="field__input" disabled={!edita} value={form.productoId} onChange={(e) => set('productoId', e.target.value)}>
                <option value="">Sin producto (solo a demanda)</option>{elaborados.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}</select>
              <span className="field__ayuda">Necesario para producción anticipada (el lote entra a su stock) y para atender recetas de ese producto.</span></label>

            <p className="form__seccion">Componentes</p>
            <div className="componentes">
              {form.componentes.map((c, i) => (
                <div key={i} className="componente">
                  <select className="field__input" disabled={!edita} value={c.insumoId} onChange={(e) => setC(i, { insumoId: e.target.value, unidad: insumos.find((x) => x.id === e.target.value)?.unidadInventario ?? c.unidad })} aria-label="Insumo">
                    <option value="">Insumo…</option>{insumos.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}</select>
                  <select className="field__input" disabled={!edita} value={c.modo} onChange={(e) => setC(i, { modo: e.target.value as Comp['modo'] })} aria-label="Cómo se dosifica" title={MODOS.find((m) => m.id === c.modo)?.ayuda}>
                    {MODOS.map((m) => <option key={m.id} value={m.id}>{m.txt}</option>)}</select>
                  {c.modo === 'CSP' ? <span className="componente__csp">completa {form.cantidadBase} {uT}</span> : (
                    <span className="componente__valor">
                      <input className="field__input" type="number" min="0" step="any" disabled={!edita} value={c.valor} onChange={(e) => setC(i, { valor: e.target.value })} aria-label="Valor" />
                      {c.modo === 'PORCENTAJE' ? <b>%</b> : (
                        <select className="field__input" disabled={!edita} value={c.unidad} onChange={(e) => setC(i, { unidad: e.target.value })} aria-label="Unidad">
                          {['G', 'ML', 'UNIDAD', 'KG', 'L'].map((u) => <option key={u} value={u}>{u === 'UNIDAD' ? 'unid.' : u.toLowerCase()}</option>)}</select>)}
                    </span>)}
                  <label className="check" title="Sale en la etiqueta"><input type="checkbox" disabled={!edita} checked={c.esActivo} onChange={(e) => setC(i, { esActivo: e.target.checked })} /> Activo</label>
                  {edita && form.componentes.length > 1 && <button type="button" className="atencion__quitar" aria-label="Quitar componente" onClick={() => setForm((f) => f && { ...f, componentes: f.componentes.filter((_, k) => k !== i) })}><Icon name="trash" size={15} /></button>}
                </div>
              ))}
              {edita && <Boton size="sm" icono="plus" onClick={() => setForm((f) => f && { ...f, componentes: [...f.componentes, { insumoId: '', modo: 'PORCENTAJE', valor: '', unidad: 'G', esActivo: false }] })}>Agregar componente</Boton>}
            </div>

            <p className="form__seccion">Rótulo e instrucciones</p>
            <label className="field"><span className="field__label">Conservación</span><input className="field__input" maxLength={160} disabled={!edita} value={form.conservacion} onChange={(e) => set('conservacion', e.target.value)} /></label>
            <label className="field"><span className="field__label">Advertencias</span><input className="field__input" maxLength={300} disabled={!edita} value={form.advertencias} onChange={(e) => set('advertencias', e.target.value)} /></label>
            <label className="field"><span className="field__label">Instrucciones de preparación</span><textarea className="field__input" rows={3} maxLength={3000} disabled={!edita} value={form.instrucciones} onChange={(e) => set('instrucciones', e.target.value)} /></label>

            {form.id && (
              <div className="ficha__bloque">
                <p className="ficha__titulo"><Icon name="flask" size={15} /> Probar el cálculo</p>
                <div className="acciones-fila" style={{ justifyContent: 'flex-start' }}>
                  <input className="field__input" style={{ width: 110 }} type="number" min="0" step="any" value={prueba.cantidad} onChange={(e) => setPrueba((p) => ({ ...p, cantidad: e.target.value }))} aria-label="Cantidad a preparar" />
                  <span>{uT}</span><Boton size="sm" onClick={() => void probar()}>Calcular</Boton>
                </div>
                {prueba.error && <p className="form__error">{prueba.error}</p>}
                {prueba.lineas && <ul className="receta-items" style={{ marginTop: 8 }}>{prueba.lineas.map((l) => (
                  <li key={l.insumoId}><div><b>{l.nombre}</b><small>{l.modo === 'CSP' ? 'c.s.p.' : l.modo.toLowerCase()}{l.unidadFormula !== l.unidad ? ` · ${l.cantidadFormula} ${l.unidadFormula.toLowerCase()} en la fórmula` : ''}</small></div>
                    <b>{l.cantidad.toLocaleString('es-PE', { maximumFractionDigits: 4 })} {l.unidad.toLowerCase()}</b></li>))}</ul>}
              </div>
            )}
          </div>
        )}
      </Dialogo>
    </>
  );
}
