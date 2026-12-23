-- 110 · Interruptor del IGV de las ventas: activado de fábrica; quien tenga «parametros.gestionar» lo apaga o enciende.
-- El precio al público no cambia en ningún caso; las ventas ya hechas conservan su propio IGV.
INSERT INTO core.parametro (clave, valor, tipo, descripcion)
VALUES ('igv_activo', 'true', 'booleano', 'Las ventas llevan IGV (incluido en el precio). Apagado, las ventas nuevas salen sin IGV')
ON CONFLICT (clave) DO NOTHING;

-- Tasa que se aplica a las ventas y a los márgenes: 0 con el interruptor apagado. Las compras usan el parámetro «igv» del documento del proveedor.
CREATE OR REPLACE FUNCTION core.igv_venta() RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM core.parametro WHERE clave = 'igv_activo' AND lower(valor) = 'false') THEN 0
              ELSE coalesce((SELECT valor::numeric FROM core.parametro WHERE clave = 'igv'), 0.18) END
$$;
