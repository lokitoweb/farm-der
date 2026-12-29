import { useEffect, useRef, useState, type ReactNode } from 'react';
import { aplicarMarca, contraste, ESTILOS, textoSobre, TEMAS } from '@/core/tema';
import { api, leerConfigPublica, urlApi } from '@/core/api';
import { imagenABase64 } from '@/core/imagen';
import { relativa } from '@/core/format';
import { InputNumero } from '@/ui/InputNumero';
import { Boton, Encabezado, Insignia, PilaEsqueleto, Segmentado, Tarjeta, TablaEsqueleto, TarjetaTitulo, Vacio } from '@/ui/primitives';
import { ActivacionApp, leerArchivoFirebase, type ArchivoFirebase } from './Vinculos';

type Seccion = 'marca' | 'ingreso' | 'desarrollador' | 'movil' | 'legal' | 'correo' | 'facturacion' | 'integraciones';
type Datos = Record<string, Record<string, unknown>>;
/** Paleta por defecto (tokens: terracota-500 y miel-500). */
const PALETA = { primario: '#B84A26', acento: '#E9A23B', tarjeta: '#FFFFFF' };
interface Dispositivo { nombre: string; usuario: string; plataforma: string; version_app: string; ultimo_uso: string; push: boolean; desactualizada: boolean }

// Secciones de la app móvil que el superadmin puede apagar para todos (el permiso del rol sigue mandando).
const MODULOS: Array<[string, string, string]> = [
  ['pedidos', 'Pedidos', 'Lista y cambio de estado de pedidos'],
  ['ventas', 'Ventas', 'Nueva venta con comprobante en PDF'],
  ['cobranza', 'Cobranza', 'Cartera y registro de cobros'],
  ['produccion', 'Producción', 'Órdenes: crear, iniciar y cerrar con merma'],
  ['almacen', 'Almacén', 'Stock, kárdex y bajas con motivo'],
  ['catalogo', 'Catálogo', 'Pedidos del cliente y repetir pedido'],
];
const dominioActual = () => window.location.origin;
const MAX_FONDOS = 8;

const EVENTOS: Array<[string, string]> = [
  ['venta.creada', 'Venta registrada'], ['cobro.registrado', 'Cobro registrado'], ['pedido.estado', 'Cambio de estado de pedido'],
  ['inventario.movimiento', 'Movimiento de inventario'], ['usuario.eliminado', 'Cuenta eliminada'],
];

