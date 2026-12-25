import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { q, uno, tx, num } from '../db.js';
import { autenticar, exigir, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';

/**
 * Fase 5 · Gestión:
 *  - Ranking e incentivos de médicos (RF-32): el ranking del mes se calcula en vivo desde recetas y ventas atribuidas;
 *    el incentivo se propone con reglas configurables y pasa por aprobación antes de entregarse.
 *  - Conciliación bancaria (RF-29): extractos importados (Excel/CSV) contra los pagos de las ventas, por monto,
 *    fecha (±3 días) y número de operación; lo que no calza queda pendiente para conciliar a mano.
 *  - WhatsApp v1 (RF-31): enlace wa.me con plantilla y registro en la ficha. Respuestas y entregado/leído
 *    requieren la Cloud API de Meta (proveedor y plantillas aprobadas: decisión pendiente del cliente).
 */
const r2 = (n: number) => Math.round(n * 100) / 100;
const actor = (req: FastifyRequest) => ({ actorId: req.usuario!.id, actor: req.usuario!.nombre, rol: req.usuario!.rol });
const uuidOk = (v: string) => z.string().uuid().safeParse(v).success;
const Periodo = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Periodo AAAA-MM');
const mesActual = () => new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 7);

/** Recetas (no anuladas) y ventas atribuidas de cada médico en el mes, con su posición. */
export async function rankingMedicos(periodo: string, agencia: string | null) {
  const filas = await q<Record<string, string>>(`
    WITH r AS (SELECT medico_id, count(*) n FROM core.receta_medica WHERE estado <> 'ANULADA' AND medico_id IS NOT NULL
                 AND to_char(fecha_receta, 'YYYY-MM') = $1 AND ($2::uuid IS NULL OR agencia_id = $2) GROUP BY 1),
         v AS (SELECT v.medico_id, count(DISTINCT v.id) n, count(DISTINCT v.paciente_id) pac, coalesce(sum(p.monto), 0) monto
                 FROM core.venta v LEFT JOIN core.venta_pago p ON p.venta_id = v.id
                WHERE v.estado = 'CONFIRMADA' AND v.medico_id IS NOT NULL AND to_char(v.creado_en AT TIME ZONE 'America/Lima', 'YYYY-MM') = $1
                  AND ($2::uuid IS NULL OR v.agencia_id = $2) GROUP BY 1)
    SELECT m.id, trim(m.apellidos || ' ' || m.nombres) medico, m.cmp, m.especialidad, coalesce(r.n, 0) recetas, coalesce(v.n, 0) ventas,
           coalesce(v.pac, 0) pacientes, coalesce(v.monto, 0) vendido
      FROM core.medico m LEFT JOIN r ON r.medico_id = m.id LEFT JOIN v ON v.medico_id = m.id
     WHERE r.n IS NOT NULL OR v.n IS NOT NULL ORDER BY vendido DESC, recetas DESC, medico`, [periodo, agencia]);
  return filas.map((f, i) => ({ posicion: i + 1, id: f.id, medico: f.medico, cmp: f.cmp, especialidad: f.especialidad, recetas: num(f.recetas), ventas: num(f.ventas),
    pacientes: num(f.pacientes), vendido: num(f.vendido), ticket: num(f.ventas) ? r2(num(f.vendido) / num(f.ventas)) : 0 }));
}

/** Monto que gana un médico con una regla (0 si no alcanza la meta). */
export function montoIncentivo(regla: { tipo: string; valor: number; meta_tipo: string; meta_minima: number; tope: number | null }, m: { recetas: number; vendido: number }) {
  const logro = regla.meta_tipo === 'RECETAS' ? m.recetas : m.vendido;
  if (logro < regla.meta_minima || logro <= 0) return 0;
  const bruto = regla.tipo === 'PORCENTAJE' ? m.vendido * regla.valor / 100 : regla.tipo === 'POR_RECETA' ? m.recetas * regla.valor : regla.valor;
  return r2(regla.tope ? Math.min(bruto, regla.tope) : bruto);
}

