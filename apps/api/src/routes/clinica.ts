import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { q, uno, tx } from '../db.js';
import { autenticar, exigir, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { cifrar, descifrar } from './sistema.js';

/**
 * Fase 1 · Pacientes (RF-08) y médicos (RF-09).
 * - Alergias y observaciones clínicas se guardan cifradas y solo se descifran en la ficha.
 * - Cada lectura de la ficha y cada cambio quedan en core.paciente_acceso (quién vio datos de salud).
 * - El listado no trae datos de salud: solo lo necesario para buscar y elegir.
 */

const telefono = z.string().trim().max(30).regex(/^[0-9+ ()-]*$/, 'Teléfono inválido').default('');
const whatsapp = z.string().trim().regex(/^([0-9]{9,15})?$/, 'WhatsApp: solo dígitos con código de país (ej. 51987654321)').default('');
const email = z.union([z.literal(''), z.string().trim().toLowerCase().email().max(160)]).default('');

const Paciente = z.object({
  tipoDoc: z.enum(['DNI', 'CE', 'PASAPORTE', 'SIN_DOC']).default('DNI'),
  nroDoc: z.string().trim().toUpperCase().max(15).default(''),
  nombres: z.string().trim().min(2, 'Escribe los nombres').max(80),
  apellidos: z.string().trim().max(80).default(''),
  fechaNac: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida')]).nullable().default(null),
  sexo: z.enum(['', 'F', 'M']).default(''),
  telefono, whatsapp, email,
  direccion: z.string().trim().max(200).default(''),
  // Quién trae a un menor de edad: su historial también se encuentra por el DNI o el nombre del apoderado.
  apoderadoNombre: z.string().trim().max(160).default(''),
  apoderadoDoc: z.string().trim().toUpperCase().max(15).regex(/^[A-Z0-9]*$/, 'Documento del apoderado: solo letras y números').default(''),
  alergias: z.string().trim().max(1000).default(''),
  observaciones: z.string().trim().max(2000).default(''),
  consentimientoDatos: z.boolean().default(false),
  consentimientoWhatsapp: z.boolean().default(false),
  estado: z.enum(['ACTIVO', 'INACTIVO']).default('ACTIVO'),
}).refine((p) => p.tipoDoc === 'SIN_DOC' || p.nroDoc !== '', { message: 'Escribe el número de documento', path: ['nroDoc'] })
  .refine((p) => p.tipoDoc !== 'DNI' || /^\d{8}$/.test(p.nroDoc), { message: 'El DNI tiene 8 dígitos', path: ['nroDoc'] })
  .refine((p) => !['CE', 'PASAPORTE'].includes(p.tipoDoc) || /^[A-Z0-9]{6,15}$/.test(p.nroDoc), { message: 'Documento: 6 a 15 letras o números', path: ['nroDoc'] })
  // Sin consentimiento no se guardan datos de salud ni se autoriza WhatsApp (Ley 29733).
  .refine((p) => p.consentimientoDatos || (!p.alergias && !p.observaciones), { message: 'Registra el consentimiento del paciente antes de guardar alergias u observaciones', path: ['consentimientoDatos'] })
  .refine((p) => p.consentimientoDatos || !p.consentimientoWhatsapp, { message: 'El aviso por WhatsApp requiere el consentimiento de datos', path: ['consentimientoWhatsapp'] });

const Medico = z.object({
  cmp: z.string().trim().regex(/^[0-9]{3,7}$/, 'CMP: 3 a 7 dígitos'),
  nombres: z.string().trim().min(2, 'Escribe los nombres').max(80),
  apellidos: z.string().trim().max(80).default(''),
  especialidad: z.string().trim().max(80).default(''),
  rne: z.string().trim().max(15).regex(/^[0-9]*$/, 'RNE: solo dígitos').default(''),
  centroTrabajo: z.string().trim().max(120).default(''),
  telefono, whatsapp, email,
  estado: z.enum(['ACTIVO', 'INACTIVO']).default('ACTIVO'),
});

function invalido(reply: FastifyReply, e: z.ZodError) {
  const i = e.issues[0];
  return reply.code(422).send(error(422, 'DATOS_INVALIDOS', i?.message ?? 'Datos inválidos.'));
}
const uuidValido = (id: string) => z.string().uuid().safeParse(id).success;
const actor = (req: FastifyRequest) => ({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol });
const registrarAcceso = (pacienteId: string, req: FastifyRequest, accion: 'VER_FICHA' | 'EDITAR' | 'CREAR') =>
  q('INSERT INTO core.paciente_acceso (paciente_id, usuario_id, accion, ip) VALUES ($1,$2,$3,$4)', [pacienteId, req.usuario!.id, accion, req.ip]);

const COLS_LISTA = `p.id, p.codigo, p.tipo_doc AS "tipoDoc", p.nro_doc AS "nroDoc", p.nombres, p.apellidos,
  p.fecha_nac::text AS "fechaNac", p.sexo, p.telefono, p.whatsapp, p.email, p.estado,
  p.consentimiento_datos AS "consentimientoDatos", p.consentimiento_whatsapp AS "consentimientoWhatsapp",
  p.apoderado_nombre AS "apoderadoNombre", p.apoderado_doc AS "apoderadoDoc"`;

export async function rutasClinica(app: FastifyInstance) {
  /* ------------------------------------------------------------- pacientes */

  // Búsqueda rápida por documento, nombre o apellido (índices en la migración 091). Sin datos de salud.
  app.get('/pacientes', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pacientes.ver')) return;
    const { q: texto = '', todos } = req.query as { q?: string; todos?: string };
    const t = String(texto).trim().toLowerCase().slice(0, 80);
    return q(`SELECT ${COLS_LISTA} FROM core.paciente p
              WHERE ($1 = '' OR p.nro_doc LIKE $1 || '%' OR lower(p.apellidos || ' ' || p.nombres) LIKE '%' || $1 || '%'
                     OR lower(p.nombres || ' ' || p.apellidos) LIKE '%' || $1 || '%'
                     OR p.apoderado_doc = upper($1) OR lower(p.apoderado_nombre) LIKE '%' || $1 || '%')
                AND ($2 OR p.estado = 'ACTIVO')
              ORDER BY p.apellidos, p.nombres LIMIT 500`, [t, todos === '1']);
  });

  // Ficha completa (vista 360 en fases siguientes): descifra datos de salud y registra la lectura.
  app.get('/pacientes/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pacientes.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidValido(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El paciente no existe.'));
    const p = await uno<Record<string, unknown> & { alergias_cif: string; observaciones_cif: string }>(
      `SELECT ${COLS_LISTA}, p.direccion, p.alergias_cif, p.observaciones_cif, p.consentimiento_en AS "consentimientoEn",
              (SELECT nombre FROM core.usuario WHERE id = p.consentimiento_por) AS "consentimientoPor", p.creado_en AS "creadoEn"
         FROM core.paciente p WHERE p.id = $1`, [id]);
    if (!p) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El paciente no existe.'));
    await registrarAcceso(id, req, 'VER_FICHA');
    const { alergias_cif, observaciones_cif, ...resto } = p;
    return { ...resto, alergias: descifrar(alergias_cif), observaciones: descifrar(observaciones_cif) };
  });

  // Quién vio o cambió la ficha (Gerencia/Administración: auditoria.ver).
  app.get('/pacientes/:id/accesos', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'auditoria.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidValido(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El paciente no existe.'));
    return q(`SELECT a.accion, a.ocurrido_en AS "ocurridoEn", a.ip, u.nombre AS usuario
                FROM core.paciente_acceso a JOIN core.usuario u ON u.id = a.usuario_id
               WHERE a.paciente_id = $1 ORDER BY a.ocurrido_en DESC LIMIT 200`, [id]);
  });

  app.post('/pacientes', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pacientes.gestionar')) return;
    const p = Paciente.safeParse(req.body);
    if (!p.success) return invalido(reply, p.error);
    const d = p.data;
    if (d.tipoDoc !== 'SIN_DOC' && await uno('SELECT 1 FROM core.paciente WHERE tipo_doc = $1 AND nro_doc = $2', [d.tipoDoc, d.nroDoc])) {
      return reply.code(409).send(error(409, 'PACIENTE_DUPLICADO', `Ya existe un paciente con ${d.tipoDoc} ${d.nroDoc}.`));
    }
    const fila = await uno<{ id: string; codigo: string }>(
      `INSERT INTO core.paciente (codigo, tipo_doc, nro_doc, nombres, apellidos, fecha_nac, sexo, telefono, whatsapp, email, direccion,
                                  alergias_cif, observaciones_cif, consentimiento_datos, consentimiento_whatsapp, consentimiento_en, consentimiento_por,
                                  estado, creado_por, apoderado_nombre, apoderado_doc)
       VALUES ('PAC-' || lpad(nextval('core.paciente_correlativo_seq')::text, 6, '0'), $1, CASE WHEN $1 = 'SIN_DOC' THEN '' ELSE $2 END,
               $3, $4, NULLIF($5,'')::date, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               CASE WHEN $13 THEN now() END, CASE WHEN $13 THEN $16::uuid END, $15, $16, $17, $18)
       RETURNING id, codigo`,
      [d.tipoDoc, d.nroDoc, d.nombres, d.apellidos, d.fechaNac ?? '', d.sexo, d.telefono, d.whatsapp, d.email, d.direccion,
        cifrar(d.alergias), cifrar(d.observaciones), d.consentimientoDatos, d.consentimientoWhatsapp, d.estado, req.usuario!.id, d.apoderadoNombre, d.apoderadoDoc]);
    await registrarAcceso(fila!.id, req, 'CREAR');
    // La auditoría general registra el hecho, nunca el contenido de salud.
    await auditar({ ...actor(req), accion: 'PACIENTE_CREADO', entidad: 'paciente', entidadId: fila!.id,
      detalle: { codigo: fila!.codigo, documento: `${d.tipoDoc} ${d.nroDoc}`, consentimiento: d.consentimientoDatos }, ip: req.ip });
    return reply.code(201).send({ id: fila!.id, codigo: fila!.codigo });
  });

  app.patch('/pacientes/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pacientes.gestionar')) return;
    const { id } = req.params as { id: string };
    if (!uuidValido(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El paciente no existe.'));
    const p = Paciente.safeParse(req.body);
    if (!p.success) return invalido(reply, p.error);
    const d = p.data;
    const antes = await uno<{ consentimiento_datos: boolean; tipo_doc: string; nro_doc: string }>('SELECT consentimiento_datos, tipo_doc, nro_doc FROM core.paciente WHERE id = $1', [id]);
    if (!antes) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El paciente no existe.'));
    if (d.tipoDoc !== 'SIN_DOC' && await uno('SELECT 1 FROM core.paciente WHERE tipo_doc = $1 AND nro_doc = $2 AND id <> $3', [d.tipoDoc, d.nroDoc, id])) {
      return reply.code(409).send(error(409, 'PACIENTE_DUPLICADO', `Ya existe un paciente con ${d.tipoDoc} ${d.nroDoc}.`));
    }
    await tx(async (c) => {
      await c.query(
        `UPDATE core.paciente SET tipo_doc = $2, nro_doc = CASE WHEN $2 = 'SIN_DOC' THEN '' ELSE $3 END, nombres = $4, apellidos = $5,
                fecha_nac = NULLIF($6,'')::date, sexo = $7, telefono = $8, whatsapp = $9, email = $10, direccion = $11,
                alergias_cif = $12, observaciones_cif = $13, consentimiento_datos = $14, consentimiento_whatsapp = $15,
                -- El consentimiento recuerda cuándo y quién lo registró; retirarlo lo deja sin fecha.
                consentimiento_en = CASE WHEN NOT $14 THEN NULL WHEN consentimiento_datos THEN consentimiento_en ELSE now() END,
                consentimiento_por = CASE WHEN NOT $14 THEN NULL WHEN consentimiento_datos THEN consentimiento_por ELSE $17::uuid END,
                estado = $16, apoderado_nombre = $18, apoderado_doc = $19, actualizado_en = now()
          WHERE id = $1`,
        [id, d.tipoDoc, d.nroDoc, d.nombres, d.apellidos, d.fechaNac ?? '', d.sexo, d.telefono, d.whatsapp, d.email, d.direccion,
          cifrar(d.alergias), cifrar(d.observaciones), d.consentimientoDatos, d.consentimientoWhatsapp, d.estado, req.usuario!.id, d.apoderadoNombre, d.apoderadoDoc]);
    });
    await registrarAcceso(id, req, 'EDITAR');
    await auditar({ ...actor(req), accion: 'PACIENTE_EDITADO', entidad: 'paciente', entidadId: id,
      detalle: { documento: `${d.tipoDoc} ${d.nroDoc}`, consentimientoAntes: antes.consentimiento_datos, consentimiento: d.consentimientoDatos, estado: d.estado }, ip: req.ip });
    return { id };
  });

  /* --------------------------------------------------------------- médicos */

  app.get('/medicos', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'medicos.ver')) return;
    return q(`SELECT id, cmp, nombres, apellidos, especialidad, rne, centro_trabajo AS "centroTrabajo", telefono, whatsapp, email, estado
                FROM core.medico ORDER BY estado, apellidos, nombres`);
  });

  app.post('/medicos', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'medicos.gestionar')) return;
    const p = Medico.safeParse(req.body);
    if (!p.success) return invalido(reply, p.error);
    const d = p.data;
    if (await uno('SELECT 1 FROM core.medico WHERE cmp = $1', [d.cmp])) return reply.code(409).send(error(409, 'CMP_DUPLICADO', `Ya existe un médico con CMP ${d.cmp}.`));
    const f = await uno<{ id: string }>(
      `INSERT INTO core.medico (cmp, nombres, apellidos, especialidad, rne, centro_trabajo, telefono, whatsapp, email, estado, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [d.cmp, d.nombres, d.apellidos, d.especialidad, d.rne, d.centroTrabajo, d.telefono, d.whatsapp, d.email, d.estado, req.usuario!.id]);
    await auditar({ ...actor(req), accion: 'MEDICO_CREADO', entidad: 'medico', entidadId: f!.id, detalle: { cmp: d.cmp, nombre: `${d.nombres} ${d.apellidos}` }, ip: req.ip });
    return reply.code(201).send({ id: f!.id, ...d });
  });

  app.patch('/medicos/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'medicos.gestionar')) return;
    const { id } = req.params as { id: string };
    if (!uuidValido(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El médico no existe.'));
    const p = Medico.safeParse(req.body);
    if (!p.success) return invalido(reply, p.error);
    const d = p.data;
    if (await uno('SELECT 1 FROM core.medico WHERE cmp = $1 AND id <> $2', [d.cmp, id])) return reply.code(409).send(error(409, 'CMP_DUPLICADO', `Ya existe un médico con CMP ${d.cmp}.`));
    const antes = await uno('SELECT cmp, nombres, apellidos, estado FROM core.medico WHERE id = $1', [id]);
    if (!antes) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El médico no existe.'));
    await q(`UPDATE core.medico SET cmp=$2, nombres=$3, apellidos=$4, especialidad=$5, rne=$6, centro_trabajo=$7, telefono=$8, whatsapp=$9,
                    email=$10, estado=$11, actualizado_en = now() WHERE id = $1`,
      [id, d.cmp, d.nombres, d.apellidos, d.especialidad, d.rne, d.centroTrabajo, d.telefono, d.whatsapp, d.email, d.estado]);
    await auditar({ ...actor(req), accion: 'MEDICO_EDITADO', entidad: 'medico', entidadId: id, detalle: { antes, despues: d }, ip: req.ip });
    return { id, ...d };
  });
}
