import { pool, poolDe, cerrarPools, BASE_MATRIZ } from '../src/db.js';
import { migrar } from '../src/migrador.js';

/**
 * Migra la base matriz y, después, la base de cada empresa registrada.
 * La matriz se registra a sí misma en core.empresa la primera vez (id EMPRESA_MATRIZ, por defecto "dermofarm").
 */
async function main() {
  const r = await migrar(pool);
  console.log(`\n${BASE_MATRIZ}: ${r.nuevas} nuevas · ${r.total} en total`);

  const id = process.env.EMPRESA_MATRIZ ?? 'dermofarm';
  await pool.query(
    `INSERT INTO core.empresa (id, ruc, razon_social, nombre_comercial, base_datos, color, estado, matriz, creado_por)
     SELECT $1, CASE WHEN n.ruc ~ '^(10|15|17|20)[0-9]{9}$' THEN n.ruc ELSE '20000000001' END,
            n.nombre, n.nombre, current_database(), '#185991', 'ACTIVA', true, 'instalación'
       FROM core.negocio n
      WHERE NOT EXISTS (SELECT 1 FROM core.empresa WHERE matriz)`,
    [id],
  );

  const otras = (await pool.query<{ id: string; base_datos: string }>(
    "SELECT id, base_datos FROM core.empresa WHERE NOT matriz AND estado IN ('ACTIVA','SUSPENDIDA') ORDER BY id",
  )).rows;
  for (const e of otras) {
    const x = await migrar(poolDe(e.base_datos), (m) => console.log(`  [${e.id}] ${m}`));
    console.log(`${e.base_datos}: ${x.nuevas} nuevas · ${x.total} en total`);
  }
}

main()
  .then(() => cerrarPools())
  .catch(async (e) => { console.error(`✗ ${(e as Error).message}`); await cerrarPools(); process.exit(1); });
