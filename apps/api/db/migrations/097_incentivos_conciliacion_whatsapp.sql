-- Fase 5 · Integraciones y gestión.
--  · Incentivos a médicos (RF-32): reglas configurables, cálculo por mes, aprobación y entrega con historial.
--  · Conciliación bancaria (RF-29): cuentas de la empresa, medios de pago asociados, extractos importados y
--    conciliación automática por monto, fecha y número de operación.
--  · WhatsApp (RF-31, v1 con wa.me): cada mensaje abierto desde el sistema queda registrado en la ficha.

/* ------------------------------------------------------------ incentivos a médicos */
CREATE TABLE IF NOT EXISTS core.incentivo_regla (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre        text NOT NULL CHECK (length(trim(nombre)) >= 3),
  -- PORCENTAJE: % de lo vendido atribuido; POR_RECETA: S/ por receta atendida; MONTO_FIJO: S/ al alcanzar la meta.
  tipo          text NOT NULL CHECK (tipo IN ('PORCENTAJE','POR_RECETA','MONTO_FIJO')),
  valor         numeric(12,4) NOT NULL CHECK (valor > 0),
  -- Meta mínima del mes para ganar el incentivo (en soles vendidos o en recetas, según meta_tipo).
  meta_tipo     text NOT NULL DEFAULT 'VENTAS' CHECK (meta_tipo IN ('VENTAS','RECETAS')),
  meta_minima   numeric(12,2) NOT NULL DEFAULT 0 CHECK (meta_minima >= 0),
  tope          numeric(12,2) CHECK (tope IS NULL OR tope > 0),
  activo        boolean NOT NULL DEFAULT true,
  creado_por    uuid REFERENCES core.usuario(id),
  creado_en     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS core.incentivo (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  periodo       text NOT NULL CHECK (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  medico_id     uuid NOT NULL REFERENCES core.medico(id),
  regla_id      uuid NOT NULL REFERENCES core.incentivo_regla(id),
  recetas       int NOT NULL DEFAULT 0,
  vendido       numeric(12,2) NOT NULL DEFAULT 0,
  monto         numeric(12,2) NOT NULL CHECK (monto >= 0),
  estado        text NOT NULL DEFAULT 'PROPUESTO' CHECK (estado IN ('PROPUESTO','APROBADO','ENTREGADO','ANULADO')),
  calculado_por uuid REFERENCES core.usuario(id),
  aprobado_por  uuid REFERENCES core.usuario(id),
  aprobado_en   timestamptz,
  entregado_en  timestamptz,
  entrega       text NOT NULL DEFAULT '',   -- qué se entregó (premio, transferencia, vale…)
  creado_en     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (periodo, medico_id, regla_id)
);

/* ------------------------------------------------------------ conciliación bancaria */
CREATE TABLE IF NOT EXISTS core.cuenta_bancaria (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  banco      text NOT NULL CHECK (length(trim(banco)) >= 2),
  nombre     text NOT NULL CHECK (length(trim(nombre)) >= 2),   -- «BCP soles», «Yape empresa»…
  numero     text NOT NULL DEFAULT '',
  cci        text NOT NULL DEFAULT '' CHECK (cci = '' OR cci ~ '^[0-9]{20}$'),
  moneda     text NOT NULL DEFAULT 'PEN' CHECK (moneda IN ('PEN','USD')),
  activo     boolean NOT NULL DEFAULT true,
  creado_en  timestamptz NOT NULL DEFAULT now()
);
-- Qué medios de pago se depositan en qué cuenta (Yape y Plin a la cuenta asociada, tarjeta a la del POS…).
ALTER TABLE core.medio_pago ADD COLUMN IF NOT EXISTS cuenta_bancaria_id uuid REFERENCES core.cuenta_bancaria(id);

CREATE TABLE IF NOT EXISTS core.extracto (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cuenta_id     uuid NOT NULL REFERENCES core.cuenta_bancaria(id),
  archivo       text NOT NULL DEFAULT '',
  importado_por uuid REFERENCES core.usuario(id),
  creado_en     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS core.extracto_movimiento (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  extracto_id   uuid NOT NULL REFERENCES core.extracto(id) ON DELETE CASCADE,
  cuenta_id     uuid NOT NULL REFERENCES core.cuenta_bancaria(id),
  fecha         date NOT NULL,
  descripcion   text NOT NULL DEFAULT '',
  operacion     text NOT NULL DEFAULT '',
  monto         numeric(12,2) NOT NULL,
  estado        text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE','CONCILIADO','IGNORADO')),
  venta_pago_id bigint UNIQUE REFERENCES core.venta_pago(id),
  conciliado_por uuid REFERENCES core.usuario(id),
  conciliado_en timestamptz,
  automatico    boolean NOT NULL DEFAULT false,
  CHECK ((estado = 'CONCILIADO') = (venta_pago_id IS NOT NULL))
);
-- El mismo movimiento no entra dos veces aunque se importe otra vez el mismo extracto.
CREATE UNIQUE INDEX IF NOT EXISTS ux_extracto_mov ON core.extracto_movimiento (cuenta_id, fecha, monto, operacion, descripcion);

/* ------------------------------------------------------------ WhatsApp */
CREATE TABLE IF NOT EXISTS core.mensaje_whatsapp (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paciente_id uuid REFERENCES core.paciente(id),
  agencia_id  uuid REFERENCES core.agencia(id),
  telefono    text NOT NULL CHECK (telefono ~ '^[0-9]{9,15}$'),
  tipo        text NOT NULL CHECK (tipo IN ('PREPARACION_LISTA','COMPROBANTE','COTIZACION','RECORDATORIO','OTRO')),
  referencia  text NOT NULL DEFAULT '',
  texto       text NOT NULL,
  canal       text NOT NULL DEFAULT 'WA_ME' CHECK (canal IN ('WA_ME','CLOUD_API')),
  enviado_por uuid REFERENCES core.usuario(id),
  creado_en   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_mensaje_paciente ON core.mensaje_whatsapp (paciente_id, creado_en DESC);

INSERT INTO core.configuracion (clave, valor) VALUES ('whatsapp', jsonb_build_object(
  'PREPARACION_LISTA', 'Hola {paciente}, tu preparación {referencia} ya está lista en {agencia}. Te esperamos.',
  'COMPROBANTE', 'Hola {nombre}, te enviamos tu comprobante {referencia} de {agencia} por S/ {monto}. Gracias por tu compra.',
  'COTIZACION', 'Hola {nombre}, te enviamos la cotización {referencia} de {agencia}.',
  'RECORDATORIO', 'Hola {paciente}, en {agencia} te recordamos que tu tratamiento podría estar por terminar. ¿Te ayudamos a reponerlo?'))
ON CONFLICT (clave) DO NOTHING;

/* ------------------------------------------------------------ permisos y menú */
INSERT INTO core.permiso (id, grupo, descripcion) VALUES
  ('incentivos.ver', 'Médicos', 'Ver ranking de médicos e incentivos'),
  ('incentivos.gestionar', 'Médicos', 'Configurar reglas y calcular los incentivos del mes'),
  ('incentivos.aprobar', 'Médicos', 'Aprobar y registrar la entrega de incentivos'),
  ('conciliacion.ver', 'Finanzas', 'Ver cuentas bancarias y el estado de la conciliación'),
  ('conciliacion.gestionar', 'Finanzas', 'Registrar cuentas, importar extractos y conciliar pagos'),
  ('whatsapp.enviar', 'Atención', 'Enviar mensajes de WhatsApp a pacientes y clientes (queda registrado)')
ON CONFLICT (id) DO UPDATE SET grupo = EXCLUDED.grupo, descripcion = EXCLUDED.descripcion;
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT r, p FROM (VALUES
  ('SUPERADMIN','incentivos.ver'), ('SUPERADMIN','incentivos.gestionar'), ('SUPERADMIN','incentivos.aprobar'),
  ('SUPERADMIN','conciliacion.ver'), ('SUPERADMIN','conciliacion.gestionar'), ('SUPERADMIN','whatsapp.enviar'),
  ('ADMINISTRADOR','incentivos.ver'), ('ADMINISTRADOR','incentivos.gestionar'), ('ADMINISTRADOR','incentivos.aprobar'),
  ('ADMINISTRADOR','conciliacion.ver'), ('ADMINISTRADOR','conciliacion.gestionar'), ('ADMINISTRADOR','whatsapp.enviar'),
  ('GERENTE','incentivos.ver'), ('GERENTE','incentivos.aprobar'), ('GERENTE','conciliacion.ver'),
  ('CONTADOR','conciliacion.ver'), ('CONTADOR','conciliacion.gestionar'), ('CONTADOR','incentivos.ver'),
  ('VENDEDOR','whatsapp.enviar'), ('QF','whatsapp.enviar')
) AS x(r, p) WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = x.r)
ON CONFLICT DO NOTHING;

INSERT INTO core.navegacion (id, grupo, etiqueta, ruta, icono, permiso_id, orden, grupo_orden)
SELECT v.id, v.grupo, v.etiqueta, v.ruta, v.icono, v.permiso, v.orden,
       coalesce((SELECT max(grupo_orden) FROM core.navegacion WHERE grupo = v.grupo), (SELECT max(grupo_orden) + 1 FROM core.navegacion), 0)
  FROM (VALUES ('n-incentivos', 'Gerencia y Reportes', 'Médicos e incentivos', '/gerencia/incentivos', 'chart', 'incentivos.ver', 9),
               ('n-conciliacion', 'Finanzas', 'Conciliación bancaria', '/finanzas/conciliacion', 'ledger', 'conciliacion.ver', 7)) AS v(id, grupo, etiqueta, ruta, icono, permiso, orden)
ON CONFLICT (id) DO NOTHING;
