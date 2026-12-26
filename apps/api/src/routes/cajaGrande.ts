import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { q, tx, num } from '../db.js';
import { autenticar, exigir, error } from '../seguridad.js';
import { auditar } from '../auditoria.js';
import { actor, fallo, responder } from './almacen.js';

/**
 * Caja grande (audio del cliente, 09/11/2026): repositorio de todos los ingresos, en efectivo (caja fuerte) y en
 * cuentas bancarias o billeteras. Libro de movimientos: saldo de una cuenta = suma de sus movimientos vigentes.
 * Toda salida se valida contra el saldo con la cuenta bloqueada (dos pagos a la vez no la sobregiran).
 * Nada se borra: un movimiento se anula junto con el documento que lo originó.
 */

export type TipoMovimiento = 'SALDO_INICIAL' | 'AJUSTE' | 'RENDICION' | 'CIERRE_CAJA_CHICA' | 'FONDO_CAJA_CHICA'
  | 'PAGO_COMPRA' | 'PAGO_COSTO' | 'DEPOSITO_SALIDA' | 'DEPOSITO_ENTRADA' | 'ANULACION_COBRO' | 'CIERRE_TURNO';

const dos = (n: number) => Math.round(n * 100) / 100;

/** Registra un movimiento (+ entra, − sale). Una salida no puede superar el saldo de la cuenta. */
export async function moverCaja(c: PoolClient, m: { cuenta: string; monto: number; tipo: TipoMovimiento; concepto: string; referencia?: string | null; origenId?: string | null; usuarioId: string; medio?: string }) {
  const monto = dos(m.monto);
  if (monto === 0) return null;
  const cta = (await c.query<{ nombre: string }>('SELECT nombre FROM core.cuenta_caja WHERE codigo = $1 AND activo FOR UPDATE', [m.cuenta])).rows[0];
  if (!cta) throw fallo(422, `La cuenta de caja grande ${m.cuenta} no existe o está inactiva.`);
  // El cierre de un turno registra dinero que ya se movió (una devolución por Yape): no se frena por el saldo.
  if (monto < 0 && m.tipo !== 'CIERRE_TURNO') {
    const saldo = num((await c.query<{ s: string }>('SELECT core.saldo_cuenta($1) s', [m.cuenta])).rows[0].s);
    // Sin decir cuánto hay: quien paga no necesariamente ve la caja grande (los saldos están en Finanzas → Caja grande).
    if (-monto > saldo + 0.005) throw fallo(422, `No hay saldo suficiente en «${cta.nombre}».`);
  }
  return (await c.query<{ codigo: string }>(`INSERT INTO core.movimiento_caja (cuenta, tipo, monto, concepto, referencia, origen_id, usuario_id, medio)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING codigo`, [m.cuenta, m.tipo, monto.toFixed(2), m.concepto.slice(0, 200), m.referencia ?? null, m.origenId ?? null, m.usuarioId, m.medio ?? null])).rows[0].codigo;
}

/** Anula los movimientos de un documento (pago anulado, caja reabierta…): el dinero vuelve a su cuenta. */
export async function anularMovimientos(c: PoolClient, origenId: string, usuarioId: string, motivo: string) {
  await c.query(`UPDATE core.movimiento_caja SET estado = 'ANULADO', anulado_por = $2, anulado_en = now(), motivo_anulacion = $3
    WHERE origen_id = $1 AND estado = 'VIGENTE'`, [origenId, usuarioId, motivo.slice(0, 300)]);
}

/** Cuenta donde se guarda el efectivo: la del medio de pago en efectivo (el que sale de caja chica). */
export async function cuentaEfectivo(c: PoolClient): Promise<string> {
  const r = (await c.query<{ cuenta: string }>(`SELECT coalesce(
      (SELECT m.cuenta_caja FROM core.medio_pago m JOIN core.cuenta_caja k ON k.codigo = m.cuenta_caja AND k.activo WHERE m.caja_chica AND m.activo ORDER BY m.orden LIMIT 1),
      (SELECT codigo FROM core.cuenta_caja WHERE tipo = 'EFECTIVO' AND activo ORDER BY orden LIMIT 1)) cuenta`)).rows[0];
  if (!r?.cuenta) throw fallo(422, 'No hay una cuenta de efectivo en caja grande: créala en Maestros → Tablas auxiliares → Cuentas de caja.');
  return r.cuenta;
}

