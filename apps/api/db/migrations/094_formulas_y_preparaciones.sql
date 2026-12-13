-- =====================================================================
--  094 · Fase 3 · Fórmulas maestras, órdenes de preparación, verificación del Q.F. y etiqueta
--  (informe RF-16 a RF-22, §5). Tablas propias: no se mezclan con la producción heredada.
--
--  - La fórmula es versionada: editarla crea una versión nueva y la orden guarda la versión que usó.
--  - Componentes por PORCENTAJE (del total), CANTIDAD (por la cantidad base), FIJO (por preparación:
--    envase, etiqueta) o CSP (completa el total). El cálculo vive en el API (src/formulas.ts).
--  - Vencimiento de la preparación = la fecha más temprana entre FF + vigencia de la fórmula y el
--    vencimiento de los lotes de insumo consumidos (corrección al informe).
--  - Ninguna preparación se rotula ni se entrega sin la verificación firmada del Q.F. (con su clave).
-- =====================================================================
CREATE SEQUENCE IF NOT EXISTS core.formula_correlativo_seq;
CREATE SEQUENCE IF NOT EXISTS core.preparacion_correlativo_seq;

CREATE TABLE IF NOT EXISTS core.formula_maestra (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo             text NOT NULL,
  version            integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  nombre             text NOT NULL CHECK (length(trim(nombre)) >= 3),
  forma_farmaceutica text NOT NULL,
  via_aplicacion     text NOT NULL DEFAULT 'USO EXTERNO',
  unidad_total       text NOT NULL CHECK (unidad_total IN ('G','ML','UNIDAD')),
  cantidad_base      numeric(14,4) NOT NULL DEFAULT 100 CHECK (cantidad_base > 0),
  vigencia_meses     integer NOT NULL DEFAULT 6 CHECK (vigencia_meses BETWEEN 1 AND 60),
  pao_meses          integer CHECK (pao_meses IS NULL OR pao_meses BETWEEN 1 AND 60),
  conservacion       text NOT NULL DEFAULT 'CONSERVAR A MENOS DE 25 °C',
  advertencias       text NOT NULL DEFAULT 'MANTENER ALEJADO DE LOS NIÑOS / SUSPENDER SU USO SI PRESENTA IRRITACIÓN / USAR SEGÚN INDICACIÓN DEL MÉDICO',
  instrucciones      text NOT NULL DEFAULT '',
  -- Producto de venta que se elabora con esta fórmula (precio, catálogo y stock de lo anticipado).
  producto_id        uuid REFERENCES core.producto(id),
  estado             text NOT NULL DEFAULT 'VIGENTE' CHECK (estado IN ('VIGENTE','ARCHIVADA')),
  creado_por         uuid NOT NULL REFERENCES core.usuario(id),
  creado_en          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_formula_codigo_version ON core.formula_maestra (codigo, version);
CREATE UNIQUE INDEX IF NOT EXISTS ux_formula_vigente ON core.formula_maestra (codigo) WHERE estado = 'VIGENTE';
CREATE UNIQUE INDEX IF NOT EXISTS ux_formula_producto_vigente ON core.formula_maestra (producto_id) WHERE estado = 'VIGENTE' AND producto_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS core.formula_componente (
  id          bigserial PRIMARY KEY,
  formula_id  uuid NOT NULL REFERENCES core.formula_maestra(id) ON DELETE CASCADE,
  orden       smallint NOT NULL DEFAULT 0,
  insumo_id   uuid NOT NULL REFERENCES core.insumo(id),
  modo        text NOT NULL CHECK (modo IN ('PORCENTAJE','CANTIDAD','FIJO','CSP')),
  valor       numeric(14,6) NOT NULL DEFAULT 0 CHECK (valor >= 0),
  unidad      text NOT NULL DEFAULT 'G',
  es_activo   boolean NOT NULL DEFAULT false,
  CHECK (modo = 'CSP' OR valor > 0),
  CHECK (modo <> 'PORCENTAJE' OR valor < 100)
);
CREATE INDEX IF NOT EXISTS ix_formula_componente ON core.formula_componente (formula_id, orden);
CREATE UNIQUE INDEX IF NOT EXISTS ux_formula_un_csp ON core.formula_componente (formula_id) WHERE modo = 'CSP';

-- ---------------------------------------------------------------- preparaciones
CREATE TABLE IF NOT EXISTS core.orden_preparacion (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo            text NOT NULL UNIQUE,
  numero            bigint NOT NULL UNIQUE,                    -- RP de la etiqueta
  tipo              text NOT NULL CHECK (tipo IN ('DEMANDA','ANTICIPADA')),
  receta_item_id    bigint REFERENCES core.receta_medica_item(id),
  paciente_id       uuid REFERENCES core.paciente(id),
  formula_id        uuid NOT NULL REFERENCES core.formula_maestra(id),
  agencia_id        uuid NOT NULL REFERENCES core.agencia(id),
  almacen_insumos_id uuid NOT NULL REFERENCES core.almacen(id),
  cantidad_total    numeric(14,4) NOT NULL CHECK (cantidad_total > 0),
  unidad            text NOT NULL,
  unidades          integer NOT NULL DEFAULT 1 CHECK (unidades BETWEEN 1 AND 100000),
  indicaciones      text NOT NULL DEFAULT '',
  estado            text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE','EN_PREPARACION','PREPARADA','VERIFICADA','RECHAZADA','ENTREGADA','ANULADA')),
  lote              text,
  fecha_elaboracion date,
  fecha_vencimiento date,
  preparador_id     uuid REFERENCES core.usuario(id),
  qf_id             uuid REFERENCES core.usuario(id),
  verificado_en     timestamptz,
  checklist         jsonb NOT NULL DEFAULT '{}'::jsonb,
  observacion_calidad text NOT NULL DEFAULT '',
  costo_insumos     numeric(16,4) NOT NULL DEFAULT 0,
  costo_mano_obra   numeric(16,4) NOT NULL DEFAULT 0,
  costo_total       numeric(16,4) NOT NULL DEFAULT 0,
  motivo_anulacion  text NOT NULL DEFAULT '',
  creado_por        uuid NOT NULL REFERENCES core.usuario(id),
  creado_en         timestamptz NOT NULL DEFAULT now(),
  actualizado_en    timestamptz NOT NULL DEFAULT now(),
  CHECK (tipo <> 'DEMANDA' OR receta_item_id IS NOT NULL),
  CHECK (estado NOT IN ('VERIFICADA','ENTREGADA') OR (qf_id IS NOT NULL AND verificado_en IS NOT NULL)),
  CHECK (fecha_vencimiento IS NULL OR fecha_vencimiento >= fecha_elaboracion)
);
CREATE INDEX IF NOT EXISTS ix_preparacion_bandeja ON core.orden_preparacion (agencia_id, estado, creado_en DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ux_preparacion_item_activa ON core.orden_preparacion (receta_item_id)
  WHERE receta_item_id IS NOT NULL AND estado NOT IN ('ANULADA','RECHAZADA');

-- Consumo teórico (de la fórmula) y real (lo que se usó) por insumo, con los lotes que salieron.
CREATE TABLE IF NOT EXISTS core.orden_preparacion_consumo (
  id                bigserial PRIMARY KEY,
  orden_id          uuid NOT NULL REFERENCES core.orden_preparacion(id) ON DELETE CASCADE,
  insumo_id         uuid NOT NULL REFERENCES core.insumo(id),
  modo              text NOT NULL,
  es_activo         boolean NOT NULL DEFAULT false,
  cantidad_teorica  numeric(18,6) NOT NULL,
  cantidad_real     numeric(18,6),
  unidad            text NOT NULL,
  costo_unitario    numeric(18,6),
  lotes             jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS ix_preparacion_consumo ON core.orden_preparacion_consumo (orden_id);

-- Cada impresión y reimpresión de la etiqueta queda registrada (la reimpresión exige motivo).
CREATE TABLE IF NOT EXISTS core.etiqueta_impresion (
  id          bigserial PRIMARY KEY,
  orden_id    uuid NOT NULL REFERENCES core.orden_preparacion(id),
  copias      integer NOT NULL DEFAULT 1 CHECK (copias BETWEEN 1 AND 500),
  motivo      text NOT NULL DEFAULT '',
  version_plantilla text NOT NULL DEFAULT '80x45-v1',
  usuario_id  uuid NOT NULL REFERENCES core.usuario(id),
  impreso_en  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_etiqueta_impresion ON core.etiqueta_impresion (orden_id, impreso_en);

-- Colegiatura del Químico Farmacéutico para el rótulo (Q.F. Nombre — CQFP 12345).
ALTER TABLE core.usuario ADD COLUMN IF NOT EXISTS cqfp text NOT NULL DEFAULT '' CHECK (cqfp = '' OR cqfp ~ '^[0-9]{3,8}$');

-- Consumo de una preparación: sale el lote exacto elegido (FEFO sin vencidos), igual que una transferencia.
ALTER TABLE core.movimiento_inventario DROP CONSTRAINT IF EXISTS ck_movimiento_tipo;
ALTER TABLE core.movimiento_inventario ADD CONSTRAINT ck_movimiento_tipo CHECK (tipo IN (
  'APERTURA','COMPRA','REVERSA_COMPRA','CONSUMO_OP','MERMA','INGRESO_PRODUCCION','VENTA','DEVOLUCION','AJUSTE',
  'TRANSFERENCIA_SALIDA','TRANSFERENCIA_INGRESO','CONSUMO_PREPARACION'));
CREATE OR REPLACE FUNCTION core.lote_movimiento() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cantidad = 0 OR NEW.tipo = 'REVERSA_COMPRA' THEN RETURN NULL; END IF;
  IF NEW.tipo IN ('TRANSFERENCIA_SALIDA', 'CONSUMO_PREPARACION') THEN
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

INSERT INTO core.parametro (clave, valor, tipo, descripcion) VALUES
  ('preparacion_mano_obra', '0', 'numero', 'Costo de mano de obra que se suma a cada preparación (S/). 0 = solo insumos y envases'),
  ('etiqueta_mostrar_telefono', 'false', 'booleano', 'Mostrar el teléfono del paciente en la etiqueta de la preparación (privacidad)'),
  ('etiqueta_ancho_mm', '80', 'numero', 'Ancho de la etiqueta en mm (80 por defecto; el cliente mencionó 81)'),
  ('etiqueta_alto_mm', '45', 'numero', 'Alto de la etiqueta en mm'),
  ('preparacion_tolerancia_consumo', '0.10', 'porcentaje', 'Diferencia máxima entre el consumo real y el teórico sin pedir justificación (0.10 = 10 %)')
ON CONFLICT (clave) DO NOTHING;

INSERT INTO core.permiso (id, grupo, descripcion) VALUES
  ('produccion.verificar', 'Producción', 'Verificar la calidad de una preparación y firmarla como Químico Farmacéutico (pide su clave)'),
  ('etiquetas.reimprimir', 'Producción', 'Reimprimir la etiqueta de una preparación (con motivo; queda auditado)')
ON CONFLICT (id) DO UPDATE SET grupo = EXCLUDED.grupo, descripcion = EXCLUDED.descripcion;
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT r, p FROM (VALUES
  ('SUPERADMIN','produccion.verificar'), ('SUPERADMIN','etiquetas.reimprimir'),
  ('QF','produccion.verificar'), ('QF','etiquetas.reimprimir'), ('ADMINISTRADOR','etiquetas.reimprimir')
) AS x(r, p) WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = x.r)
ON CONFLICT DO NOTHING;
-- El Cajero crea la orden a demanda desde la receta; la prepara Producción y la firma el Q.F.
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT 'VENDEDOR', 'produccion.planificar' WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = 'VENDEDOR') ON CONFLICT DO NOTHING;
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT 'VENDEDOR', 'produccion.ver' WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = 'VENDEDOR') ON CONFLICT DO NOTHING;

-- Menú: Producción apunta a las pantallas de farmacia.
UPDATE core.navegacion SET ruta = '/produccion/preparaciones', etiqueta = 'Preparaciones' WHERE id = 'n-produccion';
UPDATE core.navegacion SET ruta = '/produccion/formulas', etiqueta = 'Fórmulas maestras' WHERE id = 'n-recetas';
DELETE FROM core.navegacion WHERE id = 'n-requisiciones';
