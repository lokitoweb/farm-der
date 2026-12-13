-- =====================================================================
--  095 · Fase 4 · Punto de venta, comprobantes electrónicos, caja por turno, consultas DNI/RUC
--  (informe RF-23 a RF-31). La venta del POS se guarda en core.venta / core.venta_detalle: así los
--  reportes y el dashboard existentes la ven. Lo nuevo: agencia, paciente ≠ cliente, médico y receta,
--  líneas de preparación, pago mixto, series por agencia, comprobantes con estado SUNAT y turnos de caja.
-- =====================================================================

-- --------------------------------------------------------------------- venta POS
ALTER TABLE core.venta
  ADD COLUMN IF NOT EXISTS agencia_id uuid REFERENCES core.agencia(id),
  ADD COLUMN IF NOT EXISTS paciente_id uuid REFERENCES core.paciente(id),
  ADD COLUMN IF NOT EXISTS medico_id uuid REFERENCES core.medico(id),
  ADD COLUMN IF NOT EXISTS receta_id uuid REFERENCES core.receta_medica(id),
  ADD COLUMN IF NOT EXISTS turno_id uuid;
ALTER TABLE core.venta DROP CONSTRAINT IF EXISTS ck_venta_canal;
ALTER TABLE core.venta ADD CONSTRAINT ck_venta_canal CHECK (canal IN ('APP','TERCEROS','POS'));
CREATE INDEX IF NOT EXISTS ix_venta_agencia ON core.venta (agencia_id, creado_en DESC) WHERE agencia_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_venta_medico ON core.venta (medico_id, creado_en DESC) WHERE medico_id IS NOT NULL;