/** Lo rendido por medio de pago al cerrar un turno: lo contado, sin el sencillo inicial (se queda en la caja) y con lo que ya se llevó a la caja fuerte. */
export function rendido(t: { contado: Record<string, number>; esperado: Record<string, number>; montoInicial: number; retiros: number }): Record<string, number> {
  const r: Record<string, number> = {};
  for (const m of new Set([...Object.keys(t.esperado), ...Object.keys(t.contado), 'EFECTIVO'])) {
    // Esperado negativo = devoluciones mayores que los cobros: no hay nada que contar, el dinero salió de la cuenta.
    const base = (t.esperado[m] ?? 0) < 0 && !t.contado[m] ? t.esperado[m] : t.contado[m] ?? 0;
    r[m] = dos(base + (m === 'EFECTIVO' ? t.retiros - t.montoInicial : 0));
  }
  return r;
}

/**
 * El cierre de un turno entra a Caja grande: un movimiento por medio de pago, en la cuenta de ese medio, una sola vez.
 * Si a un medio le falta su cuenta no entra nada y devuelve qué falta: el turno cierra igual y queda por ingresar.
 */
export async function ingresarCierre(c: PoolClient, turnoId: string, usuarioId: string): Promise<{ total: number; falta: string; omitido: number }> {
  const t = (await c.query<{ codigo: string; contado: Record<string, number>; esperado: Record<string, number>; monto_inicial: string; retiros: string; cerrado_en: Date; dia: string; caja: string; agencia: string; cajero: string }>(
    `SELECT t.codigo, t.contado, t.esperado, t.monto_inicial, t.cerrado_en, to_char(t.cerrado_en AT TIME ZONE 'America/Lima', 'DD/MM/YYYY') dia, k.nombre caja, a.nombre agencia, u.nombre cajero,
            (SELECT coalesce(sum(m.monto), 0) FROM core.turno_movimiento m WHERE m.turno_id = t.id AND m.a_caja_grande) retiros
       FROM core.turno_caja t JOIN core.caja k ON k.id = t.caja_id JOIN core.agencia a ON a.id = t.agencia_id JOIN core.usuario u ON u.id = t.usuario_id
      WHERE t.id = $1 AND t.estado = 'CERRADO' AND t.en_caja_grande IS NULL FOR UPDATE OF t`, [turnoId])).rows[0];
  if (!t) return { total: 0, falta: '', omitido: 0 };
  const montos = Object.entries(rendido({ contado: t.contado ?? {}, esperado: t.esperado ?? {}, montoInicial: num(t.monto_inicial), retiros: num(t.retiros) })).filter(([, v]) => v !== 0);
  const medios = (await c.query<{ codigo: string; nombre: string; cuenta: string | null; ya: boolean }>(
    `SELECT m.codigo, m.nombre, k.codigo cuenta,
            EXISTS (SELECT 1 FROM core.movimiento_caja x WHERE x.cuenta = k.codigo AND x.tipo = 'SALDO_INICIAL' AND x.estado = 'VIGENTE' AND x.creado_en > $2) ya
       FROM core.medio_pago m LEFT JOIN core.cuenta_caja k ON k.codigo = m.cuenta_caja AND k.activo WHERE m.codigo = ANY($1)`, [montos.map(([m]) => m), t.cerrado_en])).rows;
  const sinCuenta = montos.map(([m]) => medios.find((x) => x.codigo === m) ?? { codigo: m, nombre: m, cuenta: null, ya: false }).filter((x) => !x.cuenta).map((x) => x.nombre);
  if (sinCuenta.length) return { total: 0, omitido: 0, falta: `Falta elegir a qué cuenta llega: ${sinCuenta.join(', ')} (Maestros → Tablas auxiliares → Medios de pago).` };
  // Cuentas en orden fijo: dos cierres a la vez no se traban.
  const filas = montos.map(([medio, monto]) => ({ medio, monto, x: medios.find((y) => y.codigo === medio)! })).sort((a, b) => a.x.cuenta!.localeCompare(b.x.cuenta!) || a.medio.localeCompare(b.medio));
  let total = 0, omitido = 0;
  for (const { medio, monto, x } of filas) {
    // El saldo inicial se contó después de este cierre: ya incluye este dinero.
    if (x.ya) { omitido = dos(omitido + monto); continue; }
    await moverCaja(c, { cuenta: x.cuenta!, monto, tipo: 'CIERRE_TURNO', medio, referencia: t.codigo, origenId: turnoId, usuarioId, concepto: `Cierre del ${t.dia} · ${x.nombre} · ${t.caja}, ${t.agencia} · ${t.cajero}` });
    total = dos(total + monto);
  }
  await c.query('UPDATE core.turno_caja SET en_caja_grande = now() WHERE id = $1', [turnoId]);
  return { total, falta: '', omitido };
}

