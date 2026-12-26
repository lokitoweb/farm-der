import pg from 'pg';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { pool, poolDe, q, uno, tx, BASE_MATRIZ, enBase, type Cliente } from '../db.js';
import { autenticar, exigir, error, hashClave, claveCorta } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { invalidar } from '../cache.js';
import { listarEmpresas, empresaPorId, invalidarEmpresas } from '../empresas.js';
import { migrar } from '../migrador.js';
import { docValido } from './auth.js';
import { protegeJerarquia } from './admin.js';

/**
 * Organización: empresas (cada una con su base de datos), agencias de la empresa activa
 * y las agencias (con su rol) de cada usuario.
 */

const ID_EMPRESA = /^[a-z0-9][a-z0-9_]{1,29}$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;

/** "Farma Plus S.A.C." → "farma_plus_sac" (identificador y sufijo de la base de datos). */
export function slugEmpresa(nombre: string): string {
  return nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30).replace(/_+$/, '') || 'empresa';
}

/**
 * Conexión con permiso para crear bases y tablas. En producción el API atiende con un rol sin
 * privilegios (APP_DB_USER); para dar de alta una empresa usa PROVISION_PGUSER/PROVISION_PGPASSWORD
 * (el dueño de las tablas). En desarrollo es el mismo usuario.
 */
function poolAdministrador(database: string): { p: pg.Pool; cerrar: boolean } {
  if (!process.env.PROVISION_PGUSER) return { p: database === BASE_MATRIZ ? pool : poolDe(database), cerrar: false };
  return {
    p: new pg.Pool({
      host: process.env.PGHOST ?? '127.0.0.1', port: Number(process.env.PGPORT ?? 5435), database, max: 2,
      user: process.env.PROVISION_PGUSER, password: process.env.PROVISION_PGPASSWORD,
      options: '-c TimeZone=America/Lima',
    }),
    cerrar: true,
  };
}

interface DatosAlta { nombre: string; usuario: string; clave: string; email: string }

/**
 * Crea (o completa, si quedó a medias) la base de una empresa: base de datos, migraciones,
 * datos fiscales, marca y su primer Administrador. Idempotente: se puede reintentar.
 */
async function aprovisionar(id: string, admin: DatosAlta | null): Promise<void> {
  const e = (await pool.query<{ base_datos: string; ruc: string; razon_social: string; nombre_comercial: string; color: string }>(
    'SELECT base_datos, ruc, razon_social, nombre_comercial, color FROM core.empresa WHERE id = $1', [id])).rows[0];
  if (!e) throw new Error('La empresa no existe.');
  try {
    const matriz = poolAdministrador(BASE_MATRIZ);
    try {
      const existe = (await matriz.p.query('SELECT 1 FROM pg_database WHERE datname = $1', [e.base_datos])).rowCount;
      // El nombre ya pasó la validación del CHECK (solo a-z, 0-9 y _): se puede interpolar entre comillas.
      if (!existe) await matriz.p.query(`CREATE DATABASE "${e.base_datos}"`);
    } finally { if (matriz.cerrar) await matriz.p.end(); }

    const nueva = poolAdministrador(e.base_datos);
    try {
      await migrar(nueva.p, () => undefined);
      await nueva.p.query('UPDATE core.negocio SET nombre = $1, ruc = $2 WHERE id = 1', [e.nombre_comercial, e.ruc]);
      await nueva.p.query('SELECT core.catalogos_farmacia()');
      await nueva.p.query(
        `UPDATE core.configuracion SET valor = valor || jsonb_build_object('nombreApp', $1::text, 'colorPrimario', $2::text) WHERE clave = 'marca'`,
        [e.nombre_comercial, e.color]);
      if (admin) {
        const c = await nueva.p.connect();
        try {
          await c.query('BEGIN');
          const u = (await c.query<{ id: string }>(
            `INSERT INTO core.usuario (nombre, usuario, clave_hash, email) VALUES ($1, lower($2), $3, $4)
             ON CONFLICT ((lower(usuario))) DO UPDATE SET clave_hash = EXCLUDED.clave_hash, estado = 'ACTIVO'
             RETURNING id`, [admin.nombre, admin.usuario, hashClave(admin.clave), admin.email])).rows[0];
          await c.query('DELETE FROM core.usuario_rol WHERE usuario_id = $1', [u.id]);
          // El trigger de usuario_rol le asigna la agencia principal con este rol.
          await c.query("INSERT INTO core.usuario_rol (usuario_id, rol_id) VALUES ($1, 'ADMINISTRADOR')", [u.id]);
          await c.query('COMMIT');
        } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { c.release(); }
      }
    } finally { if (nueva.cerrar) await nueva.p.end(); }

    await pool.query("UPDATE core.empresa SET estado = 'ACTIVA', detalle_error = '', actualizado_en = now() WHERE id = $1", [id]);
  } catch (err) {
    await pool.query("UPDATE core.empresa SET estado = 'ERROR', detalle_error = $2, actualizado_en = now() WHERE id = $1",
      [id, (err as Error).message.slice(0, 500)]);
    throw err;
  } finally {
    invalidarEmpresas();
  }
}

