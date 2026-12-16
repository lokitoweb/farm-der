import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '@/core/api';
import { useApp } from '@/core/app-state';
import { Boton, Buscador, Encabezado, Insignia, Tarjeta, TarjetaTitulo } from '@/ui/primitives';
import { Icon } from '@/ui/icons';
import { fechaDia, leerArchivo, ESTADO_RECETA } from './comun';

interface Paciente { id: string; codigo: string; tipoDoc: string; nroDoc: string; nombres: string; apellidos: string; consentimientoDatos: boolean; estado: string }
interface Medico { id: string; cmp: string; nombres: string; apellidos: string; especialidad: string; estado: string }
/** productoTxt: lo escrito en el buscador de productos (no se envía; manda productoId). */
interface ItemForm { tipo: 'PRODUCTO' | 'FORMULA'; productoId: string; productoTxt?: string; descripcion: string; cantidad: string; unidad: string; indicaciones: string }
interface Previa { id: string; codigo: string; fechaReceta: string; estado: string; medico: string | null; resumen: string | null; preparaciones: number }

const itemVacio = (): ItemForm => ({ tipo: 'PRODUCTO', productoId: '', descripcion: '', cantidad: '1', unidad: 'UNIDAD', indicaciones: '' });
const hoyLima = () => new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);

/**
 * Nueva atención (flujo A, pasos 1 y 2 del informe): paciente → receta del médico con sus ítems → imagen o PDF.
 * Cada ítem marca si requiere preparación (lo confirma el servidor). Con ?repetir=<id> llega precargada (flujo E).
 */