/** Reapertura de un turno: su dinero sale de Caja grande (movimientos anulados con motivo). No se puede si ya se usó. */
export async function retirarCierre(c: PoolClient, turnoId: string, usuarioId: string, motivo: string) {
  const filas = (await c.query<{ cuenta: string; monto: string }>("SELECT cuenta, sum(monto) monto FROM core.movimiento_caja WHERE origen_id = $1 AND tipo = 'CIERRE_TURNO' AND estado = 'VIGENTE' GROUP BY cuenta ORDER BY cuenta", [turnoId])).rows;
  await c.query('SELECT 1 FROM core.cuenta_caja WHERE codigo = ANY($1) ORDER BY codigo FOR UPDATE', [filas.map((f) => f.cuenta)]);
  for (const f of filas.filter((x) => num(x.monto) > 0)) {
    const k = (await c.query<{ nombre: string; s: string }>('SELECT nombre, core.saldo_cuenta(codigo) s FROM core.cuenta_caja WHERE codigo = $1', [f.cuenta])).rows[0];
    if (num(k.s) - num(f.monto) < -0.005) throw fallo(422, `No se puede reabrir: el dinero de este cierre ya salió de «${k.nombre}».`);
  }
  await anularMovimientos(c, turnoId, usuarioId, motivo);
}