/** Gestionar empresas solo tiene sentido desde la empresa principal: ahí vive el registro. */
function puedeGestionarEmpresas(req: FastifyRequest, reply: FastifyReply): boolean {
  if (!exigir(req, reply, 'empresas.gestionar')) return false;
  if (!req.usuario!.empresa.matriz) {
    reply.code(403).send(error(403, 'SOLO_EMPRESA_PRINCIPAL', 'Las empresas se administran desde la empresa principal.'));
    return false;
  }
  return true;
}

const Alta = z.object({
  ruc: z.string().trim(),
  razonSocial: z.string().trim().min(3).max(200),
  nombreComercial: z.string().trim().min(2).max(80),
  id: z.string().trim().regex(ID_EMPRESA, 'Identificador: minúsculas, números y guion bajo (2 a 30)').optional(),
  color: z.string().regex(COLOR).default('#185991'),
  admin: z.object({
    nombre: z.string().trim().min(3).max(120),
    usuario: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, 'Usuario: 3 a 40 minúsculas, números, punto o guion'),
    clave: z.string().min(1).max(128),
    email: z.string().trim().toLowerCase().email().max(160).or(z.literal('')).default(''),
  }),
}).refine((d) => docValido('RUC', d.ruc), { message: 'RUC inválido (11 dígitos con dígito verificador correcto).', path: ['ruc'] });

const CambioEmpresa = z.object({
  // El RUC se puede corregir (p. ej. el provisional de la instalación); siempre con dígito verificador válido.
  ruc: z.string().trim().refine((r) => docValido('RUC', r), 'RUC inválido (11 dígitos con dígito verificador correcto).').optional(),
  razonSocial: z.string().trim().min(3).max(200).optional(),
  nombreComercial: z.string().trim().min(2).max(80).optional(),
  color: z.string().regex(COLOR).optional(),
  estado: z.enum(['ACTIVA', 'SUSPENDIDA']).optional(),
});

const Agencia = z.object({
  codigo: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,12}$/, 'Código: 2 a 12 letras, números o guion'),
  codigoSunat: z.string().trim().regex(/^[0-9]{4}$/, 'Código de establecimiento SUNAT: 4 dígitos').default('0000'),
  nombre: z.string().trim().min(3).max(80),
  direccion: z.string().trim().max(200).default(''),
  ubigeo: z.string().trim().regex(/^([0-9]{6})?$/, 'Ubigeo: 6 dígitos').default(''),
  telefono: z.string().trim().max(20).default(''),
  whatsapp: z.string().trim().regex(/^([0-9]{9,15})?$/, 'WhatsApp: solo dígitos con código de país (ej. 51987654321)').default(''),
  email: z.string().trim().toLowerCase().email().max(160).or(z.literal('')).default(''),
});

const Asignaciones = z.object({
  asignaciones: z.array(z.object({ agenciaId: z.string().uuid(), rolId: z.string().min(1).max(40), principal: z.boolean().default(false) }))
    .min(1, 'Asigna al menos una agencia.').max(100),
}).refine((d) => d.asignaciones.filter((a) => a.principal).length === 1, { message: 'Marca exactamente una agencia como principal.' })
  .refine((d) => new Set(d.asignaciones.map((a) => a.agenciaId)).size === d.asignaciones.length, { message: 'Una agencia aparece dos veces.' });

const datosInvalidos = (reply: FastifyReply, issues: z.ZodIssue[]) =>
  reply.code(422).send(error(422, 'DATOS_INVALIDOS', issues[0]?.message ?? 'Datos inválidos.'));

