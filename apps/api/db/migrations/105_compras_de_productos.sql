-- Compras de productos terminados (champús, bloqueadores…) además de insumos: cada línea es de uno u otro.
-- Una línea a S/ 0 es una bonificación o la carga del inventario inicial: entra stock y no genera deuda.
ALTER TABLE core.compra_detalle ADD COLUMN IF NOT EXISTS producto_id uuid REFERENCES core.producto(id);
ALTER TABLE core.compra_detalle DROP CONSTRAINT IF EXISTS compra_detalle_pkey;
ALTER TABLE core.compra_detalle ALTER COLUMN insumo_id DROP NOT NULL;
ALTER TABLE core.compra_detalle ADD CONSTRAINT ck_compra_detalle_item CHECK (num_nonnulls(insumo_id, producto_id) = 1);
CREATE UNIQUE INDEX IF NOT EXISTS ux_compra_detalle_insumo ON core.compra_detalle (compra_id, insumo_id) WHERE insumo_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_compra_detalle_producto ON core.compra_detalle (compra_id, producto_id) WHERE producto_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_compra_detalle_compra ON core.compra_detalle (compra_id, item);
ALTER TABLE core.compra_detalle DROP CONSTRAINT IF EXISTS compra_detalle_precio_check;
ALTER TABLE core.compra_detalle ADD CONSTRAINT compra_detalle_precio_check CHECK (precio > 0 OR (precio = 0 AND producto_id IS NOT NULL));
ALTER TABLE core.compra DROP CONSTRAINT IF EXISTS compra_total_check;
ALTER TABLE core.compra ADD CONSTRAINT compra_total_check CHECK (total >= 0);