-- Una línea vende un producto o entrega una preparación (fórmula sin producto de catálogo).
ALTER TABLE core.venta_detalle ALTER COLUMN producto_id DROP NOT NULL;
ALTER TABLE core.venta_detalle
  ADD COLUMN IF NOT EXISTS orden_preparacion_id uuid REFERENCES core.orden_preparacion(id),
  ADD COLUMN IF NOT EXISTS afectacion_igv text NOT NULL DEFAULT '10',
  ADD COLUMN IF NOT EXISTS descuento numeric(16,4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS lotes jsonb NOT NULL DEFAULT '[]'::jsonb;
DO $$ BEGIN
  ALTER TABLE core.venta_detalle ADD CONSTRAINT ck_venta_detalle_item CHECK (producto_id IS NOT NULL OR orden_preparacion_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS ux_venta_detalle_preparacion ON core.venta_detalle (orden_preparacion_id) WHERE orden_preparacion_id IS NOT NULL;

INSERT INTO core.medio_pago (codigo, nombre, requiere_operacion, en_ventas, activo, orden)
VALUES ('MIXTO', 'Pago mixto', false, false, true, 99), ('CORTESIA', 'Cortesía (sin cobro)', false, false, true, 98)
ON CONFLICT (codigo) DO NOTHING;
UPDATE core.medio_pago SET nombre = 'Tarjeta (POS físico o virtual)' WHERE codigo = 'TARJETA';

-- ------------------------------------------------------------------ turnos de caja (RF-30)
CREATE SEQUENCE IF NOT EXISTS core.turno_caja_correlativo_seq;
CREATE TABLE IF NOT EXISTS core.turno_caja (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo        text NOT NULL UNIQUE,
  agencia_id    uuid NOT NULL REFERENCES core.agencia(id),
  usuario_id    uuid NOT NULL REFERENCES core.usuario(id),
  monto_inicial numeric(14,2) NOT NULL CHECK (monto_inicial >= 0),
  abierto_en    timestamptz NOT NULL DEFAULT now(),
  cerrado_en    timestamptz,
  esperado      jsonb,
  contado       jsonb,
  diferencia    numeric(14,2),
  observacion   text NOT NULL DEFAULT '',
  estado        text NOT NULL DEFAULT 'ABIERTO' CHECK (estado IN ('ABIERTO','CERRADO')),
  CHECK (estado = 'ABIERTO' OR cerrado_en IS NOT NULL)
);
-- Un turno abierto por cajero y agencia.
CREATE UNIQUE INDEX IF NOT EXISTS ux_turno_abierto ON core.turno_caja (usuario_id, agencia_id) WHERE estado = 'ABIERTO';
DO $$ BEGIN
  ALTER TABLE core.venta ADD CONSTRAINT fk_venta_turno FOREIGN KEY (turno_id) REFERENCES core.turno_caja(id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Ingresos y egresos del turno distintos de las ventas (sencillo, retiro a bóveda, gasto menor).
CREATE TABLE IF NOT EXISTS core.turno_movimiento (
  id         bigserial PRIMARY KEY,
  turno_id   uuid NOT NULL REFERENCES core.turno_caja(id),
  tipo       text NOT NULL CHECK (tipo IN ('INGRESO','EGRESO')),
  monto      numeric(14,2) NOT NULL CHECK (monto > 0),
  concepto   text NOT NULL CHECK (length(trim(concepto)) >= 3),
  usuario_id uuid NOT NULL REFERENCES core.usuario(id),
  creado_en  timestamptz NOT NULL DEFAULT now()
);

-- Pagos de la venta: pago mixto = varias filas (RF-28).
CREATE TABLE IF NOT EXISTS core.venta_pago (
  id          bigserial PRIMARY KEY,
  venta_id    uuid NOT NULL REFERENCES core.venta(id) ON DELETE CASCADE,
  turno_id    uuid REFERENCES core.turno_caja(id),
  medio       text NOT NULL REFERENCES core.medio_pago(codigo),
  monto       numeric(14,2) NOT NULL CHECK (monto <> 0),
  referencia  text NOT NULL DEFAULT '',
  comision    numeric(14,2) NOT NULL DEFAULT 0 CHECK (comision >= 0),
  creado_en   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_venta_pago_turno ON core.venta_pago (turno_id);
CREATE INDEX IF NOT EXISTS ix_venta_pago_venta ON core.venta_pago (venta_id);

-- ----------------------------------------------------------- series por agencia (RF-25)
CREATE TABLE IF NOT EXISTS core.serie_agencia (
  agencia_id  uuid NOT NULL REFERENCES core.agencia(id),
  tipo        text NOT NULL CHECK (tipo IN ('NOTA_PEDIDO','BOLETA','FACTURA','CORTESIA','NC_BOLETA','NC_FACTURA')),
  serie       text NOT NULL CHECK (serie ~ '^[A-Z0-9]{4}$'),
  correlativo integer NOT NULL DEFAULT 0 CHECK (correlativo >= 0),
  activo      boolean NOT NULL DEFAULT true,
  PRIMARY KEY (agencia_id, tipo)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_serie_agencia_serie ON core.serie_agencia (serie);

-- Series de una agencia según su número de orden (1 → B001/F001…, 2 → B002/F002…).
CREATE OR REPLACE FUNCTION core.crear_series_agencia(p_agencia uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n int; s text;
BEGIN
  IF EXISTS (SELECT 1 FROM core.serie_agencia WHERE agencia_id = p_agencia) THEN RETURN; END IF;
  SELECT coalesce(max(substring(serie FROM 2)::int), 0) + 1 INTO n FROM core.serie_agencia WHERE tipo = 'BOLETA' AND serie ~ '^B[0-9]{3}$';
  s := lpad(n::text, 3, '0');
  INSERT INTO core.serie_agencia (agencia_id, tipo, serie) VALUES
    (p_agencia, 'NOTA_PEDIDO', 'N' || s), (p_agencia, 'BOLETA', 'B' || s), (p_agencia, 'FACTURA', 'F' || s),
    (p_agencia, 'CORTESIA', 'T' || s), (p_agencia, 'NC_BOLETA', 'BC' || lpad(n::text, 2, '0')), (p_agencia, 'NC_FACTURA', 'FC' || lpad(n::text, 2, '0'));
END $$;
SELECT core.crear_series_agencia(id) FROM (SELECT id FROM core.agencia ORDER BY principal DESC, creado_en) a;
CREATE OR REPLACE FUNCTION core.tg_series_agencia() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM core.crear_series_agencia(NEW.id); RETURN NULL; END $$;
DROP TRIGGER IF EXISTS tg_series_agencia ON core.agencia;
CREATE TRIGGER tg_series_agencia AFTER INSERT ON core.agencia FOR EACH ROW EXECUTE FUNCTION core.tg_series_agencia();

-- ------------------------------------------------------------- comprobantes (RF-25/26)
CREATE TABLE IF NOT EXISTS core.comprobante (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venta_id        uuid NOT NULL REFERENCES core.venta(id),
  agencia_id      uuid NOT NULL REFERENCES core.agencia(id),
  tipo            text NOT NULL CHECK (tipo IN ('NOTA_PEDIDO','BOLETA','FACTURA','CORTESIA','NC_BOLETA','NC_FACTURA')),
  codigo_sunat    text,                                          -- 01 factura, 03 boleta, 07 nota de crédito; null = interno
  serie           text NOT NULL,
  numero          integer NOT NULL CHECK (numero > 0),
  fecha_emision   date NOT NULL DEFAULT core.hoy_lima(),
  cliente_tipo_doc text NOT NULL DEFAULT '-',                    -- catálogo 06: 1 DNI, 6 RUC, 4 CE, - varios
  cliente_nro_doc text NOT NULL DEFAULT '',
  cliente_nombre  text NOT NULL DEFAULT 'CLIENTES VARIOS',
  cliente_direccion text NOT NULL DEFAULT '',
  op_gravada      numeric(16,2) NOT NULL DEFAULT 0,
  op_exonerada    numeric(16,2) NOT NULL DEFAULT 0,
  op_inafecta     numeric(16,2) NOT NULL DEFAULT 0,
  op_gratuita     numeric(16,2) NOT NULL DEFAULT 0,
  igv             numeric(16,2) NOT NULL DEFAULT 0,
  total           numeric(16,2) NOT NULL DEFAULT 0,
  referencia_id   uuid REFERENCES core.comprobante(id),           -- nota de crédito → comprobante que corrige
  motivo          text NOT NULL DEFAULT '',
  estado          text NOT NULL DEFAULT 'EMITIDO' CHECK (estado IN ('EMITIDO','CONVERTIDO','ANULADO')),
  estado_sunat    text NOT NULL DEFAULT 'NO_APLICA' CHECK (estado_sunat IN ('NO_APLICA','PENDIENTE','ACEPTADO','RECHAZADO','OBSERVADO')),
  sunat_codigo    text NOT NULL DEFAULT '',
  sunat_mensaje   text NOT NULL DEFAULT '',
  hash            text NOT NULL DEFAULT '',
  enlace_pdf      text NOT NULL DEFAULT '',
  intentos        integer NOT NULL DEFAULT 0,
  proximo_intento timestamptz,
  emitido_por     uuid NOT NULL REFERENCES core.usuario(id),
  creado_en       timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  CHECK (tipo NOT IN ('NC_BOLETA','NC_FACTURA') OR referencia_id IS NOT NULL),
  CHECK (tipo <> 'FACTURA' OR (cliente_tipo_doc = '6' AND cliente_nro_doc ~ '^(10|15|17|20)[0-9]{9}$'))
);
-- Sin saltos ni duplicados de correlativo por serie.
CREATE UNIQUE INDEX IF NOT EXISTS ux_comprobante_serie_numero ON core.comprobante (serie, numero);
CREATE INDEX IF NOT EXISTS ix_comprobante_venta ON core.comprobante (venta_id);
CREATE INDEX IF NOT EXISTS ix_comprobante_sunat_pendiente ON core.comprobante (proximo_intento) WHERE estado_sunat = 'PENDIENTE';
CREATE INDEX IF NOT EXISTS ix_comprobante_fecha ON core.comprobante (agencia_id, fecha_emision DESC);

-- ------------------------------------------------- caché de consultas RENIEC / SUNAT (RF-31)
CREATE TABLE IF NOT EXISTS core.consulta_documento (
  tipo        text NOT NULL CHECK (tipo IN ('DNI','RUC')),
  numero      text NOT NULL,
  datos       jsonb NOT NULL,
  fuente      text NOT NULL DEFAULT '',
  consultado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tipo, numero)
);

-- --------------------------------------------------------------- configuración y permisos
INSERT INTO core.configuracion (clave, valor)
VALUES ('facturacion', '{"proveedor": "SIMULADO", "url": "", "token": "", "ambiente": "PRUEBAS"}'::jsonb),
       ('consultas', '{"proveedor": "NINGUNO", "url": "", "token": "", "diasCache": 30}'::jsonb)
ON CONFLICT (clave) DO NOTHING;

INSERT INTO core.parametro (clave, valor, tipo, descripcion) VALUES
  ('boleta_monto_identificacion', '700', 'numero', 'Monto (S/) desde el cual la boleta exige el DNI del cliente (validar el umbral vigente de SUNAT)'),
  ('factura_exigir_ruc_activo', 'true', 'booleano', 'Bloquear la factura si la consulta SUNAT dice que el RUC no está activo y habido'),
  ('pos_permitir_sin_stock', 'false', 'booleano', 'Permitir vender sin stock (no recomendado: el kárdex quedaría sin lote)')
ON CONFLICT (clave) DO NOTHING;

INSERT INTO core.permiso (id, grupo, descripcion) VALUES
  ('pos.vender', 'Ventas', 'Vender en el punto de venta de su agencia y emitir el comprobante'),
  ('pos.cortesia', 'Ventas', 'Entregar productos como cortesía (sin cobro; queda auditado)'),
  ('pos.anular', 'Ventas', 'Anular una venta del POS (emite la nota de crédito y devuelve el stock)'),
  ('caja.turno', 'Caja', 'Abrir, operar y cerrar su turno de caja con arqueo'),
  ('caja.turnos.ver', 'Caja', 'Ver los turnos de caja de todos los cajeros y sus diferencias'),
  ('comprobantes.ver', 'Facturación', 'Consultar comprobantes y su estado SUNAT'),
  ('comprobantes.reenviar', 'Facturación', 'Reenviar a SUNAT un comprobante pendiente o rechazado'),
  ('consultas.documento', 'Ventas', 'Consultar DNI (RENIEC) y RUC (SUNAT) para autocompletar')
ON CONFLICT (id) DO UPDATE SET grupo = EXCLUDED.grupo, descripcion = EXCLUDED.descripcion;
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT r, p FROM (VALUES
  ('SUPERADMIN','pos.vender'), ('SUPERADMIN','pos.cortesia'), ('SUPERADMIN','pos.anular'), ('SUPERADMIN','caja.turno'), ('SUPERADMIN','caja.turnos.ver'),
  ('SUPERADMIN','comprobantes.ver'), ('SUPERADMIN','comprobantes.reenviar'), ('SUPERADMIN','consultas.documento'),
  ('ADMINISTRADOR','pos.vender'), ('ADMINISTRADOR','pos.cortesia'), ('ADMINISTRADOR','pos.anular'), ('ADMINISTRADOR','caja.turno'), ('ADMINISTRADOR','caja.turnos.ver'),
  ('ADMINISTRADOR','comprobantes.ver'), ('ADMINISTRADOR','comprobantes.reenviar'), ('ADMINISTRADOR','consultas.documento'),
  ('GERENTE','pos.cortesia'), ('GERENTE','pos.anular'), ('GERENTE','caja.turnos.ver'), ('GERENTE','comprobantes.ver'),
  ('VENDEDOR','pos.vender'), ('VENDEDOR','caja.turno'), ('VENDEDOR','comprobantes.ver'), ('VENDEDOR','consultas.documento'),
  ('QF','consultas.documento'),
  ('CONTADOR','caja.turnos.ver'), ('CONTADOR','comprobantes.ver'), ('CONTADOR','comprobantes.reenviar')
) AS x(r, p) WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = x.r)
ON CONFLICT DO NOTHING;

INSERT INTO core.navegacion (id, grupo, etiqueta, ruta, icono, permiso_id, orden, grupo_orden)
SELECT v.id, 'Ventas y Caja', v.etiqueta, v.ruta, v.icono, v.permiso, v.orden, (SELECT grupo_orden FROM core.navegacion WHERE id = 'n-caja')
  FROM (VALUES ('n-pos', 'Punto de venta', '/ventas/pos', 'wallet', 'pos.vender', 0),
               ('n-comprobantes', 'Comprobantes', '/ventas/comprobantes', 'report', 'comprobantes.ver', 1),
               ('n-turnos', 'Caja por turno', '/caja/turnos', 'clock', 'caja.turno', 2)) AS v(id, etiqueta, ruta, icono, permiso, orden)
ON CONFLICT (id) DO NOTHING;
-- La caja chica y las notas de pedido heredadas salen del menú de farmacia (sus rutas siguen protegidas).
DELETE FROM core.navegacion WHERE id IN ('n-caja', 'n-pedidos');
UPDATE core.navegacion SET orden = 3 WHERE id = 'n-catalogo';
UPDATE core.navegacion SET orden = 4 WHERE id = 'n-cobranza';
UPDATE core.navegacion SET orden = 5 WHERE id = 'n-aprobaciones';
UPDATE core.navegacion SET orden = 6 WHERE id = 'n-reclamos';
