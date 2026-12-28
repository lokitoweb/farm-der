import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';
import { AsyncResource } from 'node:async_hooks';
import { gzip } from 'node:zlib';
import { pool, q, abrirContexto, enBase, cerrarPools, baseNoDisponible } from './db.js';
import { listarEmpresas, entrarEmpresa, idEmpresaValido, COOKIE_EMPRESA } from './empresas.js';
import { rutasEmpresas } from './routes/empresas.js';
import { rutasClinica } from './routes/clinica.js';
import { rutasFarmacia } from './routes/farmacia.js';
import { rutasRecetas } from './routes/recetas.js';
import { rutasTransferencias } from './routes/transferencias.js';
import { rutasPreparaciones } from './routes/preparaciones.js';
import { rutasPos } from './routes/pos.js';
import { rutasMostrador } from './routes/mostrador.js';
import { rutasCotizaciones } from './routes/cotizaciones.js';
import { rutasGestion } from './routes/gestion.js';
import { rutasMigracion } from './routes/migracion.js';
import { reintentarPendientes } from './sunat.js';
import { despacharAvisosFacturacion, rutasFacturado } from './routes/facturado.js';
import { actualizarPadron, tocaActualizar } from './padron.js';
import { invalidar } from './cache.js';
import { rutasAuth } from './routes/auth.js';
import { rutasDatos } from './routes/datos.js';
import { rutasOperaciones } from './routes/operaciones.js';
import { rutasAdmin } from './routes/admin.js';
import { rutasSistema } from './routes/sistema.js';
import { rutasMaestros } from './routes/maestros.js';
import { rutasReportes } from './routes/reportes.js';
import { rutasCobranza, despacharAlertasCobranza } from './routes/cobranza.js';
import { rutasAlmacen, rutasAlmacenes, rutasLotes, rutasLotesProducto, despacharAlertasStock, despacharAlertasVencimiento } from './routes/almacen.js';
import { rutasNotificaciones, despacharAvisosPedido } from './routes/notificaciones.js';
import { rutasHojas } from './routes/hojas.js';
import { rutasDespacho } from './routes/despacho.js';
import { rutasCompras } from './routes/compras.js';
import { rutasPagos, rutasPagosCostos, despacharAvisosPago } from './routes/pagos.js';
import { rutasCajaGrande } from './routes/cajaGrande.js';
import { rutasCatalogos } from './routes/catalogos.js';
import { rutasFlujo, despacharAvisosTurno } from './routes/flujo.js';
import { rutasReclamos } from './routes/reclamos.js';
import { protegerCartera } from './cartera.js';

const PUERTO = Number(process.env.PORT ?? 3021);
const ORIGENES = (process.env.CORS_ORIGINS ??
  'http://127.0.0.1:5190,http://localhost:5190,http://127.0.0.1:4173,https://www.dermofarm.pe')
  .split(',').map((s) => s.trim());

