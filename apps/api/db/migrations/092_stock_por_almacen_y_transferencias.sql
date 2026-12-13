-- =====================================================================
--  092 · Fase 2 · Stock por almacén (y por agencia) y transferencias (RF-02, RF-11, RF-12)
--
--  Cada lote pertenece a un almacén. Las entradas crean el lote en el almacén del movimiento y las
--  salidas consumen, en ese mismo almacén, el lote que vence primero (FEFO). El stock global de cada
--  ítem se sigue llevando igual (ventas, compras y producción no cambian); el stock de un almacén o de
--  una agencia es la suma de sus lotes. Las transferencias mueven lotes completos entre almacenes con
--  dos asientos de kárdex: salida en el origen al enviar e ingreso en el destino al recibir.
-- =====================================================================

CREATE OR REPLACE FUNCTION core.almacen_principal(p_tipo text) RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT id FROM core.almacen WHERE principal AND tipo = p_tipo $$;

-- ------------------------------------------------------------- lotes por almacén
ALTER TABLE core.lote_insumo ADD COLUMN IF NOT EXISTS almacen_id uuid REFERENCES core.almacen(id);
ALTER TABLE core.lote_producto ADD COLUMN IF NOT EXISTS almacen_id uuid REFERENCES core.almacen(id);

UPDATE core.lote_insumo l SET almacen_id = coalesce((SELECT m.almacen_id FROM core.movimiento_inventario m WHERE m.id = l.movimiento_id), core.almacen_principal('INSUMOS'))
 WHERE l.almacen_id IS NULL;
UPDATE core.lote_producto l SET almacen_id = coalesce((SELECT m.almacen_id FROM core.movimiento_inventario m WHERE m.id = l.movimiento_id), core.almacen_principal('PRODUCTOS'))
 WHERE l.almacen_id IS NULL;

-- Un lote creado sin almacén (cuadre de lotes, semillas) va al principal de su tipo.
ALTER TABLE core.lote_insumo ALTER COLUMN almacen_id SET DEFAULT core.almacen_principal('INSUMOS');
ALTER TABLE core.lote_producto ALTER COLUMN almacen_id SET DEFAULT core.almacen_principal('PRODUCTOS');
DO $$ BEGIN
  -- Sin almacenes (base a medio crear) no se puede exigir; en una instalación normal siempre existen.
  IF NOT EXISTS (SELECT 1 FROM core.lote_insumo WHERE almacen_id IS NULL) THEN ALTER TABLE core.lote_insumo ALTER COLUMN almacen_id SET NOT NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM core.lote_producto WHERE almacen_id IS NULL) THEN ALTER TABLE core.lote_producto ALTER COLUMN almacen_id SET NOT NULL; END IF;
END $$;
CREATE INDEX IF NOT EXISTS ix_lote_insumo_almacen_fefo ON core.lote_insumo (insumo_id, almacen_id, vence_en, id) WHERE saldo > 0;
CREATE INDEX IF NOT EXISTS ix_lote_producto_almacen_fefo ON core.lote_producto (producto_id, almacen_id, vence_en, id) WHERE saldo > 0;

