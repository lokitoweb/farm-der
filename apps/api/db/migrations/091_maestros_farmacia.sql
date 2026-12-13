-- =====================================================================
--  091 · Fase 1 · Maestros de farmacia (informe RF-04 a RF-10)
--  Pacientes (con consentimiento y datos de salud cifrados), médicos (CMP único),
--  campos de farmacia en productos e insumos y varias imágenes por producto.
-- =====================================================================

-- ------------------------------------------------------------------ pacientes (RF-08)
-- Los datos de salud (alergias, observaciones clínicas) se guardan CIFRADOS por el API (AES-GCM
-- con CONFIG_KEY): un respaldo o una consulta directa a la base no los expone (Ley 29733).
CREATE TABLE IF NOT EXISTS core.paciente (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo          text NOT NULL,
  tipo_doc        text NOT NULL DEFAULT 'DNI' CHECK (tipo_doc IN ('DNI','CE','PASAPORTE','SIN_DOC')),
  nro_doc         text NOT NULL DEFAULT '',
  nombres         text NOT NULL CHECK (length(trim(nombres)) >= 2),
  apellidos       text NOT NULL DEFAULT '',
  fecha_nac       date CHECK (fecha_nac IS NULL OR (fecha_nac > '1900-01-01' AND fecha_nac <= current_date)),
  sexo            text NOT NULL DEFAULT '' CHECK (sexo IN ('','F','M')),
  telefono        text NOT NULL DEFAULT '',
  whatsapp        text NOT NULL DEFAULT '' CHECK (whatsapp = '' OR whatsapp ~ '^[0-9]{9,15}$'),
  email           text NOT NULL DEFAULT '',
  direccion       text NOT NULL DEFAULT '',
  alergias_cif    text NOT NULL DEFAULT '',
  observaciones_cif text NOT NULL DEFAULT '',
  -- Consentimiento para tratar sus datos personales y de salud, y para recibir mensajes por WhatsApp (opt-in).
  consentimiento_datos    boolean NOT NULL DEFAULT false,
  consentimiento_whatsapp boolean NOT NULL DEFAULT false,
  consentimiento_en       timestamptz,
  consentimiento_por      uuid REFERENCES core.usuario(id),
  estado          text NOT NULL DEFAULT 'ACTIVO' CHECK (estado IN ('ACTIVO','INACTIVO')),
  creado_por      uuid REFERENCES core.usuario(id),
  creado_en       timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  CHECK (tipo_doc = 'SIN_DOC' OR nro_doc <> ''),
  CHECK (tipo_doc <> 'DNI' OR nro_doc ~ '^[0-9]{8}$'),
  CHECK (tipo_doc NOT IN ('CE','PASAPORTE') OR nro_doc ~ '^[A-Za-z0-9]{6,15}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_paciente_codigo ON core.paciente (codigo);
CREATE UNIQUE INDEX IF NOT EXISTS ux_paciente_documento ON core.paciente (tipo_doc, nro_doc) WHERE tipo_doc <> 'SIN_DOC';
-- Búsqueda por nombre o documento en menos de un segundo (RF-08).
CREATE INDEX IF NOT EXISTS ix_paciente_nombre ON core.paciente (lower(apellidos || ' ' || nombres));
CREATE INDEX IF NOT EXISTS ix_paciente_doc ON core.paciente (nro_doc);
CREATE SEQUENCE IF NOT EXISTS core.paciente_correlativo_seq;

-- Bitácora de LECTURA de la ficha del paciente: quién vio sus datos de salud y cuándo.
CREATE TABLE IF NOT EXISTS core.paciente_acceso (
  id          bigserial PRIMARY KEY,
  paciente_id uuid NOT NULL REFERENCES core.paciente(id) ON DELETE CASCADE,
  usuario_id  uuid NOT NULL REFERENCES core.usuario(id),
  accion      text NOT NULL CHECK (accion IN ('VER_FICHA','EDITAR','CREAR')),
  ip          text NOT NULL DEFAULT '',
  ocurrido_en timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_paciente_acceso ON core.paciente_acceso (paciente_id, ocurrido_en DESC);

-- -------------------------------------------------------------------- médicos (RF-09)
CREATE TABLE IF NOT EXISTS core.medico (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Colegio Médico del Perú: número de colegiatura, único.
  cmp             text NOT NULL CHECK (cmp ~ '^[0-9]{3,7}$'),
  nombres         text NOT NULL CHECK (length(trim(nombres)) >= 2),
  apellidos       text NOT NULL DEFAULT '',
  especialidad    text NOT NULL DEFAULT '',
  rne             text NOT NULL DEFAULT '',      -- registro nacional de especialista (opcional)
  centro_trabajo  text NOT NULL DEFAULT '',
  telefono        text NOT NULL DEFAULT '',
  whatsapp        text NOT NULL DEFAULT '' CHECK (whatsapp = '' OR whatsapp ~ '^[0-9]{9,15}$'),
  email           text NOT NULL DEFAULT '',
  estado          text NOT NULL DEFAULT 'ACTIVO' CHECK (estado IN ('ACTIVO','INACTIVO')),
  creado_por      uuid REFERENCES core.usuario(id),
  creado_en       timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_medico_cmp ON core.medico (cmp);
CREATE INDEX IF NOT EXISTS ix_medico_nombre ON core.medico (lower(apellidos || ' ' || nombres));

-- Un paciente o un médico puede ser también cliente de facturación (RF-10).
ALTER TABLE core.cliente ADD COLUMN IF NOT EXISTS paciente_id uuid REFERENCES core.paciente(id) ON DELETE SET NULL;
ALTER TABLE core.cliente ADD COLUMN IF NOT EXISTS medico_id uuid REFERENCES core.medico(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_cliente_paciente ON core.cliente (paciente_id) WHERE paciente_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_cliente_medico ON core.cliente (medico_id) WHERE medico_id IS NOT NULL;

-- ------------------------------------------------------------- productos (RF-05)
-- El SKU #1 que ya existe es el código de barras. Se agregan los datos de farmacia.
ALTER TABLE core.producto
  ADD COLUMN IF NOT EXISTS tipo text NOT NULL DEFAULT 'TERMINADO',
  ADD COLUMN IF NOT EXISTS marca text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS laboratorio text NOT NULL DEFAULT '',
  -- Catálogo 07 de SUNAT: 10 gravado, 20 exonerado, 30 inafecto.
  ADD COLUMN IF NOT EXISTS afectacion_igv text NOT NULL DEFAULT '10',
  ADD COLUMN IF NOT EXISTS requiere_receta boolean NOT NULL DEFAULT false,
  -- Registro sanitario DIGEMID (productos terminados de proveedor).
  ADD COLUMN IF NOT EXISTS registro_sanitario text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS principio_activo text NOT NULL DEFAULT '';
DO $$ BEGIN
  ALTER TABLE core.producto ADD CONSTRAINT ck_producto_tipo CHECK (tipo IN ('TERMINADO','ELABORADO'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE core.producto ADD CONSTRAINT ck_producto_afectacion CHECK (afectacion_igv IN ('10','20','30'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Varias imágenes por producto; la principal también queda en producto.imagen_id (la usan catálogo y POS).
CREATE TABLE IF NOT EXISTS core.producto_imagen (
  producto_id uuid NOT NULL REFERENCES core.producto(id) ON DELETE CASCADE,
  archivo_id  uuid NOT NULL REFERENCES core.archivo(id) ON DELETE CASCADE,
  orden       smallint NOT NULL DEFAULT 0,
  principal   boolean NOT NULL DEFAULT false,
  creado_en   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (producto_id, archivo_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_producto_imagen_principal ON core.producto_imagen (producto_id) WHERE principal;
INSERT INTO core.producto_imagen (producto_id, archivo_id, orden, principal)
SELECT id, imagen_id, 0, true FROM core.producto WHERE imagen_id IS NOT NULL ON CONFLICT DO NOTHING;

-- --------------------------------------------------------------- insumos (RF-04)
ALTER TABLE core.insumo
  ADD COLUMN IF NOT EXISTS requiere_lote boolean NOT NULL DEFAULT true,
  -- Sustancia sujeta a fiscalización (DIGEMID): se marca desde ya para el libro de control futuro.
  ADD COLUMN IF NOT EXISTS fiscalizado boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS maximo numeric(18,6),
  -- Densidad en g/mL: necesaria para convertir peso ↔ volumen en las fórmulas magistrales (fase 3).
  ADD COLUMN IF NOT EXISTS densidad numeric(10,4);
DO $$ BEGIN
  ALTER TABLE core.insumo ADD CONSTRAINT ck_insumo_maximo CHECK (maximo IS NULL OR maximo >= minimo);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE core.insumo ADD CONSTRAINT ck_insumo_densidad CHECK (densidad IS NULL OR (densidad > 0 AND densidad < 25));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Tipos de insumo y unidades de farmacia (catálogos administrables).
INSERT INTO core.tipo_insumo (codigo, nombre, orden, es_empaque, suma_peso)
SELECT v.codigo, v.nombre, v.orden, v.empaque, NOT v.empaque FROM (VALUES
  ('ACTIVO', 'Principio activo', 1, false), ('EXCIPIENTE', 'Excipiente', 2, false), ('BASE', 'Base / vehículo', 3, false),
  ('ENVASE', 'Envase', 4, true), ('ROTULO', 'Etiqueta / rótulo', 5, true)) AS v(codigo, nombre, orden, empaque)
WHERE NOT EXISTS (SELECT 1 FROM core.tipo_insumo t WHERE t.codigo = v.codigo);

INSERT INTO core.unidad_medida (codigo, descripcion, familia, factor_a_patron, activo, orden)
SELECT v.codigo, v.nombre, 'CONTEO', 1, true, v.orden FROM (VALUES
  ('FRASCO', 'frasco', 30), ('TUBO', 'tubo', 31), ('POTE', 'pote', 32), ('SOBRE', 'sobre', 33), ('CAPSULA', 'cápsula', 34)) AS v(codigo, nombre, orden)
WHERE NOT EXISTS (SELECT 1 FROM core.unidad_medida u WHERE u.codigo = v.codigo);

-- Deja solo los catálogos de farmacia activos en una empresa nueva (semilla de Dermofarm y alta de empresas).
-- No borra nada: desactiva los heredados de la panadería que nadie usa. La base de pruebas no la llama.
CREATE OR REPLACE FUNCTION core.catalogos_farmacia() RETURNS void LANGUAGE sql AS $$
  UPDATE core.tipo_insumo t SET activo = false
   WHERE t.codigo IN ('HARINA','GRASA','LACTEO','AZUCAR','LEVADURA','HUEVO','RELLENO','LIQUIDO','EMPAQUE')
     AND NOT EXISTS (SELECT 1 FROM core.insumo i WHERE i.tipo = t.codigo);
  UPDATE core.unidad_medida u SET activo = false
   WHERE u.codigo IN ('BALON','PORCION','DOCENA','TORTA')
     AND NOT EXISTS (SELECT 1 FROM core.insumo i WHERE u.codigo IN (i.unidad, i.unidad_inventario))
     AND NOT EXISTS (SELECT 1 FROM core.producto p WHERE p.unidad = u.codigo);
  UPDATE core.presentacion_venta v SET activo = false
   WHERE v.codigo IN ('PAQ6','PAQ12')
     AND NOT EXISTS (SELECT 1 FROM core.producto p WHERE p.presentacion_codigo = v.codigo)
     AND NOT EXISTS (SELECT 1 FROM core.producto_presentacion x WHERE x.presentacion_codigo = v.codigo);
  INSERT INTO core.categoria (id, nombre, orden, codigo)
  SELECT v.id, v.nombre, v.orden, v.codigo FROM (VALUES
    ('FORMULA_MAGISTRAL', 'Fórmulas magistrales', 1, 'CAT-01'), ('DERMOCOSMETICO', 'Dermocosmética', 2, 'CAT-02'),
    ('MEDICAMENTO', 'Medicamentos', 3, 'CAT-03'), ('PROTECCION_SOLAR', 'Protección solar', 4, 'CAT-04')) AS v(id, nombre, orden, codigo)
  WHERE NOT EXISTS (SELECT 1 FROM core.categoria);
$$;

-- ---------------------------------------------------------- permisos y menú
INSERT INTO core.permiso (id, grupo, descripcion) VALUES
  ('pacientes.ver', 'Maestros', 'Consultar pacientes y su ficha (cada lectura queda registrada)'),
  ('pacientes.gestionar', 'Maestros', 'Registrar y editar pacientes y su consentimiento'),
  ('medicos.ver', 'Maestros', 'Consultar médicos'),
  ('medicos.gestionar', 'Maestros', 'Registrar y editar médicos')
ON CONFLICT (id) DO UPDATE SET grupo = EXCLUDED.grupo, descripcion = EXCLUDED.descripcion;

INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT r, p FROM (VALUES
  ('SUPERADMIN', 'pacientes.ver'), ('SUPERADMIN', 'pacientes.gestionar'), ('SUPERADMIN', 'medicos.ver'), ('SUPERADMIN', 'medicos.gestionar'),
  ('ADMINISTRADOR', 'pacientes.ver'), ('ADMINISTRADOR', 'pacientes.gestionar'), ('ADMINISTRADOR', 'medicos.ver'), ('ADMINISTRADOR', 'medicos.gestionar'),
  ('GERENTE', 'pacientes.ver'), ('GERENTE', 'medicos.ver'),
  ('QF', 'pacientes.ver'), ('QF', 'pacientes.gestionar'), ('QF', 'medicos.ver'), ('QF', 'medicos.gestionar'),
  ('VENDEDOR', 'pacientes.ver'), ('VENDEDOR', 'pacientes.gestionar'), ('VENDEDOR', 'medicos.ver'), ('VENDEDOR', 'medicos.gestionar'),
  ('PRODUCCION', 'pacientes.ver'), ('PRODUCCION', 'medicos.ver')
) AS x(r, p)
WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = x.r)
ON CONFLICT DO NOTHING;

INSERT INTO core.navegacion (id, grupo, etiqueta, ruta, icono, permiso_id, orden, grupo_orden) VALUES
  ('n-pacientes', 'Maestros', 'Pacientes', '/maestros/pacientes', 'user', 'pacientes.ver', 0, 7),
  ('n-medicos', 'Maestros', 'Médicos', '/maestros/medicos', 'shield', 'medicos.ver', 0, 7)
ON CONFLICT (id) DO NOTHING;
UPDATE core.navegacion SET orden = v.orden FROM (VALUES
  ('n-pacientes', 1), ('n-medicos', 2), ('n-clientes', 3), ('n-productos', 4), ('n-insumos', 5),
  ('n-categorias', 6), ('n-proveedores', 7), ('n-almacenes', 8), ('n-catalogos', 9)) AS v(id, orden)
WHERE navegacion.id = v.id;
UPDATE core.navegacion SET etiqueta = 'Clientes de facturación' WHERE id = 'n-clientes';