export async function construir() {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
    trustProxy: true,
    bodyLimit: 256 * 1024,
  });

  await app.register(cookie, { secret: process.env.COOKIE_SECRET ?? process.env.JWT_SECRET! });

  // El API solo sirve JSON: una CSP que no permite nada.
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, crossOriginResourcePolicy: { policy: 'same-site' } });

  await app.register(cors, {
    // Devolver false (no lanzar) hace que el navegador reciba la respuesta sin las
    // cabeceras CORS, que es el comportamiento correcto. Lanzar un Error producía un 500.
    origin: (origen, cb) => {
      if (!origen || ORIGENES.includes(origen)) return cb(null, true);
      return cb(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    maxAge: 600,
  });

  // Límite global por IP. 240/min (4 req/s) ahogaba a una oficina entera detrás de una
  // sola IP: el dashboard solo ya hace varias peticiones por pantalla. El login conserva
  // su propio límite estricto (LOGIN_RATE_MAX) porque ahí sí importa la fuerza bruta.
  await app.register(rateLimit, {
    max: Number(process.env.RATE_MAX ?? 6000),
    timeWindow: '1 minute',
  });

  // Multiempresa: cada petición abre su contexto (en qué base trabaja). El AsyncResource lo vuelve a
  // enlazar después de leer el cuerpo, porque la lectura del stream pierde el contexto asíncrono
  // (mismo método que @fastify/request-context).
  const RECURSO = Symbol('contexto');
  type ConRecurso = { [RECURSO]?: AsyncResource };
  app.addHook('onRequest', (req, _reply, done) => {
    abrirContexto(() => { (req as unknown as ConRecurso)[RECURSO] = new AsyncResource('dermofarm-contexto'); done(); });
  });
  app.addHook('preValidation', (req, _reply, done) => {
    const r = (req as unknown as ConRecurso)[RECURSO];
    if (r) r.runInAsyncScope(done, req.raw); else done();
  });
  // Antes de iniciar sesión (marca, imágenes públicas, recuperar clave) la empresa llega por
  // ?empresa=, en el cuerpo o en la cookie que dejó el último ingreso. Con sesión manda SIEMPRE
  // la empresa del token: autenticar() la vuelve a fijar.
  app.addHook('preValidation', async (req, reply) => {
    const pedida = (req.query as Record<string, unknown> | undefined)?.empresa ?? (req.body as Record<string, unknown> | undefined)?.empresa;
    const recordada = (req as { cookies?: Record<string, string> }).cookies?.[COOKIE_EMPRESA];
    if (idEmpresaValido(pedida)) {
      if (!(await entrarEmpresa(pedida))) {
        return reply.code(404).send({ type: 'about:blank', title: 'La empresa no está disponible.', status: 404, codigo: 'EMPRESA_NO_DISPONIBLE', detail: 'La empresa no está disponible.' });
      }
    } else if (idEmpresaValido(recordada)) {
      await entrarEmpresa(recordada); // una cookie vieja de una empresa retirada no rompe la página: queda la principal
    }
  });

  // Toda escritura exitosa invalida los agregados cacheados ANTES de responder: quien
  // recarga justo después de su venta, cobro o ajuste ya ve el dato nuevo.
  // Con done() y no async: la respuesta sale en el acto, y un «if (!exigir(…)) return;» no parece una segunda respuesta (error 500 falso en el registro).
  app.addHook('onSend', (req, reply, payload, done) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && reply.statusCode < 400) { invalidar('agg:'); invalidar('cat:'); }
    done(null, payload);
  });

  // JSON grande comprimido (gzip de Node, sin dependencias): /datos baja de ~1,8 MB a ~150 KB,
  // lo que más pesa por el túnel o una red lenta. Lo pequeño no compensa comprimirlo.
  app.addHook('onSend', (req, reply, payload, done) => {
    if (typeof payload !== 'string' || payload.length < 16_384 || reply.getHeader('content-encoding')
      || !String(reply.getHeader('content-type') ?? '').includes('json')
      || !/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) { done(null, payload); return; }
    reply.header('content-encoding', 'gzip').header('vary', 'Accept-Encoding').removeHeader('content-length');
    gzip(payload, { level: 6 }, done);
  });

  // Respuesta de error uniforme (RFC 9457). Nunca se filtra el mensaje crudo de PostgreSQL.
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    let status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    let codigo = err.code ?? 'ERROR_INTERNO';
    let detalle = err.message;

    // Errores de la base traducidos a lenguaje de negocio.
    if (err.code === '23514') { status = 409; codigo = 'INVARIANTE_VIOLADO'; detalle = 'La operación dejaría el inventario en un estado inválido.'; }
    if (err.code === '23505') { status = 409; codigo = 'DUPLICADO'; detalle = 'El registro ya existe.'; }
    if (err.code === '23503') { status = 409; codigo = 'REFERENCIA_INVALIDA'; detalle = 'Falta un dato relacionado.'; }
    if (err.code === '22003') { status = 422; codigo = 'FUERA_DE_RANGO'; detalle = 'El valor numérico está fuera de rango.'; }
    if (err.code === '22P02') { status = 422; codigo = 'FORMATO_INVALIDO'; detalle = 'Un dato tiene formato inválido.'; }
    if (err.code === '429' || (err as { statusCode?: number }).statusCode === 429) { codigo = 'RATE_LIMITED'; detalle = 'Demasiadas peticiones. Espera un momento.'; }

    if (status >= 500) {
      req.log.error({ err }, 'error no controlado');
      detalle = 'Ocurrió un error inesperado. Intenta nuevamente.';
      codigo = 'ERROR_INTERNO';
      if (baseNoDisponible(err)) { status = 503; codigo = 'OCUPADO'; detalle = 'El sistema está ocupado en este momento. Espera unos segundos y vuelve a intentar.'; }
    }

    reply.code(status).send({
      type: 'about:blank',
      title: status === 503 ? 'Sistema ocupado' : status >= 500 ? 'Error interno' : detalle,
      status,
      codigo,
      detail: detalle,
      instance: req.url,
    });
  });

  // 404 con el mismo formato de error que el resto del API.
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({
      type: 'about:blank', title: 'Recurso no encontrado', status: 404,
      codigo: 'NO_ENCONTRADO', detail: `No existe ${req.method} ${req.url}`, instance: req.url,
    });
  });

  await app.register(async (api) => {
    // Liveness: el proceso responde. No toca la base a propósito.
    api.get('/health/live', async () => ({ estado: 'vivo', uptimeSeg: Math.round(process.uptime()) }));

    // Readiness: ¿puede atender tráfico? Si la base no responde, 503.
    api.get('/health/ready', async (_req, reply) => {
      try {
        await pool.query('SELECT 1');
        return { estado: 'listo' };
      } catch {
        return reply.code(503).send({ estado: 'no-listo', motivo: 'base de datos no disponible' });
      }
    });

    api.get('/health', async () => {
      const t0 = Date.now();
      const r = await pool.query('SELECT 1 AS ok');
      return {
        estado: 'ok',
        version: '0.1.0',
        baseDatos: r.rows[0]?.ok === 1 ? 'ok' : 'error',
        latenciaMs: Date.now() - t0,
        uptimeSeg: Math.round(process.uptime()),
      };
    });

    // Antes de las rutas: cada /pedidos/:codigo y /clientes/:id respeta la cartera del vendedor.
    protegerCartera(api);
    await api.register(rutasAuth);
    await api.register(rutasDatos);
    await api.register(rutasOperaciones);
    await api.register(rutasAdmin);
    await api.register(rutasSistema);
    await api.register(rutasMaestros);
    await api.register(rutasReportes);
    await api.register(rutasCobranza);
    await api.register(rutasAlmacen);
    await api.register(rutasAlmacenes);
    await api.register(rutasLotes);
    await api.register(rutasLotesProducto);
    await api.register(rutasReclamos);
    await api.register(rutasNotificaciones);
    await api.register(rutasHojas);
    await api.register(rutasDespacho);
    await api.register(rutasCompras);
    await api.register(rutasPagos);
    await api.register(rutasPagosCostos);
    await api.register(rutasCajaGrande);
    await api.register(rutasCatalogos);
    await api.register(rutasFlujo);
    await api.register(rutasEmpresas);
    await api.register(rutasClinica);
    await api.register(rutasFarmacia);
    await api.register(rutasRecetas);
    await api.register(rutasTransferencias);
    await api.register(rutasPreparaciones);
    await api.register(rutasPos);
    await api.register(rutasFacturado);
    await api.register(rutasMostrador);
    await api.register(rutasCotizaciones);
    await api.register(rutasGestion);
    await api.register(rutasMigracion);
  }, { prefix: '/api/v1' });

  return app;
}