const Regla = z.object({
  nombre: z.string().trim().min(3).max(120),
  tipo: z.enum(['PORCENTAJE', 'POR_RECETA', 'MONTO_FIJO']),
  valor: z.number().positive().max(1_000_000),
  metaTipo: z.enum(['VENTAS', 'RECETAS']).default('VENTAS'),
  metaMinima: z.number().min(0).max(10_000_000).default(0),
  tope: z.number().positive().max(10_000_000).nullable().default(null),
  activo: z.boolean().default(true),
}).refine((r) => r.tipo !== 'PORCENTAJE' || r.valor <= 100, { message: 'El porcentaje no puede pasar de 100.' });

const Mov = z.object({ fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), descripcion: z.string().trim().max(250).default(''), operacion: z.string().trim().max(60).default(''),
  monto: z.number().refine((n) => Math.abs(n) >= 0.01 && Math.abs(n) <= 10_000_000, 'Monto inválido') });

/** Lee una fecha de extracto: AAAA-MM-DD, DD/MM/AAAA o DD-MM-AAAA (formato peruano). */
export function fechaExtracto(v: unknown): string | null {
  const s = String(v ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(s);
  if (!m) return null;
  const anio = m[3].length === 2 ? `20${m[3]}` : m[3];
  const iso = `${anio}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}
/** «1,234.50», «1.234,50», «S/ 80» o 80 → número. */
export function montoExtracto(v: unknown): number | null {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').replace(/[^\d,.-]/g, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Concilia automáticamente los movimientos pendientes de una cuenta: un abono calza con un pago de venta
 * (de un medio asociado a la cuenta, aún sin conciliar) por el mismo monto y ±3 días. Si hay número de operación
 * y coincide con la referencia del pago, gana ese; si quedan varios candidatos sin operación, no se adivina.
 */
async function conciliarAuto(cuentaId: string, usuarioId: string) {
  return tx(async (c) => {
    const movs = (await c.query<{ id: string; fecha: string; monto: string; operacion: string }>(
      "SELECT id, fecha::text, monto, operacion FROM core.extracto_movimiento WHERE cuenta_id = $1 AND estado = 'PENDIENTE' AND monto > 0 ORDER BY operacion = '', fecha, id FOR UPDATE", [cuentaId])).rows;
    let conciliados = 0;
    for (const m of movs) {
      const cand = (await c.query<{ id: string; referencia: string }>(
        `SELECT p.id, p.referencia FROM core.venta_pago p JOIN core.venta v ON v.id = p.venta_id AND v.estado = 'CONFIRMADA'
           JOIN core.medio_pago mp ON mp.codigo = p.medio AND mp.cuenta_bancaria_id = $1
          WHERE abs(p.monto - $2) < 0.005 AND (p.creado_en AT TIME ZONE 'America/Lima')::date BETWEEN $3::date - 3 AND $3::date + 3
            AND NOT EXISTS (SELECT 1 FROM core.extracto_movimiento e WHERE e.venta_pago_id = p.id)
          ORDER BY abs((p.creado_en AT TIME ZONE 'America/Lima')::date - $3::date) LIMIT 20`, [cuentaId, m.monto, m.fecha])).rows;
      const op = m.operacion.replace(/\D/g, '');
      const porOperacion = op ? cand.filter((x) => x.referencia && x.referencia.replace(/\D/g, '') === op) : [];
      const elegido = porOperacion.length === 1 ? porOperacion[0] : !op && cand.length === 1 ? cand[0] : op && porOperacion.length === 0 && cand.length === 1 && !cand[0].referencia ? cand[0] : null;
      if (!elegido) continue;
      await c.query("UPDATE core.extracto_movimiento SET estado = 'CONCILIADO', venta_pago_id = $1, conciliado_por = $2, conciliado_en = now(), automatico = true WHERE id = $3",
        [elegido.id, usuarioId, m.id]);
      conciliados++;
    }
    return conciliados;
  });
}

const PLANTILLA_POR_DEFECTO: Record<string, string> = {
  PREPARACION_LISTA: 'Hola {paciente}, tu preparación {referencia} ya está lista en {agencia}. Te esperamos.',
  COMPROBANTE: 'Hola {nombre}, te enviamos tu comprobante {referencia} de {agencia} por S/ {monto}. Gracias por tu compra.',
  COTIZACION: 'Hola {nombre}, te enviamos la cotización {referencia} de {agencia}.',
  RECORDATORIO: 'Hola {paciente}, en {agencia} te recordamos que tu tratamiento podría estar por terminar. ¿Te ayudamos a reponerlo?',
  OTRO: '',
};

export async function rutasGestion(app: FastifyInstance) {
  /* ---------------------------------------------------------------- médicos: ranking e incentivos */
  app.get('/incentivos/ranking', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'incentivos.ver')) return;
    const { periodo = mesActual(), agencia } = req.query as { periodo?: string; agencia?: string };
    if (!Periodo.safeParse(periodo).success || (agencia && !uuidOk(agencia))) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Periodo o agencia inválidos.'));
    return rankingMedicos(periodo, agencia || null);
  });

  app.get('/incentivos/reglas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'incentivos.ver')) return;
    return q(`SELECT id, nombre, tipo, valor::float, meta_tipo AS "metaTipo", meta_minima::float AS "metaMinima", tope::float, activo FROM core.incentivo_regla ORDER BY activo DESC, nombre`);
  });
  app.post('/incentivos/reglas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'incentivos.gestionar')) return;
    const p = Regla.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data;
    const r = await uno<{ id: string }>(`INSERT INTO core.incentivo_regla (nombre, tipo, valor, meta_tipo, meta_minima, tope, activo, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [d.nombre, d.tipo, d.valor, d.metaTipo, d.metaMinima, d.tope, d.activo, req.usuario!.id]);
    await auditar({ ...actor(req), accion: 'INCENTIVO_REGLA_CREADA', entidad: 'incentivo_regla', entidadId: r!.id, detalle: d, ip: req.ip });
    return reply.code(201).send(r);
  });
  app.put('/incentivos/reglas/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'incentivos.gestionar')) return;
    const { id } = req.params as { id: string };
    const p = Regla.safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.success ? 'Regla inválida.' : p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data;
    const r = await uno<{ id: string }>(`UPDATE core.incentivo_regla SET nombre=$1, tipo=$2, valor=$3, meta_tipo=$4, meta_minima=$5, tope=$6, activo=$7, actualizado_por=$9 WHERE id=$8 RETURNING id`,
      [d.nombre, d.tipo, d.valor, d.metaTipo, d.metaMinima, d.tope, d.activo, id, req.usuario!.id]);
    if (!r) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La regla no existe.'));
    await auditar({ ...actor(req), accion: 'INCENTIVO_REGLA_EDITADA', entidad: 'incentivo_regla', entidadId: id, detalle: d, ip: req.ip });
    return { ok: true };
  });

  app.get('/incentivos', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'incentivos.ver')) return;
    const { periodo = '' } = req.query as { periodo?: string };
    if (periodo && !Periodo.safeParse(periodo).success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Periodo inválido.'));
    return q(`SELECT i.id, i.periodo, trim(m.apellidos || ' ' || m.nombres) medico, m.cmp, r.nombre regla, i.recetas, i.vendido::float, i.monto::float, i.estado,
                     ua.nombre "aprobadoPor", i.aprobado_en "aprobadoEn", i.entregado_en "entregadoEn", i.entrega
                FROM core.incentivo i JOIN core.medico m ON m.id = i.medico_id JOIN core.incentivo_regla r ON r.id = i.regla_id LEFT JOIN core.usuario ua ON ua.id = i.aprobado_por
               WHERE ($1 = '' OR i.periodo = $1) ORDER BY i.periodo DESC, i.monto DESC LIMIT 1000`, [periodo]);
  });

  // Propone los incentivos del mes con las reglas activas. Rehacer el cálculo solo toca los PROPUESTOS.
  app.post('/incentivos/calcular', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'incentivos.gestionar')) return;
    const p = z.object({ periodo: Periodo }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Periodo AAAA-MM.'));
    if (p.data.periodo > mesActual()) return reply.code(422).send(error(422, 'PERIODO_FUTURO', 'Ese mes todavía no empieza.'));
    const [ranking, reglas] = await Promise.all([rankingMedicos(p.data.periodo, null),
      q<{ id: string; tipo: string; valor: string; meta_tipo: string; meta_minima: string; tope: string | null }>('SELECT id, tipo, valor, meta_tipo, meta_minima, tope FROM core.incentivo_regla WHERE activo')]);
    if (!reglas.length) return reply.code(409).send(error(409, 'SIN_REGLAS', 'Crea al menos una regla de incentivo activa.'));
    const propuestos = await tx(async (c) => {
      await c.query("DELETE FROM core.incentivo WHERE periodo = $1 AND estado = 'PROPUESTO'", [p.data.periodo]);
      let n = 0;
      for (const m of ranking) for (const r of reglas) {
        const monto = montoIncentivo({ tipo: r.tipo, valor: num(r.valor), meta_tipo: r.meta_tipo, meta_minima: num(r.meta_minima), tope: r.tope === null ? null : num(r.tope) }, m);
        if (monto <= 0) continue;
        const ins = await c.query(`INSERT INTO core.incentivo (periodo, medico_id, regla_id, recetas, vendido, monto, calculado_por) VALUES ($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT (periodo, medico_id, regla_id) DO NOTHING`, [p.data.periodo, m.id, r.id, m.recetas, m.vendido, monto, req.usuario!.id]);
        n += ins.rowCount ?? 0;
      }
      return n;
    });
    await auditar({ ...actor(req), accion: 'INCENTIVOS_CALCULADOS', entidad: 'incentivo', entidadId: null, detalle: { periodo: p.data.periodo, propuestos }, ip: req.ip });
    return { propuestos };
  });

  // Aprobar (quien calcula no aprueba lo suyo), entregar (con qué se entregó) o anular.
  app.post('/incentivos/:id/:accion', { preHandler: autenticar }, async (req, reply) => {
    const { id, accion } = req.params as { id: string; accion: string };
    if (!['aprobar', 'entregar', 'anular'].includes(accion) || !uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'Acción inexistente.'));
    if (!exigir(req, reply, 'incentivos.aprobar')) return;
    const { entrega = '' } = (req.body ?? {}) as { entrega?: string };
    const i = await uno<{ estado: string; calculado_por: string | null; regla_creada: string | null; regla_editada: string | null }>(
      'SELECT i.estado, i.calculado_por, r.creado_por regla_creada, r.actualizado_por regla_editada FROM core.incentivo i JOIN core.incentivo_regla r ON r.id = i.regla_id WHERE i.id = $1', [id]);
    if (!i) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El incentivo no existe.'));
    const u = req.usuario!;
    let sql = '', params: unknown[] = [];
    if (accion === 'aprobar') {
      if (i.estado !== 'PROPUESTO') return reply.code(409).send(error(409, 'ESTADO_INVALIDO', 'Solo se aprueba un incentivo propuesto.'));
      // Doble control sin excepciones: ni quien calcula ni quien escribió o editó la regla aprueban.
      if ([i.calculado_por, i.regla_creada, i.regla_editada].includes(u.id)) return reply.code(403).send(error(403, 'DOBLE_CONTROL', 'Otra persona debe aprobar: calculaste este incentivo o escribiste su regla.'));
      sql = "UPDATE core.incentivo SET estado = 'APROBADO', aprobado_por = $1, aprobado_en = now() WHERE id = $2 AND estado = 'PROPUESTO'"; params = [u.id, id];
    } else if (accion === 'entregar') {
      if (i.estado !== 'APROBADO') return reply.code(409).send(error(409, 'ESTADO_INVALIDO', 'Solo se entrega un incentivo aprobado.'));
      if (String(entrega).trim().length < 3) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Indica qué se entregó (premio, transferencia, vale…).'));
      sql = "UPDATE core.incentivo SET estado = 'ENTREGADO', entregado_en = now(), entrega = $1 WHERE id = $2 AND estado = 'APROBADO'"; params = [String(entrega).trim().slice(0, 300), id];
    } else {
      if (i.estado === 'ENTREGADO' || i.estado === 'ANULADO') return reply.code(409).send(error(409, 'ESTADO_INVALIDO', 'Un incentivo entregado o anulado ya no se anula.'));
      sql = "UPDATE core.incentivo SET estado = 'ANULADO' WHERE id = $1 AND estado IN ('PROPUESTO','APROBADO')"; params = [id];
    }
    // Guardia de estado en el UPDATE: dos clics a la vez no aprueban ni entregan dos veces.
    if (!(await q(sql + ' RETURNING id', params)).length) return reply.code(409).send(error(409, 'ESTADO_INVALIDO', 'El incentivo cambió de estado mientras tanto.'));
    await auditar({ ...actor(req), accion: `INCENTIVO_${accion.toUpperCase()}`, entidad: 'incentivo', entidadId: id, detalle: { entrega }, ip: req.ip });
    return { ok: true };
  });

  /* ---------------------------------------------------------------- conciliación bancaria */
  app.get('/conciliacion/cuentas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'conciliacion.ver')) return;
    return q(`SELECT c.id, c.banco, c.nombre, c.numero, c.cci, c.moneda, c.activo,
                     coalesce((SELECT array_agg(codigo ORDER BY orden) FROM core.medio_pago WHERE cuenta_bancaria_id = c.id), '{}') medios,
                     (SELECT count(*)::int FROM core.extracto_movimiento e WHERE e.cuenta_id = c.id AND e.estado = 'PENDIENTE') pendientes
                FROM core.cuenta_bancaria c ORDER BY c.activo DESC, c.nombre`);
  });
  app.post('/conciliacion/cuentas', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'conciliacion.gestionar')) return;
    const p = z.object({ id: z.string().uuid().optional(), banco: z.string().trim().min(2).max(60), nombre: z.string().trim().min(2).max(80), numero: z.string().trim().max(30).default(''),
      cci: z.string().trim().regex(/^(\d{20})?$/, 'El CCI tiene 20 dígitos').default(''), moneda: z.enum(['PEN', 'USD']).default('PEN'), activo: z.boolean().default(true),
      medios: z.array(z.string().trim().toUpperCase().max(20)).max(20).default([]) }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data;
    if (d.medios.some((m) => ['EFECTIVO', 'CREDITO', 'CORTESIA', 'MIXTO'].includes(m))) return reply.code(422).send(error(422, 'MEDIO_INVALIDO', 'El efectivo, el crédito y la cortesía no se depositan en una cuenta.'));
    const id = await tx(async (c) => {
      const r = d.id
        ? (await c.query<{ id: string }>('UPDATE core.cuenta_bancaria SET banco=$1, nombre=$2, numero=$3, cci=$4, moneda=$5, activo=$6 WHERE id=$7 RETURNING id', [d.banco, d.nombre, d.numero, d.cci, d.moneda, d.activo, d.id])).rows[0]
        : (await c.query<{ id: string }>('INSERT INTO core.cuenta_bancaria (banco, nombre, numero, cci, moneda, activo) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [d.banco, d.nombre, d.numero, d.cci, d.moneda, d.activo])).rows[0];
      if (!r) throw Object.assign(new Error('La cuenta no existe.'), { status: 404 });
      await c.query('UPDATE core.medio_pago SET cuenta_bancaria_id = NULL WHERE cuenta_bancaria_id = $1', [r.id]);
      if (d.medios.length) await c.query('UPDATE core.medio_pago SET cuenta_bancaria_id = $1 WHERE codigo = ANY($2)', [r.id, d.medios]);
      return r.id;
    }).catch((e: { status?: number; message: string }) => { if (e.status) return reply.code(e.status).send(error(e.status, 'NO_ENCONTRADO', e.message)); throw e; });
    if (typeof id !== 'string') return id;
    await auditar({ ...actor(req), accion: d.id ? 'CUENTA_BANCARIA_EDITADA' : 'CUENTA_BANCARIA_CREADA', entidad: 'cuenta_bancaria', entidadId: id, detalle: { ...d, cci: d.cci ? '••••' : '' }, ip: req.ip });
    return reply.code(d.id ? 200 : 201).send({ id });
  });

  // Importa un extracto (filas ya leídas del Excel/CSV en el navegador) y concilia lo que calce.
  app.post('/conciliacion/cuentas/:id/extracto', { preHandler: autenticar, bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    if (!exigir(req, reply, 'conciliacion.gestionar')) return;
    const { id } = req.params as { id: string };
    const p = z.object({ archivo: z.string().trim().max(150).default(''), filas: z.array(z.record(z.string(), z.unknown())).min(1).max(5000) }).safeParse(req.body);
    if (!uuidOk(id) || !p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Envía entre 1 y 5000 filas.'));
    if (!(await uno('SELECT 1 FROM core.cuenta_bancaria WHERE id = $1 AND activo', [id]))) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La cuenta no existe o está inactiva.'));
    const errores: Array<{ fila: number; motivo: string }> = [];
    const validas: Array<z.infer<typeof Mov>> = [];
    for (const [i, f] of p.data.filas.entries()) {
      // Encabezados de cada banco: «N° Operación», «Nro. operación», «Referencia», «Importe», «Abono», «Glosa»…
      const k = Object.entries(f).map(([a, b]) => [a.toLowerCase().normalize('NFD').replace(/[^a-z]/g, ''), b] as const);
      // «Fecha operación» es la fecha, no el número de operación: solo la búsqueda de fecha mira esas columnas.
      const col = (...n: string[]) => k.find(([a]) => (n[0] === 'fecha') === a.includes('fecha') && n.some((x) => a.includes(x)))?.[1];
      const m = Mov.safeParse({ fecha: fechaExtracto(col('fecha')), descripcion: String(col('descrip', 'concepto', 'glosa', 'detalle') ?? '').trim(),
        operacion: String(col('operac', 'referencia', 'nrodoc') ?? '').trim(), monto: montoExtracto(col('monto', 'importe', 'abono')) });
      if (!m.success) errores.push({ fila: i + 2, motivo: m.error.issues[0]?.path[0] === 'fecha' ? 'Fecha ilegible' : m.error.issues[0]?.message ?? 'Fila inválida' });
      else validas.push(m.data);
    }
    const r = await tx(async (c) => {
      const ex = (await c.query<{ id: string }>('INSERT INTO core.extracto (cuenta_id, archivo, importado_por) VALUES ($1,$2,$3) RETURNING id', [id, p.data.archivo, req.usuario!.id])).rows[0];
      let nuevos = 0;
      for (const m of validas) {
        const ins = await c.query(`INSERT INTO core.extracto_movimiento (extracto_id, cuenta_id, fecha, descripcion, operacion, monto) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
          [ex.id, id, m.fecha, m.descripcion, m.operacion, m.monto.toFixed(2)]);
        nuevos += ins.rowCount ?? 0;
      }
      return { extractoId: ex.id, nuevos };
    });
    const conciliados = await conciliarAuto(id, req.usuario!.id);
    await auditar({ ...actor(req), accion: 'EXTRACTO_IMPORTADO', entidad: 'cuenta_bancaria', entidadId: id, detalle: { archivo: p.data.archivo, nuevos: r.nuevos, conciliados, errores: errores.length }, ip: req.ip });
    return reply.code(201).send({ ...r, repetidos: validas.length - r.nuevos, conciliados, errores });
  });

  // Movimientos del banco y pagos del sistema de una cuenta, para revisar y conciliar a mano.
  app.get('/conciliacion/cuentas/:id', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'conciliacion.ver')) return;
    const { id } = req.params as { id: string };
    const { desde = '', hasta = '' } = req.query as { desde?: string; hasta?: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La cuenta no existe.'));
    const d = /^\d{4}-\d{2}-\d{2}$/.test(desde) ? desde : new Date(Date.now() - 5 * 36e5 - 30 * 864e5).toISOString().slice(0, 10);
    const h = /^\d{4}-\d{2}-\d{2}$/.test(hasta) ? hasta : new Date(Date.now() - 5 * 36e5).toISOString().slice(0, 10);
    const [movimientos, pagos] = await Promise.all([
      q(`SELECT e.id, e.fecha::text, e.descripcion, e.operacion, e.monto::float, e.estado, e.automatico, e.venta_pago_id "ventaPagoId", v.codigo venta
           FROM core.extracto_movimiento e LEFT JOIN core.venta_pago p ON p.id = e.venta_pago_id LEFT JOIN core.venta v ON v.id = p.venta_id
          WHERE e.cuenta_id = $1 AND e.fecha BETWEEN $2::date AND $3::date ORDER BY e.fecha DESC, e.monto DESC LIMIT 2000`, [id, d, h]),
      q(`SELECT p.id, (p.creado_en AT TIME ZONE 'America/Lima')::date::text fecha, p.medio, p.monto::float, p.referencia, v.codigo venta, a.nombre agencia,
                EXISTS (SELECT 1 FROM core.extracto_movimiento e WHERE e.venta_pago_id = p.id) conciliado
           FROM core.venta_pago p JOIN core.venta v ON v.id = p.venta_id AND v.estado = 'CONFIRMADA' LEFT JOIN core.agencia a ON a.id = v.agencia_id
           JOIN core.medio_pago mp ON mp.codigo = p.medio AND mp.cuenta_bancaria_id = $1
          WHERE p.creado_en >= $2::date AND p.creado_en < $3::date + 1 ORDER BY p.creado_en DESC LIMIT 2000`, [id, d, h]),
    ]);
    return { desde: d, hasta: h, movimientos, pagos };
  });

  app.post('/conciliacion/movimientos/:id/:accion', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'conciliacion.gestionar')) return;
    const { id, accion } = req.params as { id: string; accion: string };
    if (!uuidOk(id) || !['conciliar', 'ignorar', 'liberar'].includes(accion)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'Acción inexistente.'));
    const m = await uno<{ cuenta_id: string; estado: string; monto: string }>('SELECT cuenta_id, estado, monto FROM core.extracto_movimiento WHERE id = $1', [id]);
    if (!m) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El movimiento no existe.'));
    if (accion === 'liberar') {
      await q("UPDATE core.extracto_movimiento SET estado = 'PENDIENTE', venta_pago_id = NULL, conciliado_por = NULL, conciliado_en = NULL, automatico = false WHERE id = $1", [id]);
    } else if (accion === 'ignorar') {
      if (m.estado !== 'PENDIENTE') return reply.code(409).send(error(409, 'ESTADO_INVALIDO', 'Libera el movimiento antes de ignorarlo.'));
      await q("UPDATE core.extracto_movimiento SET estado = 'IGNORADO', conciliado_por = $1, conciliado_en = now() WHERE id = $2", [req.usuario!.id, id]);
    } else {
      const ventaPagoId = String((req.body as { ventaPagoId?: unknown } | null)?.ventaPagoId ?? '');
      if (m.estado !== 'PENDIENTE') return reply.code(409).send(error(409, 'ESTADO_INVALIDO', 'El movimiento ya no está pendiente.'));
      if (!/^\d{1,18}$/.test(ventaPagoId)) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Elige el pago del sistema.'));
      const p = await uno<{ monto: string; cuenta: string | null }>(
        'SELECT p.monto, mp.cuenta_bancaria_id::text cuenta FROM core.venta_pago p JOIN core.medio_pago mp ON mp.codigo = p.medio WHERE p.id = $1', [ventaPagoId]);
      if (!p || p.cuenta !== m.cuenta_id) return reply.code(422).send(error(422, 'OTRA_CUENTA', 'Ese pago no corresponde a un medio de esta cuenta.'));
      if (Math.abs(num(p.monto) - num(m.monto)) > 0.005) return reply.code(422).send(error(422, 'MONTO_DISTINTO', 'Los montos no coinciden.'));
      try {
        await q("UPDATE core.extracto_movimiento SET estado = 'CONCILIADO', venta_pago_id = $1, conciliado_por = $2, conciliado_en = now(), automatico = false WHERE id = $3", [ventaPagoId, req.usuario!.id, id]);
      } catch (e) {
        if ((e as { code?: string }).code === '23505') return reply.code(409).send(error(409, 'YA_CONCILIADO', 'Ese pago ya está conciliado con otro movimiento.'));
        throw e;
      }
    }
    await auditar({ ...actor(req), accion: `CONCILIACION_${accion.toUpperCase()}`, entidad: 'extracto_movimiento', entidadId: id, detalle: (req.body ?? {}) as Record<string, unknown>, ip: req.ip });
    return { ok: true };
  });

  app.post('/conciliacion/cuentas/:id/auto', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'conciliacion.gestionar')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'La cuenta no existe.'));
    return { conciliados: await conciliarAuto(id, req.usuario!.id) };
  });

  /* ---------------------------------------------------------------- WhatsApp (wa.me) */
  // Arma el mensaje con la plantilla, exige el consentimiento del paciente para avisos y recordatorios, lo registra
  // en su ficha y devuelve el enlace wa.me que abre el navegador.
  app.post('/whatsapp/mensajes', { preHandler: autenticar, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!exigir(req, reply, 'whatsapp.enviar')) return;
    const p = z.object({
      tipo: z.enum(['PREPARACION_LISTA', 'COMPROBANTE', 'COTIZACION', 'RECORDATORIO', 'OTRO']),
      pacienteId: z.string().uuid().nullable().optional(),
      telefono: z.string().trim().default(''),
      referencia: z.string().trim().max(60).default(''),
      nombre: z.string().trim().max(200).default(''),
      monto: z.number().min(0).max(10_000_000).optional(),
      texto: z.string().trim().max(1500).optional(),
    }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Datos inválidos.'));
    const d = p.data, u = req.usuario!;
    let telefono = d.telefono.replace(/\D/g, ''), paciente = '';
    if (d.pacienteId) {
      const pa = await uno<{ nombres: string; apellidos: string; whatsapp: string; consentimiento_whatsapp: boolean }>(
        'SELECT nombres, apellidos, whatsapp, consentimiento_whatsapp FROM core.paciente WHERE id = $1', [d.pacienteId]);
      if (!pa) return reply.code(422).send(error(422, 'PACIENTE_INEXISTENTE', 'El paciente no existe.'));
      // Cualquier mensaje a un paciente identificado exige su consentimiento (Ley 29733), no solo los avisos.
      if (!pa.consentimiento_whatsapp) {
        return reply.code(409).send(error(409, 'SIN_CONSENTIMIENTO', 'El paciente no autorizó mensajes de WhatsApp (ficha del paciente → consentimiento).'));
      }
      telefono ||= pa.whatsapp;
      paciente = pa.nombres.split(' ')[0];
    }
    if (/^9\d{8}$/.test(telefono)) telefono = `51${telefono}`;
    if (!/^\d{9,15}$/.test(telefono)) return reply.code(422).send(error(422, 'SIN_WHATSAPP', 'Falta un número de WhatsApp válido (con código de país).'));
    const [cfg, ag] = await Promise.all([uno<{ valor: Record<string, string> }>("SELECT valor FROM core.configuracion WHERE clave = 'whatsapp'"),
      uno<{ nombre: string }>('SELECT nombre FROM core.agencia WHERE id::text = $1', [u.agenciaId])]);
    const plantilla = d.texto ?? cfg?.valor?.[d.tipo] ?? PLANTILLA_POR_DEFECTO[d.tipo];
    const texto = plantilla.replace(/\{(\w+)\}/g, (_, k: string) => ({ paciente: paciente || d.nombre, nombre: d.nombre || paciente, referencia: d.referencia,
      agencia: ag?.nombre ?? '', monto: d.monto !== undefined ? d.monto.toFixed(2) : '' }[k] ?? '')).replace(/\s+/g, ' ')
      .replace(/ +([,.])/g, '$1').trim(); // sin nombre: «Hola, …» y no «Hola , …»
    if (!texto) return reply.code(422).send(error(422, 'SIN_TEXTO', 'Escribe el mensaje.'));
    const r = await uno<{ id: string }>(`INSERT INTO core.mensaje_whatsapp (paciente_id, agencia_id, telefono, tipo, referencia, texto, enviado_por) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [d.pacienteId ?? null, uuidOk(u.agenciaId) ? u.agenciaId : null, telefono, d.tipo, d.referencia, texto, u.id]);
    return reply.code(201).send({ id: r!.id, url: `https://wa.me/${telefono}?text=${encodeURIComponent(texto)}`, texto });
  });

  app.get('/pacientes/:id/mensajes', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'pacientes.ver')) return;
    const { id } = req.params as { id: string };
    if (!uuidOk(id)) return reply.code(404).send(error(404, 'NO_ENCONTRADO', 'El paciente no existe.'));
    return q(`SELECT m.creado_en "creadoEn", m.tipo, m.referencia, m.texto, u.nombre "enviadoPor" FROM core.mensaje_whatsapp m LEFT JOIN core.usuario u ON u.id = m.enviado_por
               WHERE m.paciente_id = $1 ORDER BY m.creado_en DESC LIMIT 100`, [id]);
  });
}
