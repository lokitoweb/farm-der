-- 113 · Cajas (puntos de atención) por agencia y sus series.
-- Por defecto todas las cajas de una agencia emiten con la serie de la agencia. Si una caja tiene «series propias», emite con las suyas.
-- El contador sigue siendo uno solo por serie: core.serie_agencia (caja_id NULL = serie de la agencia).
CREATE TABLE IF NOT EXISTS core.caja (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agencia_id     uuid NOT NULL REFERENCES core.agencia(id),
  nombre         text NOT NULL CHECK (length(trim(nombre)) BETWEEN 2 AND 40),
  series_propias boolean NOT NULL DEFAULT false,
  estado         text NOT NULL DEFAULT 'ACTIVA' CHECK (estado IN ('ACTIVA','INACTIVA')),
  creado_en      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_caja_nombre ON core.caja (agencia_id, lower(nombre));

-- Cada agencia empieza con «Caja 1»; si hoy hay varios turnos abiertos a la vez, una caja por cada uno.
INSERT INTO core.caja (agencia_id, nombre)
  SELECT a.id, 'Caja ' || n FROM core.agencia a
   CROSS JOIN LATERAL generate_series(1, greatest(1, (SELECT count(*)::int FROM core.turno_caja t WHERE t.agencia_id = a.id AND t.estado = 'ABIERTO'))) n
ON CONFLICT DO NOTHING;

ALTER TABLE core.turno_caja ADD COLUMN IF NOT EXISTS caja_id uuid REFERENCES core.caja(id);
UPDATE core.turno_caja t SET caja_id = k.id
  FROM (SELECT id, agencia_id, CASE WHEN estado = 'ABIERTO' THEN row_number() OVER (PARTITION BY agencia_id, estado ORDER BY abierto_en) ELSE 1 END n FROM core.turno_caja) x
  JOIN core.caja k ON k.agencia_id = x.agencia_id AND k.nombre = 'Caja ' || x.n
 WHERE x.id = t.id AND t.caja_id IS NULL;
ALTER TABLE core.turno_caja ALTER COLUMN caja_id SET NOT NULL;
-- Cajas independientes: una caja la tiene abierta una sola persona a la vez.
CREATE UNIQUE INDEX IF NOT EXISTS ux_turno_caja_abierta ON core.turno_caja (caja_id) WHERE estado = 'ABIERTO';

ALTER TABLE core.serie_agencia ADD COLUMN IF NOT EXISTS caja_id uuid REFERENCES core.caja(id);
ALTER TABLE core.serie_agencia DROP CONSTRAINT IF EXISTS serie_agencia_pkey;
CREATE UNIQUE INDEX IF NOT EXISTS ux_serie_de_agencia ON core.serie_agencia (agencia_id, tipo) WHERE caja_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_serie_de_caja ON core.serie_agencia (caja_id, tipo) WHERE caja_id IS NOT NULL;

-- Juego de series con el primer número libre (B001, F001, BC01…): ni asignado a otra agencia o caja, ni usado antes en un comprobante.
CREATE OR REPLACE FUNCTION core.crear_series(p_agencia uuid, p_caja uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n int; s text; c text;
BEGIN
  IF EXISTS (SELECT 1 FROM core.serie_agencia WHERE agencia_id = p_agencia AND caja_id IS NOT DISTINCT FROM p_caja) THEN RETURN; END IF;
  -- Dos altas a la vez no eligen el mismo número.
  PERFORM pg_advisory_xact_lock(hashtext('core.crear_series'));
  SELECT min(x) INTO n FROM generate_series(1, 99) x WHERE NOT EXISTS (
    SELECT 1 FROM (SELECT serie FROM core.serie_agencia UNION SELECT serie FROM core.comprobante UNION SELECT serie FROM core.serie_comprobante WHERE activo) u
     WHERE u.serie IN ('N' || lpad(x::text, 3, '0'), 'B' || lpad(x::text, 3, '0'), 'F' || lpad(x::text, 3, '0'), 'T' || lpad(x::text, 3, '0'),
                       'BC' || lpad(x::text, 2, '0'), 'FC' || lpad(x::text, 2, '0')));
  IF n IS NULL THEN RAISE EXCEPTION 'No quedan series automáticas libres (99 juegos)'; END IF;
  s := lpad(n::text, 3, '0'); c := lpad(n::text, 2, '0');
  INSERT INTO core.serie_agencia (agencia_id, caja_id, tipo, serie) VALUES
    (p_agencia, p_caja, 'NOTA_PEDIDO', 'N' || s), (p_agencia, p_caja, 'BOLETA', 'B' || s), (p_agencia, p_caja, 'FACTURA', 'F' || s),
    (p_agencia, p_caja, 'CORTESIA', 'T' || s), (p_agencia, p_caja, 'NC_BOLETA', 'BC' || c), (p_agencia, p_caja, 'NC_FACTURA', 'FC' || c);
END $$;

-- La agencia nueva nace con sus series y su «Caja 1».
CREATE OR REPLACE FUNCTION core.tg_series_agencia() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM core.crear_series(NEW.id, NULL);
  INSERT INTO core.caja (agencia_id, nombre) VALUES (NEW.id, 'Caja 1');
  RETURN NULL;
END $$;
DROP FUNCTION IF EXISTS core.crear_series_agencia(uuid);