export async function rutasEmpresas(app: FastifyInstance) {
  /* ------------------------------------------------------ empresas */

  // Para la pantalla de ingreso: solo lo necesario para elegir (sin RUC ni base de datos).
  app.get('/publico/empresas', async (_req, reply) => {
    reply.header('Cache-Control', 'no-cache');
    return (await listarEmpresas()).filter((e) => e.estado === 'ACTIVA')
      .map((e) => ({ id: e.id, nombre: e.nombre_comercial, color: e.color, matriz: e.matriz }));
  });

  app.get('/empresas', { preHandler: autenticar }, async (req, reply) => {
    if (!puedeGestionarEmpresas(req, reply)) return;
    return (await pool.query(
      `SELECT id, ruc, razon_social AS "razonSocial", nombre_comercial AS "nombreComercial", base_datos AS "baseDatos",
              color, estado, matriz, detalle_error AS "detalleError", creado_por AS "creadoPor", creado_en AS "creadoEn"
         FROM core.empresa ORDER BY matriz DESC, nombre_comercial`)).rows;
  });

  app.post('/empresas', { preHandler: autenticar, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!puedeGestionarEmpresas(req, reply)) return;
    const p = Alta.safeParse(req.body);
    if (!p.success) return datosInvalidos(reply, p.error.issues);
    const d = p.data;
    const corta = await claveCorta(d.admin.clave);
    if (corta) return reply.code(422).send(error(422, 'CLAVE_CORTA', corta));

    const id = d.id ?? slugEmpresa(d.nombreComercial);
    if (!ID_EMPRESA.test(id)) return reply.code(422).send(error(422, 'ID_INVALIDO', 'El identificador generado no es válido; escribe uno.'));
    const base = `${BASE_MATRIZ}_${id}`.slice(0, 63);
    const choque = (await pool.query<{ campo: string }>(
      `SELECT CASE WHEN id = $1 THEN 'identificador' WHEN ruc = $2 THEN 'RUC' ELSE 'base de datos' END AS campo
         FROM core.empresa WHERE id = $1 OR ruc = $2 OR base_datos = $3 LIMIT 1`, [id, d.ruc, base])).rows[0];
    if (choque) return reply.code(409).send(error(409, 'EMPRESA_DUPLICADA', `Ya existe una empresa con ese ${choque.campo}.`));

    await pool.query(
      `INSERT INTO core.empresa (id, ruc, razon_social, nombre_comercial, base_datos, color, estado, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,'CREANDO',$7)`,
      [id, d.ruc, d.razonSocial, d.nombreComercial, base, d.color, req.usuario!.nombre]);
    invalidarEmpresas();
    await auditar({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, accion: 'EMPRESA_CREADA', entidad: 'empresa', entidadId: id,
      detalle: { ruc: d.ruc, razonSocial: d.razonSocial, baseDatos: base, administrador: d.admin.usuario }, ip: req.ip });

    try {
      await aprovisionar(id, d.admin);
    } catch (e) {
      req.log.error({ err: e }, 'alta de empresa');
      return reply.code(502).send(error(502, 'ALTA_INCOMPLETA', 'La empresa quedó registrada pero su base no terminó de crearse. Usa «Reintentar».'));
    }
    return reply.code(201).send({ id, baseDatos: base, estado: 'ACTIVA', administrador: d.admin.usuario });
  });

  app.post('/empresas/:id/reintentar', { preHandler: autenticar }, async (req, reply) => {
    if (!puedeGestionarEmpresas(req, reply)) return;
    const { id } = req.params as { id: string };
    const e = ID_EMPRESA.test(id) ? await empresaPorId(id) : null;
    if (!e) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La empresa no existe.'));
    if (e.estado !== 'ERROR' && e.estado !== 'CREANDO') return reply.code(409).send(error(409, 'YA_ACTIVA', 'La empresa ya está creada.'));
    try {
      await aprovisionar(id, null);
    } catch {
      return reply.code(502).send(error(502, 'ALTA_INCOMPLETA', 'No se pudo completar. Revisa el detalle del error.'));
    }
    await auditar({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, accion: 'EMPRESA_REINTENTADA', entidad: 'empresa', entidadId: id, ip: req.ip });
    return { id, estado: 'ACTIVA' };
  });

  app.patch('/empresas/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!puedeGestionarEmpresas(req, reply)) return;
    const { id } = req.params as { id: string };
    const p = CambioEmpresa.safeParse(req.body);
    if (!p.success) return datosInvalidos(reply, p.error.issues);
    const e = ID_EMPRESA.test(id) ? await empresaPorId(id) : null;
    if (!e) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La empresa no existe.'));
    const d = p.data;
    if (d.estado && e.matriz && d.estado !== 'ACTIVA') return reply.code(409).send(error(409, 'MATRIZ', 'La empresa principal no se puede suspender.'));
    if (d.estado && e.estado !== 'ACTIVA' && e.estado !== 'SUSPENDIDA') return reply.code(409).send(error(409, 'ALTA_PENDIENTE', 'Primero completa el alta de la empresa.'));
    if (d.ruc && d.ruc !== e.ruc && (await pool.query('SELECT 1 FROM core.empresa WHERE ruc = $1 AND id <> $2', [d.ruc, id])).rowCount) {
      return reply.code(409).send(error(409, 'EMPRESA_DUPLICADA', 'Ya existe una empresa con ese RUC.'));
    }
    await pool.query(
      `UPDATE core.empresa SET razon_social = coalesce($2, razon_social), nombre_comercial = coalesce($3, nombre_comercial),
              color = coalesce($4, color), estado = coalesce($5, estado), ruc = coalesce($6, ruc), actualizado_en = now() WHERE id = $1`,
      [id, d.razonSocial ?? null, d.nombreComercial ?? null, d.color ?? null, d.estado ?? null, d.ruc ?? null]);
    invalidarEmpresas();
    // El nombre comercial también es el de su marca y sus comprobantes.
    if ((d.nombreComercial || d.ruc) && (e.estado === 'ACTIVA' || e.estado === 'SUSPENDIDA')) {
      await enBase(e.base_datos, () => q('UPDATE core.negocio SET nombre = coalesce($1, nombre), ruc = coalesce($2, ruc) WHERE id = 1', [d.nombreComercial ?? null, d.ruc ?? null]));
    }
    await auditar({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, accion: d.estado === 'SUSPENDIDA' ? 'EMPRESA_SUSPENDIDA' : 'EMPRESA_EDITADA',
      entidad: 'empresa', entidadId: id, detalle: { antes: { razonSocial: e.razon_social, nombreComercial: e.nombre_comercial, color: e.color, estado: e.estado }, despues: d }, ip: req.ip });
    return { id, ...d };
  });

  /* ------------------------------------------------------ agencias */

  app.get('/agencias', { preHandler: autenticar }, async (req, reply) => {
    const u = req.usuario!;
    if (!['agencias.gestionar', 'usuarios.gestionar', 'usuarios.ver'].some((x) => u.permisos.has(x))) {
      return reply.code(403).send(error(403, 'SIN_PERMISO', 'Falta el permiso agencias.gestionar.'));
    }
    return q(`SELECT a.id, a.codigo, a.codigo_sunat AS "codigoSunat", a.nombre, a.direccion, a.ubigeo, a.telefono, a.whatsapp, a.email,
                     a.principal, a.estado,
                     (SELECT count(*)::int FROM core.usuario_agencia ua JOIN core.usuario us ON us.id = ua.usuario_id AND us.eliminado_en IS NULL
                       WHERE ua.agencia_id = a.id) AS usuarios,
                     (SELECT count(*)::int FROM core.almacen al WHERE al.agencia_id = a.id) AS almacenes
                FROM core.agencia a ORDER BY a.principal DESC, a.nombre`);
  });

  app.post('/agencias', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'agencias.gestionar')) return;
    const p = Agencia.safeParse(req.body);
    if (!p.success) return datosInvalidos(reply, p.error.issues);
    const d = p.data;
    if (await uno('SELECT 1 FROM core.agencia WHERE codigo = $1 OR lower(nombre) = lower($2)', [d.codigo, d.nombre])) {
      return reply.code(409).send(error(409, 'AGENCIA_DUPLICADA', 'Ya existe una agencia con ese código o nombre.'));
    }
    const id = await tx(async (c) => {
      const a = (await c.query<{ id: string }>(
        `INSERT INTO core.agencia (codigo, codigo_sunat, nombre, direccion, ubigeo, telefono, whatsapp, email)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [d.codigo, d.codigoSunat, d.nombre, d.direccion, d.ubigeo, d.telefono, d.whatsapp, d.email])).rows[0];
      // Cada agencia nace con su almacén de insumos y el de productos (el stock se lleva por almacén).
      await c.query(
        `INSERT INTO core.almacen (nombre, tipo, agencia_id, ubicacion)
         VALUES ($1, 'INSUMOS', $3, $4), ($2, 'PRODUCTOS', $3, $4)`,
        [`Insumos · ${d.nombre}`, `Productos · ${d.nombre}`, a.id, d.direccion]);
      return a.id;
    });
    invalidar('cat:');
    await auditar({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, accion: 'AGENCIA_CREADA', entidad: 'agencia', entidadId: id, detalle: d, ip: req.ip });
    return reply.code(201).send({ id, ...d });
  });

  app.patch('/agencias/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'agencias.gestionar')) return;
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La agencia no existe.'));
    const p = Agencia.partial().extend({ estado: z.enum(['ACTIVA', 'INACTIVA']).optional() }).safeParse(req.body);
    if (!p.success) return datosInvalidos(reply, p.error.issues);
    const antes = await uno<Record<string, unknown> & { principal: boolean }>('SELECT * FROM core.agencia WHERE id = $1', [id]);
    if (!antes) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La agencia no existe.'));
    const d = p.data;
    if (d.estado === 'INACTIVA' && antes.principal) return reply.code(409).send(error(409, 'AGENCIA_PRINCIPAL', 'La agencia principal no se puede desactivar.'));
    if ((d.codigo || d.nombre) && await uno('SELECT 1 FROM core.agencia WHERE id <> $1 AND (codigo = $2 OR lower(nombre) = lower($3))', [id, d.codigo ?? '', d.nombre ?? ''])) {
      return reply.code(409).send(error(409, 'AGENCIA_DUPLICADA', 'Ya existe una agencia con ese código o nombre.'));
    }
    await q(
      `UPDATE core.agencia SET codigo = coalesce($2, codigo), codigo_sunat = coalesce($3, codigo_sunat), nombre = coalesce($4, nombre),
              direccion = coalesce($5, direccion), ubigeo = coalesce($6, ubigeo), telefono = coalesce($7, telefono),
              whatsapp = coalesce($8, whatsapp), email = coalesce($9, email), estado = coalesce($10, estado), actualizado_en = now()
        WHERE id = $1`,
      [id, d.codigo ?? null, d.codigoSunat ?? null, d.nombre ?? null, d.direccion ?? null, d.ubigeo ?? null, d.telefono ?? null,
        d.whatsapp ?? null, d.email ?? null, d.estado ?? null]);
    // Desactivar una agencia corta en el acto las sesiones abiertas en ella (autenticar revisa la agencia).
    if (d.estado === 'INACTIVA') invalidar('sesion:');
    await auditar({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, accion: d.estado === 'INACTIVA' ? 'AGENCIA_DESACTIVADA' : 'AGENCIA_EDITADA',
      entidad: 'agencia', entidadId: id, detalle: { antes, despues: d }, ip: req.ip });
    return { id, ...d };
  });

  /* ------------------------------------------- cajas y series de una agencia */

  // Último número emitido con una serie, mirando los comprobantes y las ventas (los pedidos también numeran con la serie de la agencia).
  const EMITIDO = `greatest((SELECT max(numero) FROM core.comprobante WHERE serie = s.serie), (SELECT max(correlativo) FROM core.venta WHERE serie = s.serie), 0)`;
  const actorDe = (req: FastifyRequest) => ({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, ip: req.ip });
  const conflicto = (codigo: string, mensaje: string) => Object.assign(new Error(mensaje), { status: 409, codigo });
  async function responderCajas<T>(reply: FastifyReply, fn: () => Promise<T>) {
    try { return await fn(); } catch (e) {
      const x = e as { status?: number; codigo?: string; code?: string; message: string };
      if (x.code === '23505') return reply.code(409).send(error(409, 'REPETIDO', 'Ese nombre de caja o esa serie ya está en uso.'));
      if (!x.status) throw e;
      return reply.code(x.status).send(error(x.status, x.codigo ?? 'DATOS_INVALIDOS', x.message));
    }
  }

  const maxCajas = async () => Number((await uno<{ valor: string }>("SELECT valor FROM core.parametro WHERE clave = 'cajas_por_agencia'"))?.valor ?? 3);
  /** Una caja más activa no pasa del máximo. Bloquea la agencia: dos altas a la vez no se lo saltan. */
  async function exigirCupo(c: Cliente, agenciaId: string) {
    const max = await maxCajas();
    await c.query('SELECT 1 FROM core.agencia WHERE id = $1 FOR NO KEY UPDATE', [agenciaId]);
    const n = (await c.query<{ n: number }>("SELECT count(*)::int n FROM core.caja WHERE agencia_id = $1 AND estado = 'ACTIVA'", [agenciaId])).rows[0].n;
    if (n >= max) throw conflicto('MAXIMO_CAJAS', `Cada agencia puede tener hasta ${max} ${max === 1 ? 'caja activa' : 'cajas activas'}. El Superadministrador puede ampliar el límite.`);
  }

  app.get('/agencias/:id/cajas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'agencias.gestionar')) return;
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La agencia no existe.'));
    const [maximo, cajas, series] = await Promise.all([
      maxCajas(),
      q(`SELECT k.id, k.nombre, k.series_propias AS "seriesPropias", k.estado, u.nombre AS "abiertaPor" FROM core.caja k
           LEFT JOIN core.turno_caja t ON t.caja_id = k.id AND t.estado = 'ABIERTO' LEFT JOIN core.usuario u ON u.id = t.usuario_id
          WHERE k.agencia_id = $1 ORDER BY k.creado_en, k.nombre`, [id]),
      q(`SELECT s.caja_id AS "cajaId", s.tipo, s.serie, s.correlativo + 1 AS proximo, ${EMITIDO} AS emitido FROM core.serie_agencia s WHERE s.agencia_id = $1
          ORDER BY array_position(ARRAY['BOLETA','FACTURA','NC_BOLETA','NC_FACTURA','NOTA_PEDIDO','CORTESIA'], s.tipo)`, [id]),
    ]);
    return { maximo, cajas, series };
  });

  const NombreCaja = z.string().trim().min(2, 'Escribe el nombre de la caja').max(40);
  app.post('/agencias/:id/cajas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'agencias.gestionar')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ nombre: NombreCaja, seriesPropias: z.boolean().default(true) }).safeParse(req.body);
    if (!p.success) return datosInvalidos(reply, p.error.issues);
    if (!z.string().uuid().safeParse(id).success || !(await uno('SELECT 1 FROM core.agencia WHERE id = $1', [id]))) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La agencia no existe.'));
    return responderCajas(reply, async () => {
      const caja = await tx(async (c) => {
        await exigirCupo(c, id);
        const k = (await c.query<{ id: string }>('INSERT INTO core.caja (agencia_id, nombre, series_propias) VALUES ($1,$2,$3) RETURNING id', [id, p.data.nombre, p.data.seriesPropias])).rows[0];
        if (p.data.seriesPropias) await c.query('SELECT core.crear_series($1, $2)', [id, k.id]);
        return k;
      });
      await auditar({ ...actorDe(req), accion: 'CAJA_CREADA', entidad: 'caja', entidadId: caja.id, detalle: { agencia: id, ...p.data } });
      return reply.code(201).send({ id: caja.id, ...p.data });
    });
  });

  app.patch('/cajas/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'agencias.gestionar')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ nombre: NombreCaja.optional(), seriesPropias: z.boolean().optional(), estado: z.enum(['ACTIVA', 'INACTIVA']).optional() }).safeParse(req.body);
    if (!p.success) return datosInvalidos(reply, p.error.issues);
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La caja no existe.'));
    const d = p.data;
    return responderCajas(reply, async () => {
      const antes = await tx(async (c) => {
        const ag = (await c.query<{ agencia_id: string }>('SELECT agencia_id FROM core.caja WHERE id = $1', [id])).rows[0];
        if (!ag) throw Object.assign(new Error('La caja no existe.'), { status: 404, codigo: 'NO_ENCONTRADO' });
        if (d.estado === 'ACTIVA' && (await c.query("SELECT 1 FROM core.caja WHERE id = $1 AND estado = 'INACTIVA'", [id])).rowCount) await exigirCupo(c, ag.agencia_id);
        // Todas las cajas de la agencia, en orden: así dos cambios a la vez no dejan la agencia sin ninguna activa.
        const todas = (await c.query<{ id: string; nombre: string; estado: string; series_propias: boolean }>('SELECT id, nombre, estado, series_propias FROM core.caja WHERE agencia_id = $1 ORDER BY id FOR UPDATE', [ag.agencia_id])).rows;
        const k = todas.find((x) => x.id === id)!;
        if (d.estado === 'INACTIVA' && k.estado === 'ACTIVA') {
          if ((await c.query("SELECT 1 FROM core.turno_caja WHERE caja_id = $1 AND estado = 'ABIERTO'", [id])).rowCount) throw conflicto('CAJA_ABIERTA', `${k.nombre} tiene un turno abierto: ciérralo antes de desactivarla.`);
          if (!todas.some((x) => x.id !== id && x.estado === 'ACTIVA')) throw conflicto('ULTIMA_CAJA', 'La agencia necesita al menos una caja activa.');
        }
        await c.query('UPDATE core.caja SET nombre = coalesce($2, nombre), series_propias = coalesce($3, series_propias), estado = coalesce($4, estado) WHERE id = $1', [id, d.nombre ?? null, d.seriesPropias ?? null, d.estado ?? null]);
        if (d.seriesPropias) await c.query('SELECT core.crear_series($1, $2)', [ag.agencia_id, id]); // si ya las tuvo, retoma las mismas
        return k;
      });
      await auditar({ ...actorDe(req), accion: 'CAJA_EDITADA', entidad: 'caja', entidadId: id, detalle: { antes, despues: d } });
      return { id, ...d };
    });
  });

  // Serie y numeración: automática (proximo null: sigue al último emitido, o empieza en 1) o desde el número indicado, para continuar
  // la de otro sistema. Nunca se vuelve a un número ya emitido.
  const PREFIJO: Record<string, RegExp> = { BOLETA: /^B/, NC_BOLETA: /^B/, FACTURA: /^F/, NC_FACTURA: /^F/, NOTA_PEDIDO: /^[^BF]/, CORTESIA: /^[^BF]/ };
  app.put('/agencias/:id/series', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'agencias.gestionar')) return;
    const { id } = req.params as { id: string };
    const p = z.object({
      cajaId: z.string().uuid().nullable(),
      series: z.array(z.object({
        tipo: z.enum(['BOLETA', 'FACTURA', 'NC_BOLETA', 'NC_FACTURA', 'NOTA_PEDIDO', 'CORTESIA']),
        serie: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4}$/, 'La serie tiene 4 letras o números (ej. B001)'),
        proximo: z.number().int('El número debe ser entero').min(1, 'El número empieza en 1').max(99_999_999, 'El número tiene hasta 8 dígitos').nullable(),
      })).min(1).max(6),
    }).safeParse(req.body);
    if (!p.success) return datosInvalidos(reply, p.error.issues);
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La agencia no existe.'));
    const mala = p.data.series.find((s) => !PREFIJO[s.tipo].test(s.serie));
    if (mala) return reply.code(422).send(error(422, 'SERIE_INVALIDA', /BOLETA/.test(mala.tipo) ? `${mala.serie}: la serie de boletas (y sus notas de crédito) empieza con B.`
      : /FACTURA/.test(mala.tipo) ? `${mala.serie}: la serie de facturas (y sus notas de crédito) empieza con F.` : `${mala.serie}: un documento interno no usa series que empiezan con B o F.`));
    return responderCajas(reply, async () => {
      const cambios = await tx(async (c) => {
        const lista: unknown[] = [];
        for (const s of [...p.data.series].sort((a, b) => a.tipo.localeCompare(b.tipo))) {
          // Candado sobre el contador: espera a las ventas en curso con esa serie antes de mirar lo emitido.
          const antes = (await c.query<{ serie: string; correlativo: number }>('SELECT serie, correlativo FROM core.serie_agencia WHERE agencia_id = $1 AND caja_id IS NOT DISTINCT FROM $2 AND tipo = $3 FOR UPDATE', [id, p.data.cajaId, s.tipo])).rows[0];
          if (!antes) throw Object.assign(new Error('Esa agencia o caja no tiene series propias.'), { status: 404, codigo: 'NO_ENCONTRADO' });
          if (antes.serie !== s.serie && (await c.query(`SELECT 1 FROM core.serie_agencia WHERE serie = $1 UNION ALL SELECT 1 FROM core.serie_comprobante WHERE serie = $1 AND activo
              UNION ALL SELECT 1 FROM core.comprobante WHERE serie = $1 AND (agencia_id <> $2 OR tipo <> $3)`, [s.serie, id, s.tipo])).rowCount) {
            throw conflicto('SERIE_EN_USO', `La serie ${s.serie} ya se usa en otra agencia, caja o tipo de comprobante.`);
          }
          const emitido = (await c.query<{ n: number }>(`SELECT ${EMITIDO} AS n FROM (SELECT $1::text AS serie) s`, [s.serie])).rows[0].n;
          const proximo = s.proximo ?? emitido + 1;
          if (antes.serie === s.serie && antes.correlativo === proximo - 1) continue;
          if (proximo <= emitido) throw conflicto('NUMERO_EMITIDO', `${s.serie} ya emitió hasta el ${emitido}: el próximo número debe ser ${emitido + 1} o mayor.`);
          await c.query('UPDATE core.serie_agencia SET serie = $4, correlativo = $5 WHERE agencia_id = $1 AND caja_id IS NOT DISTINCT FROM $2 AND tipo = $3', [id, p.data.cajaId, s.tipo, s.serie, proximo - 1]);
          lista.push({ tipo: s.tipo, antes: `${antes.serie}-${antes.correlativo + 1}`, despues: `${s.serie}-${proximo}`, automatico: s.proximo === null });
        }
        return lista;
      });
      if (cambios.length) await auditar({ ...actorDe(req), accion: 'SERIES_EDITADAS', entidad: 'agencia', entidadId: id, detalle: { cajaId: p.data.cajaId, cambios } });
      return { cambios: cambios.length };
    });
  });

  /* ------------------------------------------- agencias de un usuario */

  app.get('/usuarios/:id/agencias', { preHandler: autenticar }, async (req, reply) => {
    const u = req.usuario!;
    if (!u.permisos.has('usuarios.ver') && !u.permisos.has('usuarios.gestionar')) return reply.code(403).send(error(403, 'SIN_PERMISO', 'Falta el permiso usuarios.ver.'));
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El usuario no existe.'));
    return q(`SELECT ua.agencia_id AS "agenciaId", a.nombre AS agencia, a.estado AS "estadoAgencia", ua.rol_id AS "rolId", r.nombre AS rol, ua.principal
                FROM core.usuario_agencia ua JOIN core.agencia a ON a.id = ua.agencia_id JOIN core.rol r ON r.id = ua.rol_id
               WHERE ua.usuario_id = $1 ORDER BY ua.principal DESC, a.nombre`, [id]);
  });

  app.put('/usuarios/:id/agencias', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'usuarios.gestionar')) return;
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El usuario no existe.'));
    if (id === req.usuario!.id) return reply.code(409).send(error(409, 'NO_PUEDES_CAMBIARTE', 'No puedes cambiar tus propias agencias ni roles.'));
    const p = Asignaciones.safeParse(req.body);
    if (!p.success) return datosInvalidos(reply, p.error.issues);
    const lista = p.data.asignaciones;

    if (!(await uno('SELECT 1 FROM core.usuario WHERE id = $1 AND eliminado_en IS NULL', [id]))) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El usuario no existe.'));
    // Jerarquía: no se toca a alguien de rango igual o mayor, ni se le da un rol igual o mayor al propio.
    if (!(await protegeJerarquia(req, reply, { usuarioId: id }))) return;
    for (const rol of new Set(lista.map((a) => a.rolId))) if (!(await protegeJerarquia(req, reply, { rol }))) return;

    const validas = await q<{ id: string }>("SELECT id FROM core.agencia WHERE id = ANY($1::uuid[]) AND estado = 'ACTIVA'", [lista.map((a) => a.agenciaId)]);
    if (validas.length !== lista.length) return reply.code(422).send(error(422, 'AGENCIA_INVALIDA', 'Alguna agencia no existe o está inactiva.'));
    const roles = await q<{ id: string }>('SELECT id FROM core.rol WHERE id = ANY($1::text[])', [lista.map((a) => a.rolId)]);
    if (roles.length !== new Set(lista.map((a) => a.rolId)).size) return reply.code(422).send(error(422, 'ROL_INEXISTENTE', 'Algún rol no existe.'));

    const antes = await q('SELECT agencia_id, rol_id, principal FROM core.usuario_agencia WHERE usuario_id = $1', [id]);
    const principal = lista.find((a) => a.principal)!;
    await tx(async (c) => {
      await c.query('DELETE FROM core.usuario_agencia WHERE usuario_id = $1', [id]);
      for (const a of lista) {
        await c.query('INSERT INTO core.usuario_agencia (usuario_id, agencia_id, rol_id, principal) VALUES ($1,$2,$3,$4)', [id, a.agenciaId, a.rolId, a.principal]);
      }
      // El rol principal (el que usa el motor existente) es el de su agencia principal.
      await c.query('DELETE FROM core.usuario_rol WHERE usuario_id = $1', [id]);
      await c.query('INSERT INTO core.usuario_rol (usuario_id, rol_id) VALUES ($1,$2)', [id, principal.rolId]);
      // Las sesiones abiertas con el rol o la agencia anterior quedan sin efecto.
      await c.query('UPDATE core.refresh_token SET revocado_en = now() WHERE usuario_id = $1 AND revocado_en IS NULL', [id]);
    });
    invalidar(`sesion:${id}`);
    await auditar({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol, accion: 'USUARIO_AGENCIAS_CAMBIADAS', entidad: 'usuario', entidadId: id,
      detalle: { antes, despues: lista }, ip: req.ip });
    return { id, asignaciones: lista };
  });
}
