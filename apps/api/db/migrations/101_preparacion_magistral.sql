-- =====================================================================
--  101 · Preparación magistral «al paso» (pedido del ingeniero, dic-2026)
--
--  El Q.F. arma cada preparación en el momento: envase + 1 a 4 sustancias con su % + base c.s.p.
--  con su cantidad y precio. No exige una fórmula maestra previa: el sistema guarda la composición
--  como una versión «magistral» (oculta en Fórmulas maestras) y todo lo demás —cálculo, consumo,
--  firma del Q.F., etiqueta, venta— sigue igual.
--
--  - insumo.precio_venta: precio de la base (sugerido; el Q.F. lo cambia en la orden). NULL = a indicar.
--  - insumo.via_aplicacion: la base dice si la preparación es de uso externo o interno (etiqueta).
--  - orden_preparacion.precio: precio pactado de la preparación (sale al POS como precio sugerido).
--  - Sustancias, bases y envases sin «maneja stock» no descuentan lotes (ya existía insumo.maneja_stock).
-- =====================================================================
ALTER TABLE core.insumo ADD COLUMN IF NOT EXISTS precio_venta numeric(12,2);
ALTER TABLE core.insumo ADD COLUMN IF NOT EXISTS via_aplicacion text;
DO $$ BEGIN
  ALTER TABLE core.insumo ADD CONSTRAINT ck_insumo_precio_venta CHECK (precio_venta IS NULL OR precio_venta >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE core.insumo ADD CONSTRAINT ck_insumo_via CHECK (via_aplicacion IS NULL OR via_aplicacion IN ('USO EXTERNO','USO INTERNO'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE core.formula_maestra ADD COLUMN IF NOT EXISTS magistral boolean NOT NULL DEFAULT false;
ALTER TABLE core.orden_preparacion ADD COLUMN IF NOT EXISTS precio numeric(12,2);
DO $$ BEGIN
  ALTER TABLE core.orden_preparacion ADD CONSTRAINT ck_preparacion_precio CHECK (precio IS NULL OR precio >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Nombres de los tipos como los usa la farmacia (el Excel del ingeniero: SUSTANCIA, BASE, ENVASE).
UPDATE core.tipo_insumo SET nombre = 'Sustancia / principio activo' WHERE codigo = 'ACTIVO' AND nombre = 'Principio activo';

-- Categoría por defecto para la carga masiva de productos terminados sin clasificar.
INSERT INTO core.categoria (id, nombre, orden, codigo)
SELECT 'POR_CLASIFICAR', 'Por clasificar', 99, 'POR_CLASIFICAR'
WHERE NOT EXISTS (SELECT 1 FROM core.categoria WHERE id = 'POR_CLASIFICAR' OR upper(codigo) = 'POR_CLASIFICAR');