const app = await construir();

try {
  await app.listen({ port: PUERTO, host: process.env.HOST ?? '127.0.0.1' });
  // CP-21: las alertas de stock mínimo salen apenas la base las registra (revisión cada 15 s).
  // Las tareas en segundo plano corren en la base de CADA empresa activa, una por una.
  const enCadaEmpresa = (nombre: string, tarea: () => Promise<unknown>) => async () => {
    let empresas: Awaited<ReturnType<typeof listarEmpresas>> = [];
    try { empresas = (await listarEmpresas()).filter((e) => e.estado === 'ACTIVA'); } catch (e) { app.log.error(e, 'registro de empresas'); return; }
    for (const e of empresas) await enBase(e.base_datos, tarea).catch((err) => app.log.error(err, `${nombre} (${e.id})`));
  };
  setInterval(enCadaEmpresa('alertas', async () => {
    await despacharAlertasStock().catch((e) => app.log.error(e, 'alertas de stock'));
    await despacharAlertasVencimiento().catch((e) => app.log.error(e, 'alertas de vencimiento'));
    await despacharAvisosPago().catch((e) => app.log.error(e, 'avisos de pago'));
    await despacharAlertasCobranza().catch((e) => app.log.error(e, 'alertas de cobranza'));
    await despacharAvisosTurno().catch((e) => app.log.error(e, 'aviso de turno'));
    // Contingencia de facturación electrónica: reintenta los comprobantes pendientes (RF-26).
    await reintentarPendientes().catch((e) => app.log.error(e, 'reintento SUNAT'));
    await despacharAvisosFacturacion().catch((e) => app.log.error(e, 'avisos de facturación'));
  }), 15_000).unref();
  // COS-09: el motor crea el período del mes en curso y actualiza tarifas aunque nadie edite nada (cambio de mes).
  const motor = enCadaEmpresa('motor de costos', async () => { await q('SELECT core.recalcular_costos()'); invalidar('cat:'); });
  void motor();
  setInterval(motor, 3_600_000).unref();
  // PED-05 / CP-36: los avisos de cada estado del pedido salen en segundos (meta del Excel: menos de 30 s).
  setInterval(enCadaEmpresa('avisos de pedido', () => despacharAvisosPedido()), 5_000).unref();
  // Padrón SUNAT (RUC y DNI de personas con RUC 10): cada hora se mira si toca la revisión diaria (hora elegida en Configuración).
  // PADRON_SUNAT_AUTO=0 lo apaga (API de pruebas: no baja 400 MB cada noche).
  if (process.env.PADRON_SUNAT_AUTO !== '0') {
    const padron = async () => { if (await tocaActualizar().catch(() => false)) await actualizarPadron({ log: { info: (m: string) => app.log.info(m), error: (m: string) => app.log.error(m) } }); };
    setInterval(() => void padron(), 3_600_000).unref();
    setTimeout(() => void padron(), 60_000).unref();
  }
  app.log.info(`Dermofarm Core en http://127.0.0.1:${PUERTO}/api/v1`);
} catch (e) {
  app.log.error(e);
  process.exit(1);
}

for (const senal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(senal, async () => {
    app.log.info(`${senal} recibido: cerrando ordenadamente`);
    await app.close();
    await cerrarPools();
    process.exit(0);
  });
}