/** Todo lo que antes exigía tocar código: marca, versión de la app, legal, Firebase y webhook. */
export function Configuracion() {
  const [tab, setTab] = useState<Seccion>('marca');
  const [cfg, setCfg] = useState<Datos | null>(null);
  const [aviso, setAviso] = useState<{ tono: 'ok' | 'danger' | 'info'; texto: string } | null>(null);
  const [guardando, setGuardando] = useState(false);
  // null = cargando (esqueleto); [] = cargó y no hay dispositivos.
  const [listaDisp, setDispositivos] = useState<Dispositivo[] | null>(null);
  const [dispError, setDispError] = useState<string | null>(null);
  const dispositivos = listaDisp ?? [];
  const [cargaError, setCargaError] = useState<string | null>(null);

  const [negocio, setNegocio] = useState<Record<string, string> | null>(null);
  const cargar = async () => {
    // Primero la pública: el servidor revisa ahí el último release de GitHub y actualiza la versión.
    setNegocio({ ...(await leerConfigPublica(true)).negocio });
    const d = await api<Datos>('/sistema/config');
    // Primera vez: el servidor de las apps es este mismo dominio (no se escribe a mano).
    // Primera vez: dominio y páginas legales salen de este mismo servidor (solo por https).
    if (window.location.protocol === 'https:') {
      if (d.movil && !d.movil.urlApi) d.movil = { ...d.movil, urlApi: dominioActual() };
      if (d.legal && !d.legal.urlPrivacidad) d.legal = { ...d.legal, urlPrivacidad: `${dominioActual()}/privacidad` };
      if (d.legal && !d.legal.urlTerminos) d.legal = { ...d.legal, urlTerminos: `${dominioActual()}/terminos` };
    }
    setCfg(d);
  };
  const guardarNegocio = async () => {
    setGuardando(true);
    setAviso(null);
    try { await api('/sistema/negocio', { method: 'PUT', body: negocio }); await leerConfigPublica(true); setAviso({ tono: 'ok', texto: 'Datos del negocio guardados: ya se ven en el ingreso y en los comprobantes.' }); }
    catch (e) { setAviso({ tono: 'danger', texto: e instanceof Error ? e.message : 'No se pudo guardar.' }); }
    finally { setGuardando(false); }
  };
  const cargaInicial = () => { setCargaError(null); cargar().catch((e) => setCargaError(e instanceof Error ? e.message : 'No se pudo cargar.')); };
  const cargarDispositivos = () => { setDispError(null); setDispositivos(null); api<Dispositivo[]>('/sistema/dispositivos').then(setDispositivos).catch((e) => setDispError(e.message)); };
  useEffect(() => { cargaInicial(); cargarDispositivos(); }, []);

  const campo = (s: string, k: string, v: unknown) => setCfg((c) => c && { ...c, [s]: { ...c[s], [k]: v } });
  // Vista previa en vivo de los colores mientras se elige; al salir sin guardar vuelve la marca guardada.
  const marcaVista = cfg?.marca;
  useEffect(() => { if (marcaVista) aplicarMarca(marcaVista as Parameters<typeof aplicarMarca>[0]); }, [marcaVista]);
  useEffect(() => () => { void leerConfigPublica().then((c) => aplicarMarca(c.marca)).catch(() => undefined); }, []);
  const elegirEstilo = (id: string) => { const t = TEMAS[ESTILOS[id].tema]; setCfg((c) => c && { ...c, marca: { ...c.marca, estilo: id, tema: ESTILOS[id].tema, colorPrimario: t.primario, colorAcento: t.acento } }); };
  const elegirTema = (id: string) => setCfg((c) => c && { ...c, marca: { ...c.marca, tema: id, colorPrimario: TEMAS[id].primario, colorAcento: TEMAS[id].acento } });

  const guardar = async (...secciones: string[]) => {
    setGuardando(true);
    setAviso(null);
    try {
      const limpio = (s: string) => s !== 'ingreso' ? cfg![s] : { ...cfg!.ingreso,
        pasos: ((cfg!.ingreso.pasos ?? []) as string[]).map((p) => p.trim()).filter(Boolean),
        beneficios: ((cfg!.ingreso.beneficios ?? []) as Array<{ titulo: string; texto: string }>).filter((b) => b.titulo.trim() || b.texto.trim()) };
      for (const s of secciones) await api(`/sistema/config/${s}`, { method: 'PUT', body: limpio(s) });
      await cargar();
      await leerConfigPublica(true);
      setAviso({ tono: 'ok', texto: 'Guardado. La web y las apps toman el cambio sin reinstalar ni desplegar.' });
    } catch (e) {
      setAviso({ tono: 'danger', texto: e instanceof Error ? e.message : 'No se pudo guardar.' });
    } finally {
      setGuardando(false);
    }
  };

  const [destinatario, setDestinatario] = useState('');
  const [avisoFe, setAvisoFe] = useState<{ tono: 'ok' | 'danger'; texto: string } | null>(null);
  const [avisoFirebase, setAvisoFirebase] = useState<{ tono: 'ok' | 'danger' | 'info'; texto: string } | null>(null);
  const probar = async (ruta: string, ok: (r: Record<string, unknown>) => string, body: Record<string, unknown> = {}) => {
    setAviso(null);
    try { setAviso({ tono: 'ok', texto: ok(await api(ruta, { method: 'POST', body })) }); }
    catch (e) { setAviso({ tono: 'danger', texto: e instanceof Error ? e.message : 'Falló la prueba.' }); }
  };

  if (!cfg) return (
    <>
      <Encabezado titulo="Configuración del sistema" />
      <Tarjeta>{cargaError ? <Vacio titulo="No se pudo cargar la configuración" detalle={cargaError} onReintentar={cargaInicial} /> : <PilaEsqueleto lineas={8} />}</Tarjeta>
    </>
  );
  const { marca, movil, legal, firebase, webhook, correo } = cfg as Record<string, Record<string, never>>;
  const facturacion = ((cfg as Record<string, unknown>).facturacion ?? {}) as Record<string, never>;
  const efactura = facturacion.proveedor === 'EFACTURA';
  // Prueba la dirección escrita, aunque no se haya guardado: no emite ningún comprobante.
  const probarFacturacion = async () => {
    setGuardando(true); setAvisoFe(null);
    try {
      const r = await api<{ ok: boolean; mensaje: string }>('/sistema/facturacion/probar', { method: 'POST', body: { url: facturacion.url } });
      setAvisoFe({ tono: r.ok ? 'ok' : 'danger', texto: r.mensaje });
    } catch (e) { setAvisoFe({ tono: 'danger', texto: e instanceof Error ? e.message : 'No se pudo probar.' }); } finally { setGuardando(false); }
  };
  const consultas = ((cfg as Record<string, unknown>).consultas ?? {}) as Record<string, never>;
  const whatsapp = ((cfg as Record<string, unknown>).whatsapp ?? {}) as Record<string, string>;
  // El resultado de subir un archivo se muestra junto a los botones (el aviso general queda arriba, fuera de la vista).
  const cargarFirebase = async (archivo: File | undefined, esperado: ArchivoFirebase) => {
    if (!archivo) return;
    setAvisoFirebase(null);
    try {
      const datos = await leerArchivoFirebase(archivo, esperado);
      const nuevo = { ...cfg!.firebase, ...datos };
      setCfg((c) => c && { ...c, firebase: nuevo });
      if (esperado !== 'cuenta') {
        setAvisoFirebase({ tono: 'info', texto: `${archivo.name} leído: se completaron ${Object.keys(datos).length} campos. Pulsa «Guardar Firebase».` });
        return;
      }
      // La cuenta de servicio se guarda en el acto (cifrada): no se pierde si se olvida «Guardar».
      await api('/sistema/config/firebase', { method: 'PUT', body: nuevo });
      await cargar();
      setAvisoFirebase({ tono: 'ok', texto: `Cuenta de servicio guardada y cifrada (${JSON.parse(datos.cuentaServicio).client_email}). Ya puedes enviar un push de prueba.` });
    } catch (e) { setAvisoFirebase({ tono: 'danger', texto: e instanceof Error ? e.message : 'Archivo no válido.' }); }
  };
  const ingreso = ((cfg as Record<string, unknown>).ingreso ?? {}) as { titulo?: string; bienvenida?: string; subtitulo?: string; mascota?: boolean; pasos?: string[]; beneficios?: Array<{ titulo: string; texto: string }> };
  const dev = ((cfg as Record<string, unknown>).desarrollador ?? {}) as { mostrar?: boolean; etiqueta?: string; nombre?: string; url?: string; logoId?: string | null; enIngreso?: boolean; enMenu?: boolean };
  const beneficios = Array.from({ length: 3 }, (_, i) => ingreso.beneficios?.[i] ?? { titulo: '', texto: '' });
  const desactualizados = dispositivos.filter((d) => d.desactualizada).length;

  return (
    <>
      <Encabezado titulo="Configuración del sistema"
        descripcion="Solo el Superadministrador. Cada cambio queda auditado; los secretos nunca se muestran después de guardarlos." />

      <Segmentado<Seccion> valor={tab} onChange={(v) => { setTab(v); setAviso(null); }} opciones={[
        { id: 'marca', etiqueta: 'Marca' }, { id: 'ingreso', etiqueta: 'Ingreso' }, { id: 'desarrollador', etiqueta: 'Desarrollador' }, { id: 'movil', etiqueta: 'App móvil' },
        { id: 'legal', etiqueta: 'Legal y soporte' }, { id: 'correo', etiqueta: 'Correo (SMTP)' }, { id: 'facturacion', etiqueta: 'SUNAT, RENIEC y WhatsApp' }, { id: 'integraciones', etiqueta: 'Integraciones' },
      ]} />

      {aviso && <div className={`aviso aviso--${aviso.tono}`} role="status"><span className="aviso__icono">{aviso.tono === 'danger' ? '!' : '✓'}</span><div><p>{aviso.texto}</p></div></div>}

      {tab === 'marca' && negocio && (
        <Tarjeta>
          <TarjetaTitulo titulo="Datos del negocio" subtitulo="Aparecen en la tarjeta de ingreso, en los comprobantes y en el contacto de la app" />
          <div className="form form--2col">
            {([['nombre', 'Nombre comercial'], ['ruc', 'RUC'], ['claim', 'Lema (tarjeta)'], ['representante', 'Representante'],
              ['telefono', 'Teléfono'], ['whatsapp', 'WhatsApp'], ['email', 'Correo'], ['direccion', 'Dirección']] as Array<[string, string]>).map(([k, l]) => (
              <Campo key={k} etiqueta={l}><input className="field__input" value={negocio[k] ?? ''} onChange={(e) => setNegocio({ ...negocio, [k]: e.target.value })} /></Campo>
            ))}
          </div>
          <div className="form__acciones"><Boton variant="primary" onClick={() => void guardarNegocio()} disabled={guardando}>Guardar datos del negocio</Boton></div>
        </Tarjeta>
      )}
      {tab === 'marca' && (
        <Tarjeta>
          <TarjetaTitulo titulo="Identidad" subtitulo="Logo y nombre que ven la pantalla de ingreso, el menú y la app" />
          <div className="form form--2col">
            <Campo etiqueta="Nombre de la app"><input className="field__input" maxLength={40} value={marca.nombreApp ?? ''} onChange={(e) => campo('marca', 'nombreApp', e.target.value)} /></Campo>
            <span />
            <div className="field field--ancho"><span className="field__label">Estilo de la web: cambia letra, esquinas, tarjetas y botones (la app móvil no cambia)</span>
              <div className="temas">{Object.entries(ESTILOS).map(([id, e]) => { const t = TEMAS[e.tema]; return (
                <button key={id} type="button" className={`tema tema--estilo est-${id} ${(marca.estilo ?? 'clasico') === id ? 'is-active' : ''}`} aria-pressed={(marca.estilo ?? 'clasico') === id} onClick={() => elegirEstilo(id)}>
                  <span className="tema__muestra"><i style={{ background: t.menu }} /><i style={{ background: t.primario }} /><i style={{ background: t.acento }} /><i style={{ background: t.fondo }} /></span>
                  <b>{e.nombre}</b><small>{e.descripcion}</small>
                </button>); })}</div>
              <span className="field__ayuda">Toca uno para ver toda la web con ese estilo y sus colores; abajo puedes cambiar solo los colores. Queda para todos al pulsar «Guardar marca».</span>
            </div>
            <div className="field field--ancho"><span className="field__label">Colores de la web</span>
              <div className="temas">{Object.entries(TEMAS).map(([id, t]) => (
                <button key={id} type="button" className={`tema ${(marca.tema ?? 'terracota') === id ? 'is-active' : ''}`} aria-pressed={(marca.tema ?? 'terracota') === id} onClick={() => elegirTema(id)}>
                  <span className="tema__muestra"><i style={{ background: t.menu }} /><i style={{ background: t.primario }} /><i style={{ background: t.acento }} /><i style={{ background: t.fondo }} /></span>
                  <b>{t.nombre}</b>
                </button>))}</div>
              <span className="field__ayuda">Toca uno para verlo en toda la web; queda para todos al pulsar «Guardar marca». Luego puedes afinar el principal y el acento abajo.</span>
            </div>
            <Campo etiqueta="Color principal"><input className="field__input field__color" type="color" value={marca.colorPrimario ?? PALETA.primario} onChange={(e) => campo('marca', 'colorPrimario', e.target.value.toUpperCase())} /></Campo>
            <Campo etiqueta="Color de acento"><input className="field__input field__color" type="color" value={marca.colorAcento ?? PALETA.acento} onChange={(e) => campo('marca', 'colorAcento', e.target.value.toUpperCase())} /></Campo>
            <Campo etiqueta="Color de tarjetas"><input className="field__input field__color" type="color" value={marca.colorTarjeta ?? PALETA.tarjeta} onChange={(e) => campo('marca', 'colorTarjeta', e.target.value.toUpperCase())} /></Campo>
            <span />
            <p className="dialogo__nota" style={{ gridColumn: '1 / -1' }}>
              El color principal pinta botones, el menú activo y las selecciones de toda la web; los tonos suaves salen solos de él.
              Texto sobre el principal: {textoSobre(marca.colorPrimario ?? PALETA.primario) === '#FFFFFF' ? 'blanco' : 'oscuro'} (contraste {contraste(marca.colorPrimario ?? PALETA.primario, textoSobre(marca.colorPrimario ?? PALETA.primario)).toFixed(1)}:1; mínimo legible 4.5).{' '}
              <button type="button" className="enlace" onClick={() => { elegirTema('terracota'); campo('marca', 'colorTarjeta', PALETA.tarjeta); }}>Volver a la paleta Dermofarm</button>
            </p>
            <SubirImagen etiqueta="Logo (PNG transparente, horizontal)" id={marca.logoId} onId={(id) => campo('marca', 'logoId', id)} onError={(t) => setAviso({ tono: 'danger', texto: t })} />
            <SubirImagen etiqueta="Ícono de la app (cuadrado, 1024×1024)" id={marca.iconoId} cuadrado onId={(id) => campo('marca', 'iconoId', id)} onError={(t) => setAviso({ tono: 'danger', texto: t })} />
          </div>
          <p className="dialogo__nota">El ícono que aparece en la pantalla del celular lo fija la tienda al publicar cada versión; este ícono se usa dentro de la app y para generar el de la próxima publicación.</p>
          <div className="form__acciones"><Boton variant="primary" onClick={() => void guardar('marca')} disabled={guardando}>Guardar marca</Boton></div>
        </Tarjeta>
      )}

      {tab === 'marca' && (
        <Tarjeta>
          <TarjetaTitulo titulo="Fondos de la pantalla de ingreso" subtitulo="Fotos que rotan detrás de la tarjeta, en este orden. Sin fotos se ve el fondo con los colores de la marca."
            accion={<Insignia tono="info">{(marca.fondosIngreso as string[] | undefined)?.length ?? 0} / {MAX_FONDOS}</Insignia>} />
          <EditorFondos ids={(marca.fondosIngreso as string[] | undefined) ?? []} onIds={(ids) => campo('marca', 'fondosIngreso', ids)} onError={(t) => setAviso({ tono: 'danger', texto: t })} />
          <div className="form form--2col">
            <Campo etiqueta="Segundos por fondo (3 a 30)">
              <InputNumero className="field__input" min={3} max={30} step={1} valor={(marca.fondoSegundos as number | undefined) ?? 7} onValor={(n) => campo('marca', 'fondoSegundos', n === '' ? 7 : n)} />
            </Campo>
          </div>
          <p className="dialogo__nota">Elige fotos con el centro despejado: ahí va la tarjeta (el recuadro claro de cada foto muestra lo que queda tapado). Se reducen solas antes de subirlas.</p>
          <div className="form__acciones"><Boton variant="primary" onClick={() => void guardar('marca')} disabled={guardando}>Guardar fondos</Boton></div>
        </Tarjeta>
      )}

      {tab === 'ingreso' && (
        <Tarjeta>
          <TarjetaTitulo titulo="Pantalla de ingreso" subtitulo="Textos y mascota. El logo, los colores y las fotos de fondo se cambian en «Marca»." />
          <div className="form form--2col">
            <Campo etiqueta="Saludo (sobre el formulario)"><input className="field__input" maxLength={40} value={ingreso.bienvenida ?? ''} onChange={(e) => campo('ingreso', 'bienvenida', e.target.value)} /></Campo>
            <Campo etiqueta="Texto debajo del saludo"><input className="field__input" maxLength={120} value={ingreso.subtitulo ?? ''} onChange={(e) => campo('ingreso', 'subtitulo', e.target.value)} /></Campo>
            <Campo etiqueta="Mensaje principal" ancho><input className="field__input" maxLength={140} value={ingreso.titulo ?? ''} onChange={(e) => campo('ingreso', 'titulo', e.target.value)} /></Campo>
            <Campo etiqueta="Pasos, separados por comas (hasta 5; vacío = no se muestran)" ancho>
              <input className="field__input" value={(ingreso.pasos ?? []).join(',')} onChange={(e) => campo('ingreso', 'pasos', e.target.value ? e.target.value.split(',').slice(0, 5) : [])} />
            </Campo>
            {beneficios.flatMap((b, i) => (['titulo', 'texto'] as const).map((k) => (
              <Campo key={i + k} etiqueta={k === 'titulo' ? `Beneficio ${i + 1}` : 'Detalle'}>
                <input className="field__input" maxLength={k === 'titulo' ? 40 : 70} value={b[k]} onChange={(e) => campo('ingreso', 'beneficios', beneficios.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)))} />
              </Campo>)))}
            <label className="check field--ancho"><input type="checkbox" checked={ingreso.mascota !== false} onChange={(e) => campo('ingreso', 'mascota', e.target.checked)} /> Mostrar la mascota</label>
          </div>
          <div className="form__acciones"><Boton variant="primary" onClick={() => void guardar('ingreso')} disabled={guardando}>Guardar ingreso</Boton></div>
        </Tarjeta>
      )}

      {tab === 'desarrollador' && (
        <Tarjeta>
          <TarjetaTitulo titulo="Crédito del desarrollador" subtitulo="Quién hizo el sistema. Al tocarlo se abre su página web en otra pestaña." />
          <div className="form form--2col">
            <label className="check field--ancho"><input type="checkbox" checked={!!dev.mostrar} onChange={(e) => campo('desarrollador', 'mostrar', e.target.checked)} /> Mostrar el crédito</label>
            <Campo etiqueta="Texto previo"><input className="field__input" maxLength={40} value={dev.etiqueta ?? ''} onChange={(e) => campo('desarrollador', 'etiqueta', e.target.value)} /></Campo>
            <Campo etiqueta="Nombre"><input className="field__input" maxLength={60} value={dev.nombre ?? ''} onChange={(e) => campo('desarrollador', 'nombre', e.target.value)} /></Campo>
            <Campo etiqueta="Página web" ancho><input className="field__input" type="url" placeholder="https://…" value={dev.url ?? ''} onChange={(e) => campo('desarrollador', 'url', e.target.value.trim())} /></Campo>
            <SubirImagen etiqueta="Logo (opcional; reemplaza al nombre)" id={dev.logoId ?? null} onId={(id) => campo('desarrollador', 'logoId', id)} onError={(t) => setAviso({ tono: 'danger', texto: t })} />
            <div className="field"><span className="field__label">Dónde aparece</span>
              <label className="check"><input type="checkbox" checked={!!dev.enIngreso} onChange={(e) => campo('desarrollador', 'enIngreso', e.target.checked)} /> Pantalla de ingreso</label>
              <label className="check"><input type="checkbox" checked={!!dev.enMenu} onChange={(e) => campo('desarrollador', 'enMenu', e.target.checked)} /> Menú lateral, dentro del sistema</label>
            </div>
          </div>
          <div className="form__acciones"><Boton variant="primary" onClick={() => void guardar('desarrollador')} disabled={guardando}>Guardar crédito</Boton></div>
        </Tarjeta>
      )}

      {tab === 'movil' && (
        <div className="pila">
          <ActivacionApp urlApi={String(movil.urlApi ?? '')} />
          <Tarjeta>
            <TarjetaTitulo titulo="Control de versiones" subtitulo="La app consulta esto al abrir. Por debajo de la mínima, obliga a actualizar." />
            <div className="form form--2col">
              <Campo etiqueta="Última versión publicada"><input className="field__input mono" placeholder="1.2.0" value={movil.versionActual ?? ''} onChange={(e) => campo('movil', 'versionActual', e.target.value.trim())} /></Campo>
              <Campo etiqueta="Versión mínima permitida"><input className="field__input mono" placeholder="1.1.0" value={movil.versionMinima ?? ''} onChange={(e) => campo('movil', 'versionMinima', e.target.value.trim())} /></Campo>
              <Campo etiqueta="Repositorio que compila la APK (GitHub)" ancho>
                <input className="field__input mono" placeholder="dueño/repositorio" value={movil.repoGithub ?? ''} onChange={(e) => campo('movil', 'repoGithub', e.target.value.trim())} />
              </Campo>
              <Campo etiqueta={`Token de GitHub · secreto · ${movil.tokenGithub === '••••••••' ? 'guardado y cifrado ✓' : movil.tokenGithub ? 'sin guardar' : 'falta'}`} ancho>
                <input className="field__input mono" type="password" autoComplete="off" placeholder="github_pat_…" value={movil.tokenGithub ?? ''} onChange={(e) => campo('movil', 'tokenGithub', e.target.value.trim())} />
              </Campo>
              <p className="dialogo__nota field--ancho">Con el token, cada vez que cambia el dominio (túnel nuevo o cambio aquí) el sistema lo publica en el repositorio y las apps instaladas se mudan solas al abrir, sin que nadie haga nada. Créalo en GitHub → Settings → Developer settings → Fine-grained tokens, solo para este repositorio y con permiso «Contents: Read and write».</p>
              <p className="dialogo__nota field--ancho">Con el repositorio indicado, cada APK que compila GitHub se detecta sola: la versión y el enlace de Android se actualizan aquí y los teléfonos reciben el aviso de actualización. La versión mínima la decides tú (obliga a actualizar).</p>
              <Campo etiqueta="Enlace Android (Google Play o APK)"><input className="field__input" type="url" placeholder="https://play.google.com/store/apps/details?id=…" value={movil.urlAndroid ?? ''} onChange={(e) => campo('movil', 'urlAndroid', e.target.value.trim())} /></Campo>
              <Campo etiqueta="Enlace App Store"><input className="field__input" type="url" placeholder="https://apps.apple.com/app/id…" value={movil.urlIos ?? ''} onChange={(e) => campo('movil', 'urlIos', e.target.value.trim())} /></Campo>
              <div className="field field--ancho">
                <span className="field__label field__label--fila">Dominio del servidor (API)
                  {String(movil.urlApi ?? '').replace(/\/api\/v1$/, '') === dominioActual() && <Insignia tono="ok" punto>Dominio detectado automáticamente</Insignia>}</span>
                <div className="campo-boton">
                  <input className="field__input mono" type="url" placeholder="https://miempresa.com" value={String(movil.urlApi ?? '').replace(/\/api\/v1$/, '')}
                    onChange={(e) => campo('movil', 'urlApi', e.target.value.trim())} />
                  <Boton onClick={() => campo('movil', 'urlApi', dominioActual())}>Restablecer a dominio actual</Boton>
                </div>
                <p className="dialogo__nota">Se completa solo con el dominio de este servidor y la APK se compila con él. Cámbialo solo si las apps deben conectarse por otra dirección (por ejemplo un túnel de pruebas o una mudanza): las apps instaladas lo leen al abrir y se cambian solas. Escribe <code>https://</code> y sin <code>/api</code> al final.</p>
              </div>
              <Campo etiqueta="Mensaje al pedir actualización" ancho><input className="field__input" maxLength={200} value={movil.mensajeActualizacion ?? ''} onChange={(e) => campo('movil', 'mensajeActualizacion', e.target.value)} /></Campo>
            </div>
            <div className="form__acciones"><Boton variant="primary" onClick={() => void guardar('movil')} disabled={guardando}>Guardar versiones</Boton></div>
          </Tarjeta>

          <Tarjeta>
            <TarjetaTitulo titulo="Módulos de la app" subtitulo="Activa o apaga secciones para todos los teléfonos. Cada usuario además solo ve lo que su rol permite."
              accion={<Insignia tono="info">{MODULOS.filter(([id]) => (movil.modulos as Record<string, boolean> | undefined)?.[id] !== false).length} / {MODULOS.length} activos</Insignia>} />
            <div className="modulos">
              {MODULOS.map(([id, nombre, desc]) => {
                const activo = (movil.modulos as Record<string, boolean> | undefined)?.[id] !== false;
                return (
                  <label key={id} className={`modulo ${activo ? 'is-on' : ''}`}>
                    <span><b>{nombre}</b><small>{desc}</small></span>
                    <input type="checkbox" role="switch" className="interruptor" checked={activo}
                      onChange={(e) => campo('movil', 'modulos', { ...(movil.modulos as Record<string, boolean> ?? {}), [id]: e.target.checked })} />
                  </label>
                );
              })}
            </div>
            <div className="form__acciones"><Boton variant="primary" onClick={() => void guardar('movil')} disabled={guardando}>Guardar módulos</Boton></div>
          </Tarjeta>

          <Tarjeta padding="none">
            <div className="card__head card__head--padded">
              <div><h3 className="card__title">Dispositivos conectados</h3>
                <p className="card__sub">{dispositivos.length} instalaciones · {desactualizados} por debajo de la versión mínima</p></div>
            </div>
            {dispError ? <Vacio titulo="No se pudo cargar" detalle={dispError} onReintentar={cargarDispositivos} />
              : listaDisp === null ? <TablaEsqueleto columnas={5} filas={3} />
              : dispositivos.length === 0 ? <Vacio titulo="Aún no hay dispositivos" detalle="Aparecen cuando alguien abre la app móvil." icono="user" /> : (
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Usuario</th><th>Plataforma</th><th>Versión</th><th>Push</th><th className="t-right">Último uso</th></tr></thead>
                <tbody>{dispositivos.map((d, i) => (
                  <tr key={i}>
                    <td><div className="celda-doble"><strong>{d.nombre}</strong><span>@{d.usuario}</span></div></td>
                    <td>{d.plataforma === 'ios' ? 'iOS' : d.plataforma === 'android' ? 'Android' : 'Web'}</td>
                    <td><span className="mono">{d.version_app}</span> {d.desactualizada && <Insignia tono="danger">Desactualizada</Insignia>}</td>
                    <td>{d.push ? <Insignia tono="ok">Sí</Insignia> : <Insignia>No</Insignia>}</td>
                    <td className="t-right t-muted">{relativa(d.ultimo_uso)}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </Tarjeta>
        </div>
      )}

      {tab === 'legal' && (
        <Tarjeta>
          <TarjetaTitulo titulo="Legal y soporte" subtitulo="Apple y Google exigen una política de privacidad pública y un contacto de soporte" />
          <div className="form form--2col">
            <p className="dialogo__nota field--ancho">El sistema publica estas páginas en <a href="/privacidad" target="_blank" rel="noreferrer">/privacidad</a> y <a href="/terminos" target="_blank" rel="noreferrer">/terminos</a> con los datos del negocio. Usa esos enlaces en Google Play y App Store, o pon los de tu propia web.</p>
            <Campo etiqueta="Política de privacidad (URL)"><input className="field__input" type="url" placeholder="https://www.dermofarm.pe/privacidad" value={legal.urlPrivacidad ?? ''} onChange={(e) => campo('legal', 'urlPrivacidad', e.target.value.trim())} /></Campo>
            <Campo etiqueta="Términos y condiciones (URL)"><input className="field__input" type="url" placeholder="https://www.dermofarm.pe/terminos" value={legal.urlTerminos ?? ''} onChange={(e) => campo('legal', 'urlTerminos', e.target.value.trim())} /></Campo>
            <Campo etiqueta="Correo de soporte"><input className="field__input" type="email" value={legal.correoSoporte ?? ''} onChange={(e) => campo('legal', 'correoSoporte', e.target.value.trim())} /></Campo>
            <span />
            <Campo etiqueta="Texto de la política de privacidad (vacío = texto base según la Ley 29733)" ancho>
              <textarea className="field__input" rows={10} value={legal.textoPrivacidad ?? ''} placeholder="Deja vacío para usar el texto base con los datos del negocio, o pega aquí el tuyo." onChange={(e) => campo('legal', 'textoPrivacidad', e.target.value)} />
            </Campo>
            <Campo etiqueta="Texto de términos y condiciones (vacío = texto base)" ancho>
              <textarea className="field__input" rows={10} value={legal.textoTerminos ?? ''} placeholder="Deja vacío para usar el texto base, o pega aquí el tuyo." onChange={(e) => campo('legal', 'textoTerminos', e.target.value)} />
            </Campo>
          </div>
          <div className="form__acciones">
            <Boton onClick={() => void Promise.all(['privacidad', 'terminos'].map((d) => fetch(urlApi(`/legal/${d}`)).then((r) => r.json())))
              .then(([p, t]) => setCfg((c) => c && { ...c, legal: { ...c.legal, textoPrivacidad: c.legal.textoPrivacidad || p.texto, textoTerminos: c.legal.textoTerminos || t.texto } }))}>Cargar texto base para editar</Boton>
            <Boton variant="primary" onClick={() => void guardar('legal')} disabled={guardando}>Guardar</Boton>
          </div>
        </Tarjeta>
      )}

      {tab === 'correo' && (
        <Tarjeta>
          <TarjetaTitulo titulo="Servidor de correo (SMTP)" subtitulo="Lo usa la recuperación de contraseña y los avisos. Gmail, Outlook, Zoho, Amazon SES, tu hosting…"
            accion={<Insignia tono={correo.habilitado ? 'ok' : 'neutral'} punto>{correo.habilitado ? 'Activo' : 'Inactivo'}</Insignia>} />
          <div className="form form--2col">
            <label className="check field--ancho"><input type="checkbox" checked={!!correo.habilitado} onChange={(e) => campo('correo', 'habilitado', e.target.checked)} /> Enviar correos</label>
            <Campo etiqueta="Servidor (host)"><input className="field__input mono" placeholder="smtp.gmail.com" value={correo.host ?? ''} onChange={(e) => campo('correo', 'host', e.target.value.trim())} /></Campo>
            <Campo etiqueta="Puerto"><input className="field__input mono" type="number" min={1} max={65535} value={correo.puerto ?? 587} onChange={(e) => campo('correo', 'puerto', Number(e.target.value))} /></Campo>
            <label className="check field--ancho"><input type="checkbox" checked={!!correo.seguro} onChange={(e) => campo('correo', 'seguro', e.target.checked)} /> Conexión SSL directa (puerto 465). Con 587 se usa STARTTLS automáticamente.</label>
            <Campo etiqueta="Usuario"><input className="field__input" autoComplete="off" value={correo.usuario ?? ''} onChange={(e) => campo('correo', 'usuario', e.target.value.trim())} /></Campo>
            <Campo etiqueta="Contraseña · secreta"><input className="field__input" type="password" autoComplete="new-password" value={correo.clave ?? ''} onChange={(e) => campo('correo', 'clave', e.target.value)} /></Campo>
            <Campo etiqueta="Correo remitente"><input className="field__input" type="email" placeholder="no-responder@dermofarm.pe" value={correo.remitente ?? ''} onChange={(e) => campo('correo', 'remitente', e.target.value.trim())} /></Campo>
            <Campo etiqueta="Nombre del remitente"><input className="field__input" value={correo.nombreRemitente ?? ''} onChange={(e) => campo('correo', 'nombreRemitente', e.target.value)} /></Campo>
          </div>
          <p className="dialogo__nota">Con Gmail usa una «contraseña de aplicación» (no la de tu cuenta). La prueba se envía al correo de tu perfil.</p>
          <div className="form__acciones">
            <Boton onClick={() => void probar('/sistema/correo/probar', (r) => `Correo de prueba enviado a ${r.para}.`)}>Enviarme una prueba</Boton>
            <Boton variant="primary" onClick={() => void guardar('correo')} disabled={guardando}>Guardar correo</Boton>
          </div>
        </Tarjeta>
      )}

      {tab === 'facturacion' && (
        <div className="pila">
          <Tarjeta>
            <TarjetaTitulo titulo="Facturación electrónica" subtitulo="Proveedor OSE/PSE que envía boletas, facturas y notas de crédito a SUNAT. Cambiar de proveedor no toca el punto de venta."
              accion={<Insignia tono={facturacion.proveedor && facturacion.proveedor !== 'SIMULADO' ? 'ok' : 'warn'} punto>{facturacion.proveedor === 'NUBEFACT' ? 'Nubefact' : facturacion.proveedor === 'EFACTURA' ? 'EFactura' : 'Simulado'}</Insignia>} />
            <fieldset className="gcampos">
              <legend>Conexión</legend>
              <Campo etiqueta="Proveedor"><select className="field__input" value={facturacion.proveedor ?? 'SIMULADO'} onChange={(e) => campo('facturacion', 'proveedor', e.target.value)}>
                <option value="SIMULADO">Simulado (no envía a SUNAT)</option><option value="NUBEFACT">Nubefact</option><option value="EFACTURA">EFactura (Imagina)</option></select></Campo>
              <Campo etiqueta="Ambiente"><select className="field__input" value={facturacion.ambiente ?? 'PRUEBAS'} onChange={(e) => campo('facturacion', 'ambiente', e.target.value)}>
                <option value="PRUEBAS">Pruebas (beta)</option><option value="PRODUCCION">Producción</option></select></Campo>
              <div className="gcampos__2"><Campo etiqueta="Envío de boletas a SUNAT"><select className="field__input" value={facturacion.envioBoletas ?? 'AL_CIERRE'} onChange={(e) => campo('facturacion', 'envioBoletas', e.target.value)}>
                <option value="AL_CIERRE">Al cerrar la caja (se pueden anular antes)</option><option value="INMEDIATO">Al momento de cobrar</option></select></Campo></div>
              <div className="gcampos__2"><Campo etiqueta={efactura ? 'URL del servicio' : 'URL de la API (ruta de tu cuenta)'}><input className="field__input mono" placeholder={efactura ? 'https://…/EfacturaWs.asmx' : 'https://api.nubefact.com/api/v1/…'} value={facturacion.url ?? ''} onChange={(e) => campo('facturacion', 'url', e.target.value.trim())} /></Campo></div>
              {!efactura && <div className="gcampos__4"><Campo etiqueta="Token · secreto"><input className="field__input" type="password" autoComplete="new-password" value={facturacion.token ?? ''} onChange={(e) => campo('facturacion', 'token', e.target.value)} /></Campo></div>}
            </fieldset>
            <fieldset className="gcampos">
              <legend>Excel del contador</legend>
              <Campo etiqueta="Comprobantes"><select className="field__input" value={facturacion.contadorTipos ?? 'TODOS'} onChange={(e) => campo('facturacion', 'contadorTipos', e.target.value)}><option value="TODOS">Boletas, facturas y notas</option><option value="FACTURAS">Solo facturas</option></select></Campo>
              <Campo etiqueta="Anulados"><select className="field__input" value={facturacion.contadorAnuladas ?? 'CERO'} onChange={(e) => campo('facturacion', 'contadorAnuladas', e.target.value)}><option value="CERO">Se listan en cero</option><option value="OMITIR">No se listan</option></select></Campo>
              <Campo etiqueta="Razón social"><select className="field__input" value={facturacion.contadorNombre ?? 'COMPLETO'} onChange={(e) => campo('facturacion', 'contadorNombre', e.target.value)}><option value="COMPLETO">Completa</option><option value="CORTO">Hasta 50 letras</option></select></Campo>
              <Campo etiqueta="Fila de totales"><select className="field__input" value={facturacion.contadorTotales ?? 'NO'} onChange={(e) => campo('facturacion', 'contadorTotales', e.target.value)}><option value="NO">Sin totales</option><option value="SI">Con totales al final</option></select></Campo>
            </fieldset>
            {efactura && <>
              <fieldset className="gcampos">
                <legend>Datos del emisor</legend>
                {([['razonSocial', 'Razón social', 2], ['nombreComercial', 'Nombre comercial', 2], ['direccion', 'Dirección fiscal', 4], ['departamento', 'Departamento', 1], ['provincia', 'Provincia', 1], ['distrito', 'Distrito', 1], ['ubigeo', 'Ubigeo (6 dígitos)', 1]] as const)
                  .map(([k, txt, n]) => <div key={k} className={`gcampos__${n}`}><Campo etiqueta={txt}><input className="field__input" autoComplete="off" value={facturacion[k] ?? ''} onChange={(e) => campo('facturacion', k, e.target.value)} /></Campo></div>)}
              </fieldset>
              <fieldset className="gcampos">
                <legend>Acceso</legend>
                {facturacion.ambiente !== 'PRODUCCION' && <div className="gcampos__2"><Campo etiqueta="RUC de pruebas (vacío: el de la empresa)"><input className="field__input mono" inputMode="numeric" maxLength={11} value={facturacion.rucPruebas ?? ''} onChange={(e) => campo('facturacion', 'rucPruebas', e.target.value.replace(/\D/g, ''))} /></Campo></div>}
                <Campo etiqueta="Usuario SOL"><input className="field__input" autoComplete="off" value={facturacion.usuarioSol ?? ''} onChange={(e) => campo('facturacion', 'usuarioSol', e.target.value)} /></Campo>
                <Campo etiqueta="Clave SOL · secreto"><input className="field__input" type="password" autoComplete="new-password" value={facturacion.claveSol ?? ''} onChange={(e) => campo('facturacion', 'claveSol', e.target.value)} /></Campo>
              </fieldset>
            </>}
            <p className="dialogo__nota">{efactura ? 'El proveedor debe habilitar antes el RUC. La clave SOL solo se envía por https: con la dirección de pruebas (http) no se manda.'
              : facturacion.proveedor === 'NUBEFACT' ? 'Antes de vender de verdad, prueba con el ambiente beta de tu proveedor.' : <>Con «Simulado» los comprobantes salen como aceptados pero <b>no tienen validez</b>.</>}</p>
            {avisoFe && <div className={`aviso aviso--${avisoFe.tono}`} role="status" style={{ marginTop: 10 }}><span className="aviso__icono">{avisoFe.tono === 'danger' ? '!' : '✓'}</span><div><p>{avisoFe.texto}</p></div></div>}
            <div className="form__acciones">
              {efactura && <Boton icono="sync" onClick={() => void probarFacturacion()} disabled={guardando || !facturacion.url}>Probar conexión</Boton>}
              <Boton variant="primary" onClick={() => void guardar('facturacion')} disabled={guardando}>Guardar facturación</Boton></div>
          </Tarjeta>
          <Tarjeta>
            <TarjetaTitulo titulo="Consulta de DNI y RUC" subtitulo="Autocompleta nombres y razón social en el punto de venta. Primero busca en lo propio y en el padrón SUNAT; el proveedor externo es solo para lo que falte." />
            <div className="form form--2col">
              <Campo etiqueta="Proveedor"><select className="field__input" value={consultas.proveedor ?? 'NINGUNO'} onChange={(e) => campo('consultas', 'proveedor', e.target.value)}>
                <option value="NINGUNO">Ninguno (padrón SUNAT, guardados y manual)</option><option value="HTTP">Servicio externo (HTTP)</option><option value="SIMULADO">Simulado (solo pruebas)</option></select></Campo>
              <Campo etiqueta="Días de caché"><input className="field__input" type="number" min={1} max={365} value={consultas.diasCache ?? 30} onChange={(e) => campo('consultas', 'diasCache', Number(e.target.value))} /></Campo>
              <Campo etiqueta="URL del servicio"><input className="field__input mono" placeholder="https://…/reniec/{tipo}?numero={numero}" value={consultas.url ?? ''} onChange={(e) => campo('consultas', 'url', e.target.value.trim())} /></Campo>
              <Campo etiqueta="Token · secreto"><input className="field__input" type="password" autoComplete="new-password" value={consultas.token ?? ''} onChange={(e) => campo('consultas', 'token', e.target.value)} /></Campo>
              {/* Respaldos: si el principal falla o se queda sin cuota gratis, se pregunta al siguiente. */}
              <Campo etiqueta="Respaldo 1 · URL"><input className="field__input mono" placeholder="Opcional" value={consultas.url2 ?? ''} onChange={(e) => campo('consultas', 'url2', e.target.value.trim())} /></Campo>
              <Campo etiqueta="Respaldo 1 · token"><input className="field__input" type="password" autoComplete="new-password" value={consultas.token2 ?? ''} onChange={(e) => campo('consultas', 'token2', e.target.value)} /></Campo>
              <Campo etiqueta="Respaldo 2 · URL"><input className="field__input mono" placeholder="Opcional" value={consultas.url3 ?? ''} onChange={(e) => campo('consultas', 'url3', e.target.value.trim())} /></Campo>
              <Campo etiqueta="Respaldo 2 · token"><input className="field__input" type="password" autoComplete="new-password" value={consultas.token3 ?? ''} onChange={(e) => campo('consultas', 'token3', e.target.value)} /></Campo>
            </div>
            <p className="dialogo__nota">Orden de búsqueda: lo ya guardado → tus clientes y pacientes → padrón SUNAT local → proveedor principal → respaldos. Todo lo encontrado queda guardado: el mismo documento no se vuelve a pedir afuera. En la URL puedes usar {'{tipo}'} (dni/ruc) y {'{numero}'}.</p>
            <p className="dialogo__nota">Los datos de RENIEC son datos personales (Ley N.° 29733): úsalos solo para emitir el comprobante y registrar al paciente.</p>
            <div className="form__acciones"><Boton variant="primary" onClick={() => void guardar('consultas')} disabled={guardando}>Guardar consultas</Boton></div>
          </Tarjeta>
          <PadronSunat />
          <Tarjeta>
            <TarjetaTitulo titulo="Plantillas de WhatsApp" subtitulo="Se abren con wa.me desde el sistema y quedan registradas en la ficha. Variables: {paciente} {nombre} {referencia} {agencia} {monto}." />
            <div className="form">
              {([['PREPARACION_LISTA', 'Preparación lista'], ['COMPROBANTE', 'Envío de comprobante'], ['COTIZACION', 'Envío de cotización'], ['RECORDATORIO', 'Recordatorio de recompra']] as const).map(([k, t]) => (
                <Campo key={k} etiqueta={t}><textarea className="field__input" rows={2} maxLength={700} value={whatsapp[k] ?? ''} onChange={(e) => campo('whatsapp', k, e.target.value)} /></Campo>))}
            </div>
            <p className="dialogo__nota">Avisos y recordatorios solo a pacientes que aceptaron WhatsApp. Para respuestas y estados de entrega se necesita la Cloud API de Meta con plantillas aprobadas.</p>
            <div className="form__acciones"><Boton variant="primary" onClick={() => void guardar('whatsapp')} disabled={guardando}>Guardar plantillas</Boton></div>
          </Tarjeta>
        </div>
      )}

      {tab === 'integraciones' && (
        <div className="pila">
          <Tarjeta>
            <TarjetaTitulo titulo="Firebase · notificaciones push" subtitulo="Firebase Console → Configuración del proyecto. La app lee estos datos al abrir: no hace falta recompilarla."
              accion={<Insignia tono={firebase.habilitado ? 'ok' : 'neutral'} punto>{firebase.habilitado ? 'Activo' : 'Inactivo'}</Insignia>} />
            <div className="form form--2col">
              <label className="check"><input type="checkbox" checked={!!firebase.habilitado} onChange={(e) => campo('firebase', 'habilitado', e.target.checked)} /> Enviar notificaciones push</label>
              <span />
              <div className="field field--ancho">
                <span className="field__label">Subir archivos de Firebase (se leen aquí y completan los campos)</span>
                <div className="subida-firebase">
                  <label className="btn btn--secondary btn--sm">google-services.json (Android)<input type="file" accept=".json,application/json" hidden onChange={(e) => { void cargarFirebase(e.target.files?.[0], 'android'); e.target.value = ''; }} /></label>
                  <label className="btn btn--secondary btn--sm">GoogleService-Info.plist (iOS)<input type="file" accept=".plist" hidden onChange={(e) => { void cargarFirebase(e.target.files?.[0], 'ios'); e.target.value = ''; }} /></label>
                  <label className="btn btn--secondary btn--sm">Cuenta de servicio (.json)<input type="file" accept=".json,application/json" hidden onChange={(e) => { void cargarFirebase(e.target.files?.[0], 'cuenta'); e.target.value = ''; }} /></label>
                </div>
                {avisoFirebase && <div className={`aviso aviso--${avisoFirebase.tono}`} role="status" style={{ marginTop: 10 }}><span className="aviso__icono">{avisoFirebase.tono === 'danger' ? '!' : '✓'}</span><div><p>{avisoFirebase.texto}</p></div></div>}
              </div>
              <Campo etiqueta="Project ID"><input className="field__input mono" value={firebase.projectId ?? ''} onChange={(e) => campo('firebase', 'projectId', e.target.value.trim())} /></Campo>
              <Campo etiqueta="Sender ID"><input className="field__input mono" value={firebase.senderId ?? ''} onChange={(e) => campo('firebase', 'senderId', e.target.value.trim())} /></Campo>
              <Campo etiqueta="API key (pública)"><input className="field__input mono" value={firebase.apiKey ?? ''} onChange={(e) => campo('firebase', 'apiKey', e.target.value.trim())} /></Campo>
              <span />
              <Campo etiqueta="App ID Android"><input className="field__input mono" placeholder="1:123:android:abc" value={firebase.appIdAndroid ?? ''} onChange={(e) => campo('firebase', 'appIdAndroid', e.target.value.trim())} /></Campo>
              <Campo etiqueta="App ID iOS"><input className="field__input mono" placeholder="1:123:ios:abc" value={firebase.appIdIos ?? ''} onChange={(e) => campo('firebase', 'appIdIos', e.target.value.trim())} /></Campo>
              <div className="guia field--ancho">
                <b>Dos archivos distintos, ambos de Firebase Console → ⚙ Configuración del proyecto:</b>
                <ol>
                  <li><b>google-services.json</b> (pestaña General → tu app Android): identifica la app; con él los teléfonos se registran para recibir avisos.</li>
                  <li><b>Cuenta de servicio</b> (pestaña Cuentas de servicio → «Generar nueva clave privada»): es la llave con la que <i>este servidor</i> envía los avisos. Sin ella se envían 0. Se guarda cifrada.</li>
                </ol>
                <span>Después, cada persona debe abrir la app, iniciar sesión y aceptar el permiso de notificaciones: su teléfono aparece con Push «Sí» en App móvil → Dispositivos.</span>
              </div>
              <Campo etiqueta={`Cuenta de servicio (JSON) · secreta · ${firebase.cuentaServicio === '••••••••' ? 'guardada y cifrada ✓' : firebase.cuentaServicio ? 'sin guardar' : 'falta'}`} ancho>
                <textarea className="field__input mono" rows={4} spellCheck={false} placeholder='{"type":"service_account","project_id":"…","private_key":"…","client_email":"…"}'
                  value={firebase.cuentaServicio ?? ''} onChange={(e) => campo('firebase', 'cuentaServicio', e.target.value)} />
              </Campo>
            </div>
            <div className="form__acciones form__acciones--entre">
              <div className="campo-boton">
                <input className="field__input" placeholder="Usuario o correo (vacío = tú)" aria-label="Enviar la prueba a" title="Enviar la prueba a" value={destinatario} onChange={(e) => setDestinatario(e.target.value)} />
                <Boton onClick={() => void probar('/sistema/push/probar', (r) => `Push enviado a ${r.enviados} teléfono(s) de ${r.destinatario}.`, { destinatario })}>Enviar push de prueba</Boton>
              </div>
              <Boton variant="primary" onClick={() => void guardar('firebase')} disabled={guardando}>Guardar Firebase</Boton>
            </div>
          </Tarjeta>

          <Tarjeta>
            <TarjetaTitulo titulo="Webhook" subtitulo="Avisa a otro sistema (ERP, contabilidad, WhatsApp) en cada evento. Cuerpo firmado con HMAC-SHA256 en X-Dermofarm-Firma."
              accion={<Insignia tono={webhook.habilitado ? 'ok' : 'neutral'} punto>{webhook.habilitado ? 'Activo' : 'Inactivo'}</Insignia>} />
            <div className="form form--2col">
              <label className="check"><input type="checkbox" checked={!!webhook.habilitado} onChange={(e) => campo('webhook', 'habilitado', e.target.checked)} /> Enviar eventos</label>
              <span />
              <Campo etiqueta="URL de destino (https)"><input className="field__input" type="url" placeholder="https://erp.miempresa.com/dermofarm" value={webhook.url ?? ''} onChange={(e) => campo('webhook', 'url', e.target.value.trim())} /></Campo>
              <div className="field"><span className="field__label">Secreto de firma · secreto</span>
                <div className="campo-boton">
                  <input className="field__input mono" type="password" autoComplete="off" value={webhook.secreto ?? ''} onChange={(e) => campo('webhook', 'secreto', e.target.value)} />
                  <Boton onClick={() => campo('webhook', 'secreto', Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join(''))}>Generar</Boton>
                </div>
                <p className="dialogo__nota">Tu servidor verifica <code>X-Dermofarm-Firma: sha256=HMAC(cuerpo, secreto)</code>. Guárdalo antes de salir: no se vuelve a mostrar.</p>
              </div>
              <fieldset className="field field--ancho"><legend className="field__label">Eventos</legend>
                <div className="checks">{EVENTOS.map(([id, txt]) => (
                  <label key={id} className="check"><input type="checkbox" checked={(webhook.eventos as string[] ?? []).includes(id)}
                    onChange={(e) => campo('webhook', 'eventos', e.target.checked ? [...(webhook.eventos as string[] ?? []), id] : (webhook.eventos as string[]).filter((x) => x !== id))} /> {txt}</label>
                ))}</div>
              </fieldset>
            </div>
            <div className="form__acciones">
              <Boton onClick={() => void probar('/sistema/webhook/probar', (r) => r.ok ? `El destino respondió ${r.status}.` : `El destino no respondió bien (${r.status || String(r.detalle)}).`)}>Probar</Boton>
              <Boton variant="primary" onClick={() => void guardar('webhook')} disabled={guardando}>Guardar webhook</Boton>
            </div>
          </Tarjeta>
        </div>
      )}
    </>
  );
}

function Campo({ etiqueta, children, ancho }: { etiqueta: string; children: ReactNode; ancho?: boolean }) {
  return <label className={`field ${ancho ? 'field--ancho' : ''}`}><span className="field__label">{etiqueta}</span>{children}</label>;
}

/** Lista ordenada de fondos: agregar varios a la vez, mover y quitar. Se guarda con «Guardar fondos». */
function EditorFondos({ ids, onIds, onError }: { ids: string[]; onIds: (ids: string[]) => void; onError: (t: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [subiendo, setSubiendo] = useState(false);
  const subir = async (archivos: File[]) => {
    setSubiendo(true);
    const nuevos = [...ids];
    try {
      for (const f of archivos.slice(0, MAX_FONDOS - ids.length)) {
        const { id } = await api<{ id: string }>('/sistema/archivos', { method: 'POST', body: { base64: await imagenABase64(f, 1600) } });
        nuevos.push(id);
      }
    } catch (e) { onError(e instanceof Error ? e.message : 'No se pudo subir.'); }
    onIds(nuevos);
    setSubiendo(false);
  };
  const mover = (i: number, d: number) => { const l = [...ids]; [l[i], l[i + d]] = [l[i + d], l[i]]; onIds(l); };
  return (
    <div className="fondos">
      {ids.map((id, i) => (
        <figure key={id} className="fondos__item">
          <div className="fondos__foto"><img src={urlApi(`/archivos/${id}`)} alt={`Fondo ${i + 1}`} /></div>
          <figcaption>
            <Boton size="sm" variant="ghost" title="Mover antes" disabled={i === 0} onClick={() => mover(i, -1)}>←</Boton>
            <Boton size="sm" variant="ghost" title="Mover después" disabled={i === ids.length - 1} onClick={() => mover(i, 1)}>→</Boton>
            <Boton size="sm" variant="ghost" onClick={() => onIds(ids.filter((x) => x !== id))}>Quitar</Boton>
          </figcaption>
        </figure>
      ))}
      {ids.length < MAX_FONDOS && (
        <button type="button" className="fondos__agregar" disabled={subiendo} onClick={() => ref.current?.click()}>{subiendo ? 'Subiendo…' : '+ Agregar fotos'}</button>
      )}
      <input ref={ref} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => { const l = Array.from(e.target.files ?? []); if (l.length) void subir(l); e.target.value = ''; }} />
    </div>
  );
}

function SubirImagen({ etiqueta, id, cuadrado, onId, onError }: { etiqueta: string; id: string | null; cuadrado?: boolean; onId: (id: string | null) => void; onError: (t: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [subiendo, setSubiendo] = useState(false);
  const subir = async (f: File) => {
    setSubiendo(true);
    try {
      const { id } = await api<{ id: string }>('/sistema/archivos', { method: 'POST', body: { base64: await imagenABase64(f, cuadrado ? 1024 : 800, 'image/png') } });
      onId(id);
    } catch (e) { onError(e instanceof Error ? e.message : 'No se pudo subir.'); }
    finally { setSubiendo(false); }
  };
  return (
    <div className="field">
      <span className="field__label">{etiqueta}</span>
      <div className={`subir-img ${cuadrado ? 'subir-img--cuadrado' : ''}`}>
        {id ? <img src={urlApi(`/archivos/${id}`)} alt="" /> : <span className="t-muted">Sin imagen</span>}
      </div>
      <input ref={ref} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void subir(f); e.target.value = ''; }} />
      <div className="form__acciones form__acciones--izq">
        <Boton size="sm" onClick={() => ref.current?.click()} disabled={subiendo}>{subiendo ? 'Subiendo…' : id ? 'Reemplazar' : 'Subir'}</Boton>
        {id && <Boton size="sm" variant="ghost" onClick={() => onId(null)}>Quitar</Boton>}
      </div>
    </div>
  );
}

/** Padrón reducido del RUC de SUNAT guardado en el sistema: estado de la última carga y actualización a mano. */
interface EstadoPadron { registros: number; enCurso: boolean; ultimaBuena: string | null; ultimaRevision: string | null; ajuste: { automatico: boolean; hora: number };
  ultima: { estado: string; iniciadaEn: string; terminadaEn: string | null; filas: number; versionSunat: string; mensaje: string; nuevos: number; actualizados: number } | null }
function PadronSunat() {
  const [e, setE] = useState<EstadoPadron | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const leer = () => api<EstadoPadron>('/sistema/padron').then(setE).catch((x) => setAviso(x instanceof Error ? x.message : 'No se pudo leer el padrón.'));
  useEffect(() => { void leer(); }, []);
  // Mientras carga se revisa cada 5 s: la barra muestra cuántos RUC lleva.
  useEffect(() => { if (!e?.enCurso) return; const t = setInterval(() => void leer(), 5000); return () => clearInterval(t); }, [e?.enCurso]);
  const actualizar = async () => {
    setAviso(null);
    try { await api('/sistema/padron/actualizar', { method: 'POST' }); setTimeout(() => void leer(), 800); }
    catch (x) { setAviso(x instanceof Error ? x.message : 'No se pudo iniciar.'); }
  };
  const ajustar = async (cambio: Partial<EstadoPadron['ajuste']>) => {
    if (!e) return;
    setAviso(null);
    try { setE(await api<EstadoPadron>('/sistema/padron/ajustes', { method: 'PUT', body: { ...e.ajuste, ...cambio } })); }
    catch (x) { setAviso(x instanceof Error ? x.message : 'No se pudo guardar.'); }
  };
  const u = e?.ultima;
  const tono = !u ? 'neutral' : u.estado === 'OK' || u.estado === 'SIN_CAMBIOS' ? 'ok' : u.estado === 'EN_CURSO' ? 'info' : 'danger';
  const texto: Record<string, string> = { OK: 'Actualizado', SIN_CAMBIOS: 'Sin cambios en SUNAT', EN_CURSO: 'Actualizando…', ERROR: 'Falló la última carga' };
  return (
    <Tarjeta>
      <TarjetaTitulo titulo="Padrón SUNAT local" subtitulo="RUC de todo el país (y DNI de personas con RUC 10), descargado gratis de SUNAT y guardado en el sistema: consultas al instante y sin límite. Cada día revisa si SUNAT publicó una versión nueva y aplica solo lo que cambió: RUC nuevos y datos actualizados, sin duplicar ni borrar." />
      {!e ? <PilaEsqueleto lineas={2} /> : (
        <div className="padron">
          <div><span>RUC guardados (aprox.)</span><b>{e.registros.toLocaleString('es-PE')}</b></div>
          <div><span>Última revisión</span><b>{e.ultimaRevision ? relativa(e.ultimaRevision) : 'Nunca'}</b></div>
          {u?.estado === 'OK' && <div><span>Último cambio</span><b>{u.nuevos.toLocaleString('es-PE')} nuevos · {u.actualizados.toLocaleString('es-PE')} act.</b></div>}
          <div><span>Estado</span><b>{u ? <Insignia tono={tono} punto>{texto[u.estado] ?? u.estado}</Insignia> : '—'}</b></div>
          {u?.estado === 'EN_CURSO' && <div><span>Avance</span><b>{u.filas.toLocaleString('es-PE')} RUC</b></div>}
        </div>
      )}
      {u?.mensaje && <p className="dialogo__nota">{u.mensaje}{u.versionSunat ? ` · versión SUNAT: ${u.versionSunat}` : ''}</p>}
      {aviso && <p className="form__error">{aviso}</p>}
      {e && (
        <div className="acciones-fila acciones-fila--campo">
          <label className="field field--fijo"><span className="field__label">Actualización automática</span>
            <select className="field__input" value={e.ajuste.automatico ? 'si' : 'no'} onChange={(x) => void ajustar({ automatico: x.target.value === 'si' })}>
              <option value="si">Sí, cada día</option><option value="no">No (solo con el botón)</option></select></label>
          <label className="field field--fijo"><span className="field__label">Hora de la revisión</span>
            <select className="field__input" value={e.ajuste.hora} disabled={!e.ajuste.automatico} onChange={(x) => void ajustar({ hora: Number(x.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select></label>
          <Boton icono="sync" onClick={() => void actualizar()} disabled={e.enCurso}>{e.enCurso ? 'Actualizando…' : 'Revisar ahora'}</Boton>
        </div>
      )}
      <p className="dialogo__nota">Hora de Lima. Conviene de madrugada: la revisión con cambios usa la base unos minutos. Si SUNAT no publicó nada nuevo, no descarga.</p>
    </Tarjeta>
  );
}
