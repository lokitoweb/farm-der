-- Fase 4 · Cotizaciones (RF-27): productos y preparaciones magistrales, vigencia, seguimiento y conversión a venta
-- sin reingresar datos. «Vencida» se calcula al leer (vence_en < hoy): no hace falta una tarea programada.
CREATE SEQUENCE IF NOT EXISTS core.cotizacion_correlativo_seq;

CREATE TABLE IF NOT EXISTS core.cotizacion (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo           text NOT NULL UNIQUE DEFAULT 'COT-' || lpad(nextval('core.cotizacion_correlativo_seq')::text, 6, '0'),
  agencia_id       uuid NOT NULL REFERENCES core.agencia(id),
  paciente_id      uuid REFERENCES core.paciente(id),
  medico_id        uuid REFERENCES core.medico(id),
  cliente_tipo_doc text NOT NULL DEFAULT '-' CHECK (cliente_tipo_doc IN ('-','DNI','CE','RUC')),
  cliente_nro_doc  text NOT NULL DEFAULT '',
  cliente_nombre   text NOT NULL DEFAULT '',
  whatsapp         text NOT NULL DEFAULT '' CHECK (whatsapp = '' OR whatsapp ~ '^[0-9]{9,15}$'),
  correo           text NOT NULL DEFAULT '',
  vence_en         date NOT NULL,
  estado           text NOT NULL DEFAULT 'EMITIDA' CHECK (estado IN ('EMITIDA','ENVIADA','ACEPTADA','CONVERTIDA','ANULADA')),
  total            numeric(12,2) NOT NULL DEFAULT 0,
  observacion      text NOT NULL DEFAULT '',
  venta_id         uuid REFERENCES core.venta(id),
  creado_por       uuid REFERENCES core.usuario(id),
  creado_en        timestamptz NOT NULL DEFAULT now(),
  actualizado_en   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_cotizacion_agencia ON core.cotizacion (agencia_id, creado_en DESC);

CREATE TABLE IF NOT EXISTS core.cotizacion_detalle (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cotizacion_id  uuid NOT NULL REFERENCES core.cotizacion(id) ON DELETE CASCADE,
  orden          int NOT NULL,
  producto_id    uuid REFERENCES core.producto(id),
  formula_id     uuid REFERENCES core.formula_maestra(id),
  descripcion    text NOT NULL,
  cantidad       numeric(14,4) NOT NULL CHECK (cantidad > 0),
  precio         numeric(12,2) NOT NULL CHECK (precio >= 0),
  descuento      numeric(12,2) NOT NULL DEFAULT 0 CHECK (descuento >= 0),
  CHECK (producto_id IS NOT NULL OR formula_id IS NOT NULL)
);

ALTER TABLE core.venta ADD COLUMN IF NOT EXISTS cotizacion_id uuid REFERENCES core.cotizacion(id);

INSERT INTO core.parametro (clave, valor, tipo, descripcion) VALUES
  ('cotizacion_dias_vigencia', '7', 'numero', 'Días de vigencia por defecto de una cotización')
ON CONFLICT (clave) DO NOTHING;

INSERT INTO core.permiso (id, grupo, descripcion) VALUES
  ('cotizaciones.ver', 'Ventas', 'Consultar las cotizaciones de su agencia'),
  ('cotizaciones.gestionar', 'Ventas', 'Crear, enviar, marcar como aceptadas y anular cotizaciones')
ON CONFLICT (id) DO UPDATE SET grupo = EXCLUDED.grupo, descripcion = EXCLUDED.descripcion;
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT r, p FROM (VALUES
  ('SUPERADMIN','cotizaciones.ver'), ('SUPERADMIN','cotizaciones.gestionar'),
  ('ADMINISTRADOR','cotizaciones.ver'), ('ADMINISTRADOR','cotizaciones.gestionar'),
  ('GERENTE','cotizaciones.ver'),
  ('VENDEDOR','cotizaciones.ver'), ('VENDEDOR','cotizaciones.gestionar'),
  ('QF','cotizaciones.ver'), ('QF','cotizaciones.gestionar')
) AS x(r, p) WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = x.r)
ON CONFLICT DO NOTHING;

INSERT INTO core.navegacion (id, grupo, etiqueta, ruta, icono, permiso_id, orden, grupo_orden)
SELECT 'n-cotizaciones', 'Ventas y Caja', 'Cotizaciones', '/ventas/cotizaciones', 'report', 'cotizaciones.ver', 1,
       coalesce((SELECT max(grupo_orden) FROM core.navegacion WHERE grupo = 'Ventas y Caja'), 0)
ON CONFLICT (id) DO NOTHING;
