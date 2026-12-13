-- =====================================================================
--  093 · Fase 2 · Recetas médicas (RF-13, RF-14, RF-15)
--  La receta es del paciente (historial por paciente). Cada ítem es un producto del catálogo o una
--  fórmula magistral escrita como la indicó el médico (en la fase 3 se enlaza a la fórmula maestra).
--  "Requiere preparación" lo decide el servidor: fórmula o producto elaborado = sí.
--  No se llama core.receta porque ese nombre ya lo usa la receta de producción (fórmula de costeo).
-- =====================================================================
CREATE SEQUENCE IF NOT EXISTS core.receta_medica_correlativo_seq;

CREATE TABLE IF NOT EXISTS core.receta_medica (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo           text NOT NULL UNIQUE,
  paciente_id      uuid NOT NULL REFERENCES core.paciente(id),
  medico_id        uuid REFERENCES core.medico(id),
  agencia_id       uuid NOT NULL REFERENCES core.agencia(id),
  fecha_receta     date NOT NULL CHECK (fecha_receta <= current_date + 1),
  -- Hasta cuándo se puede atender (por defecto 30 días; configurable en Parámetros).
  vigente_hasta    date NOT NULL,
  -- Diagnóstico: dato de salud, cifrado por el API (opcional según el informe).
  diagnostico_cif  text NOT NULL DEFAULT '',
  observaciones    text NOT NULL DEFAULT '',
  estado           text NOT NULL DEFAULT 'REGISTRADA' CHECK (estado IN ('REGISTRADA','ATENDIDA','ANULADA')),
  receta_origen_id uuid REFERENCES core.receta_medica(id),
  motivo_anulacion text NOT NULL DEFAULT '',
  creado_por       uuid NOT NULL REFERENCES core.usuario(id),
  creado_en        timestamptz NOT NULL DEFAULT now(),
  anulado_por      uuid REFERENCES core.usuario(id),
  anulado_en       timestamptz,
  CHECK (vigente_hasta >= fecha_receta),
  CHECK (estado <> 'ANULADA' OR length(trim(motivo_anulacion)) >= 5)
);
-- Historial del paciente en orden cronológico: la última receta en un clic.
CREATE INDEX IF NOT EXISTS ix_receta_medica_paciente ON core.receta_medica (paciente_id, fecha_receta DESC, creado_en DESC);
CREATE INDEX IF NOT EXISTS ix_receta_medica_medico ON core.receta_medica (medico_id, fecha_receta DESC) WHERE medico_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS core.receta_medica_item (
  id                   bigserial PRIMARY KEY,
  receta_id            uuid NOT NULL REFERENCES core.receta_medica(id) ON DELETE CASCADE,
  orden                smallint NOT NULL DEFAULT 0,
  tipo                 text NOT NULL CHECK (tipo IN ('PRODUCTO','FORMULA')),
  producto_id          uuid REFERENCES core.producto(id),
  -- Fórmula magistral tal como la escribió el médico: "Azufre 2% + ácido salicílico 3% loción csp 30 g".
  descripcion          text NOT NULL DEFAULT '',
  cantidad             numeric(14,4) NOT NULL CHECK (cantidad > 0),
  unidad               text NOT NULL DEFAULT 'UNIDAD',
  indicaciones         text NOT NULL DEFAULT '',
  requiere_preparacion boolean NOT NULL,
  CHECK ((tipo = 'PRODUCTO' AND producto_id IS NOT NULL) OR (tipo = 'FORMULA' AND length(trim(descripcion)) >= 3)),
  CHECK (tipo <> 'FORMULA' OR requiere_preparacion)
);
CREATE INDEX IF NOT EXISTS ix_receta_medica_item ON core.receta_medica_item (receta_id, orden);

-- Imagen o PDF de la receta original (privados: se sirven solo con permiso y la descarga queda registrada).
CREATE TABLE IF NOT EXISTS core.receta_medica_archivo (
  receta_id   uuid NOT NULL REFERENCES core.receta_medica(id) ON DELETE CASCADE,
  archivo_id  uuid NOT NULL REFERENCES core.archivo(id) ON DELETE CASCADE,
  nombre      text NOT NULL DEFAULT '',
  subido_por  uuid NOT NULL REFERENCES core.usuario(id),
  subido_en   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (receta_id, archivo_id)
);

-- Imágenes de receta hasta 10 MB (informe RF-15); el resto de imágenes sigue en 1 MB.
ALTER TABLE core.archivo DROP CONSTRAINT IF EXISTS archivo_datos_check;
ALTER TABLE core.archivo ADD CONSTRAINT archivo_datos_check CHECK (octet_length(datos) <=
  CASE WHEN mime = 'application/pdf' OR privado THEN 10485760 ELSE 1048576 END);

-- La lectura de recetas también es lectura de datos de salud.
ALTER TABLE core.paciente_acceso DROP CONSTRAINT IF EXISTS paciente_acceso_accion_check;
ALTER TABLE core.paciente_acceso ADD CONSTRAINT paciente_acceso_accion_check
  CHECK (accion IN ('VER_FICHA','EDITAR','CREAR','VER_RECETA','VER_ARCHIVO','REGISTRAR_RECETA'));

INSERT INTO core.parametro (clave, valor, tipo, descripcion) VALUES
  ('receta_vigencia_dias', '30', 'numero', 'Días que una receta médica se puede atender desde su fecha si el médico no indica otra vigencia')
ON CONFLICT (clave) DO NOTHING;

INSERT INTO core.permiso (id, grupo, descripcion) VALUES
  ('recetas_medicas.ver', 'Recetas médicas', 'Consultar recetas e historial del paciente (cada lectura queda registrada)'),
  ('recetas_medicas.registrar', 'Recetas médicas', 'Registrar recetas, adjuntar la imagen o PDF y repetir recetas'),
  ('recetas_medicas.anular', 'Recetas médicas', 'Anular una receta registrada, con motivo')
ON CONFLICT (id) DO UPDATE SET grupo = EXCLUDED.grupo, descripcion = EXCLUDED.descripcion;
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT r, p FROM (VALUES
  ('SUPERADMIN','recetas_medicas.ver'), ('SUPERADMIN','recetas_medicas.registrar'), ('SUPERADMIN','recetas_medicas.anular'),
  ('ADMINISTRADOR','recetas_medicas.ver'), ('ADMINISTRADOR','recetas_medicas.registrar'), ('ADMINISTRADOR','recetas_medicas.anular'),
  ('GERENTE','recetas_medicas.ver'), ('GERENTE','recetas_medicas.anular'),
  ('QF','recetas_medicas.ver'), ('QF','recetas_medicas.registrar'), ('QF','recetas_medicas.anular'),
  ('VENDEDOR','recetas_medicas.ver'), ('VENDEDOR','recetas_medicas.registrar'),
  ('PRODUCCION','recetas_medicas.ver')
) AS x(r, p) WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = x.r)
ON CONFLICT DO NOTHING;

INSERT INTO core.navegacion (id, grupo, etiqueta, ruta, icono, permiso_id, orden, grupo_orden) VALUES
  ('n-atencion', 'Atención', 'Nueva atención', '/atencion', 'recipe', 'recetas_medicas.registrar', 1, 2),
  ('n-recetas-medicas', 'Atención', 'Recetas médicas', '/atencion/recetas', 'clipboard', 'recetas_medicas.ver', 2, 2)
ON CONFLICT (id) DO NOTHING;
-- El grupo Atención va primero; los demás bajan un lugar.
UPDATE core.navegacion SET grupo_orden = grupo_orden + 1 WHERE grupo_orden >= 2 AND grupo <> 'Atención';