-- FEFO dentro de un almacén.
CREATE OR REPLACE FUNCTION core.consumir_lotes_en(p_insumo uuid, p_cantidad numeric, p_almacen uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE l record; resto numeric := p_cantidad; toma numeric;
BEGIN
  FOR l IN SELECT id, saldo FROM core.lote_insumo
            WHERE insumo_id = p_insumo AND saldo > 0 AND (p_almacen IS NULL OR almacen_id = p_almacen)
            ORDER BY vence_en NULLS LAST, id FOR UPDATE LOOP
    EXIT WHEN resto <= 0;
    toma := least(l.saldo, resto);
    UPDATE core.lote_insumo SET saldo = saldo - toma WHERE id = l.id;
    resto := resto - toma;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION core.consumir_lotes_producto_en(p_producto uuid, p_cantidad numeric, p_vigentes_primero boolean, p_almacen uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE l record; resto numeric := p_cantidad; toma numeric; hoy date := core.hoy_lima();
BEGIN
  FOR l IN SELECT id, saldo FROM core.lote_producto
            WHERE producto_id = p_producto AND saldo > 0 AND (p_almacen IS NULL OR almacen_id = p_almacen)
            ORDER BY CASE WHEN p_vigentes_primero AND vence_en < hoy THEN 1 ELSE 0 END, vence_en NULLS LAST, id FOR UPDATE LOOP
    EXIT WHEN resto <= 0;
    toma := least(l.saldo, resto);
    UPDATE core.lote_producto SET saldo = saldo - toma WHERE id = l.id;
    resto := resto - toma;
  END LOOP;
END $$;

-- La transferencia indica el lote exacto que sale (lo eligió el servidor por FEFO al enviar).
CREATE OR REPLACE FUNCTION core.consumir_lote_exacto(p_item_tipo text, p_item uuid, p_almacen uuid, p_lote text, p_cantidad numeric) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE resto numeric := p_cantidad; l record; toma numeric;
BEGIN
  IF p_item_tipo = 'INSUMO' THEN
    FOR l IN SELECT id, saldo FROM core.lote_insumo WHERE insumo_id = p_item AND almacen_id = p_almacen AND lote = p_lote AND saldo > 0 ORDER BY id FOR UPDATE LOOP
      EXIT WHEN resto <= 0; toma := least(l.saldo, resto);
      UPDATE core.lote_insumo SET saldo = saldo - toma WHERE id = l.id; resto := resto - toma;
    END LOOP;
  ELSE
    FOR l IN SELECT id, saldo FROM core.lote_producto WHERE producto_id = p_item AND almacen_id = p_almacen AND lote = p_lote AND saldo > 0 ORDER BY id FOR UPDATE LOOP
      EXIT WHEN resto <= 0; toma := least(l.saldo, resto);
      UPDATE core.lote_producto SET saldo = saldo - toma WHERE id = l.id; resto := resto - toma;
    END LOOP;
  END IF;
  IF resto > 0.000001 THEN
    RAISE EXCEPTION 'El lote % no tiene saldo suficiente en el almacén de origen', p_lote USING ERRCODE = 'check_violation';
  END IF;
END $$;

-- El trigger de lotes ahora respeta el almacén del movimiento.
CREATE OR REPLACE FUNCTION core.lote_movimiento() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cantidad = 0 OR NEW.tipo = 'REVERSA_COMPRA' THEN RETURN NULL; END IF;
  -- La salida por transferencia consume el lote exacto que eligió el envío.
  IF NEW.tipo = 'TRANSFERENCIA_SALIDA' THEN
    PERFORM core.consumir_lote_exacto(NEW.item_tipo, coalesce(NEW.insumo_id, NEW.producto_id), NEW.almacen_id, NEW.lote, -NEW.cantidad);
    RETURN NULL;
  END IF;
  IF NEW.item_tipo = 'PRODUCTO' THEN
    IF NEW.cantidad > 0 THEN
      INSERT INTO core.lote_producto (producto_id, lote, vence_en, cantidad_inicial, saldo, movimiento_id, almacen_id)
      VALUES (NEW.producto_id, coalesce(nullif(trim(NEW.lote), ''), nullif(trim(NEW.documento), ''), 'S/L-' || NEW.id),
              coalesce(NEW.vence_en, core.hoy_lima() + (SELECT vida_util_dias FROM core.producto WHERE id = NEW.producto_id)),
              NEW.cantidad, NEW.cantidad, NEW.id, NEW.almacen_id);
    ELSE
      PERFORM core.consumir_lotes_producto_en(NEW.producto_id, -NEW.cantidad, NEW.motivo_tipo IS DISTINCT FROM 'VENCIMIENTO', NEW.almacen_id);
    END IF;
    RETURN NULL;
  END IF;
  IF NEW.item_tipo <> 'INSUMO' THEN RETURN NULL; END IF;
  IF NEW.cantidad > 0 THEN
    INSERT INTO core.lote_insumo (insumo_id, lote, vence_en, cantidad_inicial, saldo, movimiento_id, almacen_id)
    VALUES (NEW.insumo_id, coalesce(nullif(trim(NEW.lote), ''), 'S/L-' || NEW.id), NEW.vence_en, NEW.cantidad, NEW.cantidad, NEW.id, NEW.almacen_id);
  ELSE
    PERFORM core.consumir_lotes_en(NEW.insumo_id, -NEW.cantidad, NEW.almacen_id);
  END IF;
  RETURN NULL;
END $$;

ALTER TABLE core.movimiento_inventario DROP CONSTRAINT IF EXISTS ck_movimiento_tipo;
ALTER TABLE core.movimiento_inventario ADD CONSTRAINT ck_movimiento_tipo CHECK (tipo IN (
  'APERTURA','COMPRA','REVERSA_COMPRA','CONSUMO_OP','MERMA','INGRESO_PRODUCCION','VENTA','DEVOLUCION','AJUSTE',
  'TRANSFERENCIA_SALIDA','TRANSFERENCIA_INGRESO'));

-- Stock por almacén (y su agencia) = suma de lotes con saldo.
CREATE OR REPLACE VIEW core.v_stock_almacen AS
  SELECT 'INSUMO'::text AS item_tipo, l.insumo_id AS item_id, l.almacen_id, a.agencia_id, sum(l.saldo) AS cantidad,
         min(l.vence_en) FILTER (WHERE l.saldo > 0) AS proximo_vencimiento
    FROM core.lote_insumo l JOIN core.almacen a ON a.id = l.almacen_id WHERE l.saldo > 0 GROUP BY l.insumo_id, l.almacen_id, a.agencia_id
  UNION ALL
  SELECT 'PRODUCTO', l.producto_id, l.almacen_id, a.agencia_id, sum(l.saldo), min(l.vence_en) FILTER (WHERE l.saldo > 0)
    FROM core.lote_producto l JOIN core.almacen a ON a.id = l.almacen_id WHERE l.saldo > 0 GROUP BY l.producto_id, l.almacen_id, a.agencia_id;

-- --------------------------------------------------------------- transferencias
CREATE SEQUENCE IF NOT EXISTS core.transferencia_correlativo_seq;
CREATE TABLE IF NOT EXISTS core.transferencia (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo             text NOT NULL UNIQUE,
  origen_almacen_id  uuid NOT NULL REFERENCES core.almacen(id),
  destino_almacen_id uuid NOT NULL REFERENCES core.almacen(id),
  estado             text NOT NULL DEFAULT 'EN_TRANSITO' CHECK (estado IN ('EN_TRANSITO','RECIBIDA','ANULADA')),
  guia               text NOT NULL DEFAULT '',
  observacion        text NOT NULL DEFAULT '',
  observacion_recepcion text NOT NULL DEFAULT '',
  con_diferencias    boolean NOT NULL DEFAULT false,
  enviado_por        uuid NOT NULL REFERENCES core.usuario(id),
  enviado_en         timestamptz NOT NULL DEFAULT now(),
  recibido_por       uuid REFERENCES core.usuario(id),
  recibido_en        timestamptz,
  anulado_por        uuid REFERENCES core.usuario(id),
  anulado_en         timestamptz,
  CHECK (origen_almacen_id <> destino_almacen_id)
);
CREATE INDEX IF NOT EXISTS ix_transferencia_estado ON core.transferencia (estado, enviado_en DESC);

CREATE TABLE IF NOT EXISTS core.transferencia_detalle (
  id                 bigserial PRIMARY KEY,
  transferencia_id   uuid NOT NULL REFERENCES core.transferencia(id) ON DELETE CASCADE,
  item_tipo          text NOT NULL CHECK (item_tipo IN ('INSUMO','PRODUCTO')),
  insumo_id          uuid REFERENCES core.insumo(id),
  producto_id        uuid REFERENCES core.producto(id),
  lote               text NOT NULL,
  vence_en           date,
  cantidad_enviada   numeric(18,6) NOT NULL CHECK (cantidad_enviada > 0),
  cantidad_recibida  numeric(18,6) CHECK (cantidad_recibida IS NULL OR (cantidad_recibida >= 0 AND cantidad_recibida <= cantidad_enviada)),
  costo_unitario     numeric(18,6) NOT NULL DEFAULT 0,
  CHECK ((item_tipo = 'INSUMO' AND insumo_id IS NOT NULL AND producto_id IS NULL) OR (item_tipo = 'PRODUCTO' AND producto_id IS NOT NULL AND insumo_id IS NULL))
);
CREATE INDEX IF NOT EXISTS ix_transferencia_detalle ON core.transferencia_detalle (transferencia_id);

INSERT INTO core.permiso (id, grupo, descripcion) VALUES
  ('transferencias.ver', 'Almacén', 'Consultar transferencias entre agencias y el stock por almacén'),
  ('transferencias.enviar', 'Almacén', 'Enviar mercadería desde un almacén de su agencia'),
  ('transferencias.recibir', 'Almacén', 'Recibir en un almacén de su agencia y registrar diferencias')
ON CONFLICT (id) DO UPDATE SET grupo = EXCLUDED.grupo, descripcion = EXCLUDED.descripcion;
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT r, p FROM (VALUES
  ('SUPERADMIN','transferencias.ver'), ('SUPERADMIN','transferencias.enviar'), ('SUPERADMIN','transferencias.recibir'),
  ('ADMINISTRADOR','transferencias.ver'), ('ADMINISTRADOR','transferencias.enviar'), ('ADMINISTRADOR','transferencias.recibir'),
  ('ALMACEN','transferencias.ver'), ('ALMACEN','transferencias.enviar'), ('ALMACEN','transferencias.recibir'),
  ('GERENTE','transferencias.ver'), ('QF','transferencias.ver'), ('QF','transferencias.recibir'), ('CONTADOR','transferencias.ver')
) AS x(r, p) WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = x.r)
ON CONFLICT DO NOTHING;
INSERT INTO core.navegacion (id, grupo, etiqueta, ruta, icono, permiso_id, orden, grupo_orden) VALUES
  ('n-transferencias', 'Inventario y Compras', 'Transferencias', '/almacen/transferencias', 'swap', 'transferencias.ver', 4, 4)
ON CONFLICT (id) DO NOTHING;
UPDATE core.navegacion SET orden = v.orden FROM (VALUES ('n-compras', 5), ('n-conteos', 6), ('n-deudas', 7)) AS v(id, orden) WHERE navegacion.id = v.id;
