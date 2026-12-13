import { pool } from '../src/db.js';
import { hashClave } from '../src/seguridad.js';

/**
 * Semilla de Dermofarm: base LIMPIA, sin productos, ventas ni datos de ejemplo.
 * Las migraciones ya dejan roles, permisos, menú, parámetros, la agencia principal y sus almacenes;
 * aquí solo se crea un usuario por rol para empezar a trabajar y probar los permisos.
 *
 *   SEED_CLAVE='…' pnpm db:seed      (la clave la elige quien instala; mínimo 10 caracteres)
 *
 * Es idempotente: volver a correrla restablece la clave de estos usuarios y no borra nada.
 * En producción no se usa: el primer acceso se crea con db/superadmin.ts.
 */
if (process.env.NODE_ENV === 'production' && process.env.SEED_FORZAR !== 'si') {
  console.error('Semilla bloqueada en producción. Crea el primer acceso con: pnpm --filter @dermofarm/api superadmin');
  process.exit(1);
}

const clave = process.env.SEED_CLAVE ?? '';
if (clave.length < 10) {
  console.error('Define SEED_CLAVE (mínimo 10 caracteres) en el .env: es la contraseña inicial de los usuarios de la semilla.');
  process.exit(1);
}

// [nombre, usuario, rol] — un usuario por rol de la matriz del PDF (§9).
const USUARIOS: Array<[string, string, string]> = [
  ['Administrador Dermofarm', 'admin', 'ADMINISTRADOR'],
  ['Gerencia Dermofarm', 'gerente', 'GERENTE'],
  ['Químico Farmacéutico', 'qf', 'QF'],
  ['Preparador', 'preparador', 'PRODUCCION'],
  ['Cajero / Vendedor', 'cajero', 'VENDEDOR'],
  ['Almacén', 'almacen', 'ALMACEN'],
  ['Contabilidad', 'contador', 'CONTADOR'],
];

async function main() {
  const c = await pool.connect();
  try {
    const migrada = await c.query("SELECT 1 FROM core.schema_migracion WHERE version = '091_maestros_farmacia'");
    if (!migrada.rowCount) throw new Error('Primero aplica las migraciones: pnpm db:migrate');

    await c.query('BEGIN');
    // Catálogos de farmacia: categorías iniciales y fuera los heredados que nadie usa.
    await c.query('SELECT core.catalogos_farmacia()');
    const hash = hashClave(clave);
    for (const [nombre, usuario, rol] of USUARIOS) {
      const u = (await c.query<{ id: string }>(
        `INSERT INTO core.usuario (nombre, usuario, clave_hash) VALUES ($1, $2, $3)
         ON CONFLICT ((lower(usuario))) DO UPDATE SET clave_hash = EXCLUDED.clave_hash, estado = 'ACTIVO', eliminado_en = NULL
         RETURNING id`, [nombre, usuario, hash])).rows[0];
      await c.query('DELETE FROM core.usuario_rol WHERE usuario_id = $1', [u.id]);
      // El trigger de la migración 087 le asigna la agencia principal con este rol.
      await c.query('INSERT INTO core.usuario_rol (usuario_id, rol_id) VALUES ($1, $2)', [u.id, rol]);
      await c.query('DELETE FROM core.intento_login WHERE usuario = lower($1)', [usuario]);
    }
    await c.query('COMMIT');

    const r = await c.query(`SELECT u.usuario, ua.rol_id AS rol, a.nombre AS agencia
                               FROM core.usuario u JOIN core.usuario_agencia ua ON ua.usuario_id = u.id
                               JOIN core.agencia a ON a.id = ua.agencia_id
                              WHERE u.usuario = ANY($1) ORDER BY u.usuario`, [USUARIOS.map((x) => x[1])]);
    console.table(r.rows);
    console.log('Semilla de Dermofarm lista. La contraseña de estos usuarios es la de SEED_CLAVE.');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error(`✗ ${(e as Error).message}`);
    process.exitCode = 1;
  } finally {
    c.release();
    await pool.end();
  }
}

await main();