export async function rutasCajaGrande(app: FastifyInstance) {
  app.get('/caja-grande', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.grande.ver')) return;
    const p = z.object({ cuenta: z.string().trim().toUpperCase().max(20).optional(), limite: z.coerce.number().int().min(1).max(1000).default(300) }).safeParse(req.query);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Filtro inválido.'));
    const cuentas = await q<Record<string, string>>(`SELECT k.codigo, k.nombre, k.tipo, k.banco, b.nombre banco_nombre, k.numero, k.activo, core.saldo_cuenta(k.codigo) saldo,
        NOT EXISTS (SELECT 1 FROM core.movimiento_caja m WHERE m.cuenta = k.codigo AND m.estado = 'VIGENTE' AND m.tipo <> 'CIERRE_TURNO') sin_inicial
      FROM core.cuenta_caja k LEFT JOIN core.banco b ON b.codigo = k.banco ORDER BY k.activo DESC, k.orden, k.codigo`);
    const movimientos = await q<Record<string, string>>(`SELECT m.codigo, m.cuenta, k.nombre cuenta_nombre, m.tipo, m.monto, m.concepto, m.referencia, m.estado,
        m.creado_en::text creado_en, u.nombre usuario, m.motivo_anulacion, CASE WHEN m.tipo = 'CIERRE_TURNO' THEN m.origen_id END turno_id
      FROM core.movimiento_caja m JOIN core.cuenta_caja k ON k.codigo = m.cuenta JOIN core.usuario u ON u.id = m.usuario_id
      WHERE ($1::text IS NULL OR m.cuenta = $1) ORDER BY m.creado_en DESC, m.codigo DESC LIMIT $2`, [p.data.cuenta ?? null, p.data.limite]);
    // Rendiciones de vendedores que caja aún no recibe: no entran a caja grande hasta que alguien las recibe en Cobranza.
    const pend = (await q<{ n: string; total: string }>(`SELECT count(*) n, coalesce(sum(total), 0) total FROM core.rendicion_cobranza WHERE estado = 'PENDIENTE'`))[0];
    // Cierres que aún no entraron: los anteriores a esta conexión o los que esperan que su medio de pago tenga cuenta.
    const cierres = (await q<{ n: string }>("SELECT count(*) n FROM core.turno_caja WHERE estado = 'CERRADO' AND en_caja_grande IS NULL"))[0];
    return {
      cierresPorIngresar: num(cierres.n),
      porRecibir: { cantidad: num(pend.n), total: num(pend.total) },
      cuentas: cuentas.map((k) => ({ codigo: k.codigo, nombre: k.nombre, tipo: k.tipo, banco: k.banco_nombre, numero: k.numero, activo: Boolean(k.activo), saldo: num(k.saldo), sinInicial: Boolean(k.sin_inicial) })),
      total: dos(cuentas.filter((k) => k.activo).reduce((t, k) => t + num(k.saldo), 0)),
      movimientos: movimientos.map((m) => ({ codigo: m.codigo, cuenta: m.cuenta, cuentaNombre: m.cuenta_nombre, tipo: m.tipo, monto: num(m.monto), concepto: m.concepto,
        referencia: m.referencia, estado: m.estado, fecha: m.creado_en, usuario: m.usuario, motivoAnulacion: m.motivo_anulacion, turnoId: m.turno_id })),
    };
  });

  // Lleva a Caja grande los cierres que aún no entraron. Repetirlo no duplica: cada turno entra una vez.
  app.post('/caja-grande/ingresar-cierres', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.grande.gestionar')) return;
    return responder(reply, 'MOVIMIENTO_INVALIDO', async () => {
      const r = await tx(async (c) => {
        const turnos = (await c.query<{ id: string; codigo: string }>("SELECT id, codigo FROM core.turno_caja WHERE estado = 'CERRADO' AND en_caja_grande IS NULL ORDER BY cerrado_en FOR UPDATE")).rows;
        const s = { ingresados: [] as string[], total: 0, omitido: 0, faltan: [] as string[] };
        for (const t of turnos) {
          const x = await ingresarCierre(c, t.id, req.usuario!.id);
          if (x.falta) { s.faltan.push(`${t.codigo}: ${x.falta}`); continue; }
          s.ingresados.push(t.codigo); s.total = dos(s.total + x.total); s.omitido = dos(s.omitido + x.omitido);
        }
        return s;
      });
      if (r.ingresados.length) await auditar({ ...actor(req), accion: 'CAJA_GRANDE_CIERRES_INGRESADOS', entidad: 'movimiento_caja', entidadId: r.ingresados.join(', ').slice(0, 200), detalle: r });
      return r;
    });
  });

  // Para elegir de qué cuenta sale un pago. El saldo solo para quien ve la caja grande: al pagar no se muestra cuánto hay
  // (el servidor valida que alcance al registrar el pago).
  app.get('/caja-grande/cuentas', { preHandler: autenticar }, async (req, reply) => {
    if (!['compras.pagar', 'caja.grande.ver'].some((x) => req.usuario!.permisos.has(x))) return reply.code(403).send(error(403, 'SIN_PERMISO', 'Falta el permiso compras.pagar.'));
    const verSaldo = req.usuario!.permisos.has('caja.grande.ver');
    return (await q<{ codigo: string; nombre: string; tipo: string; saldo: string }>(`SELECT codigo, nombre, tipo, core.saldo_cuenta(codigo) saldo FROM core.cuenta_caja WHERE activo ORDER BY orden, codigo`))
      .map((k) => ({ codigo: k.codigo, nombre: k.nombre, tipo: k.tipo, ...(verSaldo ? { saldo: num(k.saldo) } : {}) }));
  });

  // Movimientos manuales: saldo inicial (una vez por cuenta), depósito entre cuentas y ajuste con motivo.
  const Manual = z.discriminatedUnion('tipo', [
    z.object({ tipo: z.literal('SALDO_INICIAL'), cuenta: z.string().trim().toUpperCase(), monto: z.number().positive().max(100_000_000), concepto: z.string().trim().max(200).default('Saldo inicial') }),
    z.object({ tipo: z.literal('DEPOSITO'), cuenta: z.string().trim().toUpperCase(), cuentaDestino: z.string().trim().toUpperCase(), monto: z.number().positive().max(100_000_000),
      concepto: z.string().trim().max(200).default(''), nroOperacion: z.string().trim().toUpperCase().max(30).default('') }),
    z.object({ tipo: z.literal('AJUSTE'), cuenta: z.string().trim().toUpperCase(), monto: z.number().min(-100_000_000).max(100_000_000).refine((n) => n !== 0, 'El ajuste no puede ser 0'),
      concepto: z.string().trim().min(5, 'Indica el motivo del ajuste (mínimo 5 caracteres)').max(200) }),
  ]);

  app.post('/caja-grande/movimientos', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.grande.gestionar')) return;
    const p = Manual.safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', p.error.issues[0]?.message ?? 'Movimiento inválido.'));
    const d = p.data;
    const u = req.usuario!.id;
    return responder(reply, 'MOVIMIENTO_INVALIDO', async () => {
      const codigos = await tx(async (c) => {
        if (d.tipo === 'SALDO_INICIAL') {
          await c.query('SELECT 1 FROM core.cuenta_caja WHERE codigo = $1 FOR UPDATE', [d.cuenta]);
          if ((await c.query(`SELECT 1 FROM core.movimiento_caja WHERE cuenta = $1 AND estado = 'VIGENTE' AND tipo <> 'CIERRE_TURNO' LIMIT 1`, [d.cuenta])).rowCount) {
            throw fallo(409, 'La cuenta ya tiene movimientos: corrige su saldo con un ajuste.');
          }
          // Se escribe cuánto hay HOY: lo que ya entró por cierres de turno no se suma otra vez.
          const saldo = num((await c.query<{ s: string }>('SELECT core.saldo_cuenta($1) s', [d.cuenta])).rows[0].s);
          if (dos(d.monto - saldo) === 0) throw fallo(409, 'La cuenta ya tiene ese saldo por los cierres de turno: no hace falta registrarlo.');
          return [await moverCaja(c, { cuenta: d.cuenta, monto: d.monto - saldo, tipo: 'SALDO_INICIAL', concepto: d.concepto || 'Saldo inicial', usuarioId: u })];
        }
        if (d.tipo === 'AJUSTE') return [await moverCaja(c, { cuenta: d.cuenta, monto: d.monto, tipo: 'AJUSTE', concepto: d.concepto, usuarioId: u })];
        if (d.cuenta === d.cuentaDestino) throw fallo(422, 'Elige dos cuentas distintas.');
        // Bloqueo en orden fijo: dos depósitos cruzados (A→B y B→A) no se traban.
        await c.query('SELECT 1 FROM core.cuenta_caja WHERE codigo = ANY($1) ORDER BY codigo FOR UPDATE', [[d.cuenta, d.cuentaDestino]]);
        const ref = d.nroOperacion ? `Op. ${d.nroOperacion}` : null;
        const concepto = d.concepto || 'Depósito entre cuentas';
        // Las dos patas comparten origen: se anulan juntas.
        const par = randomUUID();
        const salida = await moverCaja(c, { cuenta: d.cuenta, monto: -d.monto, tipo: 'DEPOSITO_SALIDA', concepto, referencia: ref, origenId: par, usuarioId: u });
        const entrada = await moverCaja(c, { cuenta: d.cuentaDestino, monto: d.monto, tipo: 'DEPOSITO_ENTRADA', concepto, referencia: ref, origenId: par, usuarioId: u });
        return [salida, entrada];
      });
      await auditar({ ...actor(req), accion: `CAJA_GRANDE_${d.tipo}`, entidad: 'movimiento_caja', entidadId: codigos.join(', '), detalle: d });
      return reply.code(201).send({ codigos });
    });
  });

  // Anular un movimiento manual (los de pagos, rendiciones y caja chica se anulan desde su documento).
  app.post('/caja-grande/movimientos/:codigo/anular', { preHandler: autenticar }, async (req, reply) => {
    if (!exigir(req, reply, 'caja.grande.gestionar')) return;
    const { codigo } = req.params as { codigo: string };
    const p = z.object({ motivo: z.string().trim().min(5).max(300) }).safeParse(req.body);
    if (!p.success) return reply.code(422).send(error(422, 'DATOS_INVALIDOS', 'Indica el motivo (mínimo 5 caracteres).'));
    return responder(reply, 'MOVIMIENTO_INVALIDO', async () => {
      const anulados = await tx(async (c) => {
        const m = (await c.query<{ tipo: string; origen_id: string | null }>(`SELECT tipo, origen_id FROM core.movimiento_caja WHERE codigo = $1 AND estado = 'VIGENTE'`, [codigo])).rows[0];
        if (!m) throw fallo(409, 'El movimiento no existe o ya está anulado.');
        if (!['SALDO_INICIAL', 'AJUSTE', 'DEPOSITO_SALIDA', 'DEPOSITO_ENTRADA'].includes(m.tipo)) {
          throw fallo(409, m.tipo === 'CIERRE_TURNO' ? 'Este ingreso viene del cierre de un turno: reabre el turno en Caja por turno.' : 'Este movimiento viene de un pago, una rendición o una caja chica: anúlalo desde ese documento.');
        }
        // Un depósito se anula completo: sus dos patas comparten origen.
        const filas = (await c.query<{ codigo: string; cuenta: string; monto: string }>(`SELECT codigo, cuenta, monto FROM core.movimiento_caja
          WHERE estado = 'VIGENTE' AND (codigo = $1 OR ($2::uuid IS NOT NULL AND origen_id = $2)) ORDER BY cuenta FOR UPDATE`,
          [codigo, m.tipo.startsWith('DEPOSITO') ? m.origen_id : null])).rows;
        // Bloquea las cuentas (como moverCaja) antes de mirar su saldo: sin esto, un pago simultáneo la deja en negativo.
        await c.query('SELECT 1 FROM core.cuenta_caja WHERE codigo = ANY($1) ORDER BY codigo FOR UPDATE', [[...new Set(filas.map((f) => f.cuenta))]]);
        // Anular una entrada no puede dejar la cuenta en negativo (ese dinero ya se usó).
        for (const f of filas.filter((x) => num(x.monto) > 0)) {
          const saldo = num((await c.query<{ s: string }>('SELECT core.saldo_cuenta($1) s', [f.cuenta])).rows[0].s);
          if (saldo - num(f.monto) < -0.005) throw fallo(422, `No se puede anular: la cuenta ${f.cuenta} quedaría en negativo (ya se usó ese dinero).`);
        }
        await c.query(`UPDATE core.movimiento_caja SET estado = 'ANULADO', anulado_por = $2, anulado_en = now(), motivo_anulacion = $3 WHERE codigo = ANY($1)`,
          [filas.map((f) => f.codigo), req.usuario!.id, p.data.motivo]);
        return filas.map((f) => f.codigo);
      });
      await auditar({ ...actor(req), accion: 'CAJA_GRANDE_ANULADO', entidad: 'movimiento_caja', entidadId: anulados.join(', '), detalle: { motivo: p.data.motivo } });
      return { anulados };
    });
  });
}