export function NuevaAtencion() {
  const { dataset, puede } = useApp();
  const navegar = useNavigate();
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  const [pacientes, setPacientes] = useState<Paciente[]>([]);
  const [paciente, setPaciente] = useState<Paciente | null>(null);
  const [previas, setPrevias] = useState<Previa[]>([]);
  const [medicos, setMedicos] = useState<Medico[]>([]);
  const [medicoId, setMedicoId] = useState('');
  const [fechaReceta, setFechaReceta] = useState(hoyLima());
  const [vigenteHasta, setVigenteHasta] = useState('');
  const [diagnostico, setDiagnostico] = useState('');
  const [observaciones, setObservaciones] = useState('');
  const [items, setItems] = useState<ItemForm[]>([itemVacio()]);
  const [archivos, setArchivos] = useState<File[]>([]);
  const [origen, setOrigen] = useState<{ id: string; codigo: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [hecho, setHecho] = useState<{ id: string; codigo: string; preparaciones: number } | null>(null);

  const productos = useMemo(() => dataset.productos.filter((p) => p.estado === 'ACTIVO' && !p.insumoId), [dataset.productos]);
  const tipoDe = (id: string) => productos.find((p) => p.id === id)?.tipo;
  // Con el catálogo completo (más de 1 500 productos) se busca escribiendo, no en una lista desplegable.
  const etiquetaProd = (p: (typeof productos)[number]) => `${p.nombre}${p.marca ? ` · ${p.marca}` : ''} [${p.codigo ?? ''}]`;
  const textoProd = (it: ItemForm) => it.productoTxt ?? (() => { const p = productos.find((x) => x.id === it.productoId); return p ? etiquetaProd(p) : ''; })();

  useEffect(() => { api<Medico[]>('/medicos').then((m) => setMedicos(m.filter((x) => x.estado === 'ACTIVO'))).catch(() => {}); }, []);
  useEffect(() => {
    if (paciente || q.trim().length < 2) { setPacientes([]); return; }
    const t = setTimeout(() => { api<Paciente[]>(`/pacientes?q=${encodeURIComponent(q.trim())}`).then(setPacientes).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [q, paciente]);
  useEffect(() => {
    if (!paciente || !puede('recetas_medicas.ver')) { setPrevias([]); return; }
    api<Previa[]>(`/pacientes/${paciente.id}/recetas`).then(setPrevias).catch(() => setPrevias([]));
  }, [paciente, puede]);

  // Repetir receta: llega con ?repetir=<id>.
  const cargarRepeticion = async (id: string) => {
    setError(null);
    try {
      const r = await api<{ pacienteId: string; medicoId: string | null; fechaReceta: string; diagnostico: string; observaciones: string; recetaOrigenId: string; repiteDe: string;
        items: Array<{ tipo: 'PRODUCTO' | 'FORMULA'; productoId?: string; descripcion: string; cantidad: number; unidad: string; indicaciones: string }> }>(`/recetas-medicas/${id}/repetir`);
      const p = await api<Paciente>(`/pacientes/${r.pacienteId}`);
      setPaciente(p);
      setMedicoId(r.medicoId ?? ''); setFechaReceta(r.fechaReceta); setDiagnostico(r.diagnostico); setObservaciones(r.observaciones ?? '');
      setItems(r.items.map((i) => ({ tipo: i.tipo, productoId: i.productoId ?? '', descripcion: i.descripcion, cantidad: String(i.cantidad), unidad: i.unidad, indicaciones: i.indicaciones })));
      setOrigen({ id: r.recetaOrigenId, codigo: r.repiteDe });
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo cargar la receta a repetir.'); }
  };
  useEffect(() => { const r = params.get('repetir'); if (r) void cargarRepeticion(r); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [params]);

  const setItem = (i: number, p: Partial<ItemForm>) => setItems((l) => l.map((x, k) => (k === i ? { ...x, ...p } : x)));
  const reiniciar = () => {
    setPaciente(null); setQ(''); setMedicoId(''); setFechaReceta(hoyLima()); setVigenteHasta(''); setDiagnostico(''); setObservaciones('');
    setItems([itemVacio()]); setArchivos([]); setOrigen(null); setError(null); setHecho(null);
    navegar('/atencion', { replace: true });
  };

  const guardar = async () => {
    if (!paciente) return;
    setGuardando(true); setError(null);
    try {
      const r = await api<{ id: string; codigo: string }>('/recetas-medicas', { method: 'POST', body: {
        pacienteId: paciente.id, medicoId: medicoId || null, fechaReceta, vigenteHasta: vigenteHasta || null, diagnostico, observaciones,
        ...(origen ? { recetaOrigenId: origen.id } : {}),
        items: items.map((i) => ({ tipo: i.tipo, ...(i.tipo === 'PRODUCTO' ? { productoId: i.productoId } : {}), descripcion: i.descripcion,
          cantidad: Number(i.cantidad), unidad: i.unidad || 'UNIDAD', indicaciones: i.indicaciones })),
      } });
      for (const f of archivos) {
        await api(`/recetas-medicas/${r.id}/archivos`, { method: 'POST', body: { archivo: await leerArchivo(f), nombre: f.name } });
      }
      setHecho({ ...r, preparaciones: items.filter((i) => i.tipo === 'FORMULA' || tipoDe(i.productoId) === 'ELABORADO').length });
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo registrar la receta.'); }
    finally { setGuardando(false); }
  };

  if (hecho) {
    return (
      <>
        <Encabezado titulo="Nueva atención" />
        <Tarjeta>
          <div className="atencion-ok">
            <span className="atencion-ok__icono"><Icon name="check" size={28} /></span>
            <h2>Receta {hecho.codigo} registrada</h2>
            <p>{hecho.preparaciones ? `${hecho.preparaciones} ítem(s) requieren preparación: ábrela con «Ver receta» y usa «Preparar» en cada uno.` : 'Todos los ítems son productos terminados: pasan directo a la venta.'}</p>
            <div className="acciones-fila">
              <Boton onClick={() => navegar(`/atencion/recetas?id=${hecho.id}`)}>Ver receta</Boton>
              <Boton variant="primary" icono="plus" onClick={reiniciar}>Nueva atención</Boton>
            </div>
          </div>
        </Tarjeta>
      </>
    );
  }

  const listo = paciente && paciente.consentimientoDatos && items.length > 0
    && items.every((i) => Number(i.cantidad) > 0 && (i.tipo === 'PRODUCTO' ? i.productoId : i.descripcion.trim().length >= 3));

  return (
    <>
      <Encabezado titulo="Nueva atención" descripcion="Paciente → receta del médico → imagen o PDF de la receta. Los ítems que requieren preparación pasarán a producción." />
      {error && <div className="aviso aviso--danger"><span className="aviso__icono">!</span><div><p>{error}</p></div></div>}

      <div className="atencion">
        <Tarjeta className="atencion__paso">
          <TarjetaTitulo titulo="1 · Paciente" subtitulo="Busca por DNI o nombre" />
          {paciente ? (
            <div className="atencion__paciente">
              <span className="atencion__avatar">{(paciente.nombres[0] ?? '') + (paciente.apellidos[0] ?? '')}</span>
              <div>
                <b>{paciente.apellidos} {paciente.nombres}</b>
                <small>{paciente.codigo} · {paciente.tipoDoc === 'SIN_DOC' ? 'sin documento' : `${paciente.tipoDoc} ${paciente.nroDoc}`}</small>
                {!paciente.consentimientoDatos && <p className="form__error"><Icon name="alert" size={14} /> Sin consentimiento de datos: regístralo en su ficha antes de la receta.</p>}
              </div>
              {!origen && <Boton size="sm" variant="ghost" onClick={() => { setPaciente(null); setPrevias([]); }}>Cambiar</Boton>}
            </div>
          ) : (
            <>
              <Buscador valor={q} onChange={setQ} placeholder="DNI, nombres o apellidos…" />
              <ul className="atencion__resultados">
                {pacientes.map((p) => (
                  <li key={p.id}><button type="button" onClick={() => { setPaciente(p); setQ(''); }}>
                    <b>{p.apellidos} {p.nombres}</b><small>{p.tipoDoc === 'SIN_DOC' ? p.codigo : `${p.tipoDoc} ${p.nroDoc}`}</small>
                  </button></li>
                ))}
                {q.trim().length >= 2 && pacientes.length === 0 && <li className="t-muted">Sin resultados. {puede('pacientes.gestionar') && <a href="/maestros/pacientes">Registrar paciente</a>}</li>}
              </ul>
            </>
          )}
          {paciente && previas.length > 0 && (
            <div className="atencion__previas">
              <p className="field__label">Recetas anteriores</p>
              {previas.slice(0, 3).map((r) => (
                <div key={r.id} className="atencion__previa">
                  <div><b>{r.codigo}</b> · {fechaDia(r.fechaReceta)} <Insignia tono={ESTADO_RECETA[r.estado]?.tono ?? 'neutral'}>{ESTADO_RECETA[r.estado]?.texto ?? r.estado}</Insignia>
                    <small>{r.medico ?? 'Sin médico'} · {r.resumen}</small></div>
                  {!origen && <Boton size="sm" icono="sync" onClick={() => void cargarRepeticion(r.id)}>Repetir</Boton>}
                </div>
              ))}
            </div>
          )}
        </Tarjeta>

        <Tarjeta className="atencion__paso">
          <TarjetaTitulo titulo="2 · Receta" subtitulo={origen ? `Repite ${origen.codigo}: ajusta lo que cambió` : 'Datos del médico y la receta'} />
          <div className="form form--compacto">
            <div className="form__fila">
              <label className="field"><span className="field__label">Médico</span>
                <select className="field__input" value={medicoId} onChange={(e) => setMedicoId(e.target.value)}>
                  <option value="">Sin médico</option>
                  {medicos.map((m) => <option key={m.id} value={m.id}>{m.apellidos} {m.nombres} · CMP {m.cmp}</option>)}
                </select></label>
              <label className="field"><span className="field__label">Fecha de la receta</span>
                <input className="field__input" type="date" max={hoyLima()} value={fechaReceta} onChange={(e) => setFechaReceta(e.target.value)} /></label>
            </div>
            <div className="form__fila">
              <label className="field"><span className="field__label">Diagnóstico (opcional)</span>
                <input className="field__input" maxLength={500} value={diagnostico} onChange={(e) => setDiagnostico(e.target.value)} placeholder="Se guarda cifrado" /></label>
              <label className="field"><span className="field__label">Vigente hasta (opcional)</span>
                <input className="field__input" type="date" min={fechaReceta} value={vigenteHasta} onChange={(e) => setVigenteHasta(e.target.value)} />
                <span className="field__ayuda">Vacío = según Parámetros (30 días)</span></label>
            </div>
          </div>

          <p className="form__seccion">Ítems</p>
          <datalist id="dl-productos-receta">{productos.map((p) => <option key={p.id} value={etiquetaProd(p)} />)}</datalist>
          <div className="atencion__items">
            {items.map((it, i) => {
              const prepara = it.tipo === 'FORMULA' || tipoDe(it.productoId) === 'ELABORADO';
              return (
                <div key={i} className="atencion__item">
                  <div className="atencion__item-cab">
                    <div className="segmentado segmentado--sm" role="group" aria-label="Tipo de ítem">
                      {(['PRODUCTO', 'FORMULA'] as const).map((t) => (
                        <button key={t} type="button" className={it.tipo === t ? 'is-activo' : ''} aria-pressed={it.tipo === t}
                          onClick={() => setItem(i, { tipo: t, unidad: t === 'FORMULA' ? 'G' : 'UNIDAD' })}>{t === 'PRODUCTO' ? 'Producto' : 'Fórmula magistral'}</button>
                      ))}
                    </div>
                    {prepara ? <Insignia tono="info" punto>Requiere preparación</Insignia> : it.productoId ? <Insignia tono="ok" punto>Directo a venta</Insignia> : null}
                    {items.length > 1 && <button type="button" className="atencion__quitar" aria-label="Quitar ítem" onClick={() => setItems((l) => l.filter((_, k) => k !== i))}><Icon name="trash" size={15} /></button>}
                  </div>
                  <div className="atencion__item-campos">
                    {it.tipo === 'PRODUCTO' ? (
                      <input className="field__input" list="dl-productos-receta" value={textoProd(it)} aria-label="Producto" placeholder="Escribe para buscar el producto (nombre o código)"
                        onChange={(e) => { const v = e.target.value; setItem(i, { productoTxt: v, productoId: productos.find((p) => etiquetaProd(p) === v)?.id ?? '' }); }} />
                    ) : (
                      <input className="field__input" maxLength={500} value={it.descripcion} onChange={(e) => setItem(i, { descripcion: e.target.value })}
                        placeholder="Ej. Azufre 2% + ácido salicílico 3% loción csp 30 g" aria-label="Fórmula" />
                    )}
                    <input className="field__input atencion__cant" type="number" min="0" step="any" value={it.cantidad} onChange={(e) => setItem(i, { cantidad: e.target.value })} aria-label="Cantidad" />
                    {it.tipo === 'FORMULA' && (
                      <select className="field__input atencion__unidad" value={it.unidad} onChange={(e) => setItem(i, { unidad: e.target.value })} aria-label="Unidad">
                        {['G', 'ML', 'UNIDAD', 'CAPSULA'].map((u) => <option key={u} value={u}>{u === 'UNIDAD' ? 'unid.' : u.toLowerCase()}</option>)}
                      </select>
                    )}
                  </div>
                  <input className="field__input" maxLength={500} value={it.indicaciones} onChange={(e) => setItem(i, { indicaciones: e.target.value })} placeholder="Indicaciones / posología" aria-label="Indicaciones" />
                </div>
              );
            })}
            <Boton size="sm" icono="plus" onClick={() => setItems((l) => [...l, itemVacio()])}>Agregar ítem</Boton>
          </div>

          <p className="form__seccion">Receta original</p>
          <label className="atencion__archivos">
            <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" multiple capture="environment"
              onChange={(e) => { const f = Array.from(e.target.files ?? []); setArchivos((l) => [...l, ...f].slice(0, 5)); e.target.value = ''; }} />
            <Icon name="download" size={18} /> Foto, escaneo o PDF (hasta 5 archivos de 10 MB). En tablet o celular abre la cámara.
          </label>
          {archivos.length > 0 && (
            <ul className="atencion__lista-archivos">
              {archivos.map((f, i) => <li key={i}>{f.name} · {(f.size / 1_048_576).toFixed(1)} MB
                <button type="button" onClick={() => setArchivos((l) => l.filter((_, k) => k !== i))} aria-label="Quitar"><Icon name="close" size={13} /></button></li>)}
            </ul>
          )}
          <label className="field"><span className="field__label">Observaciones</span>
            <input className="field__input" maxLength={1000} value={observaciones} onChange={(e) => setObservaciones(e.target.value)} /></label>

          <div className="atencion__acciones">
            {origen && <Boton onClick={reiniciar}>Cancelar repetición</Boton>}
            <Boton variant="primary" size="lg" icono="check" disabled={!listo || guardando} onClick={() => void guardar()}>{guardando ? 'Registrando…' : 'Registrar receta'}</Boton>
          </div>
        </Tarjeta>
      </div>
    </>
  );
}
