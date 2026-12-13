-- =====================================================================
--  087 · Dermofarm: multiempresa, multiagencia y roles por agencia
--
--  MULTIEMPRESA: cada empresa (RUC) vive en su PROPIA base de datos. La base principal
--  ("matriz") guarda el registro core.empresa con la base de cada una; el API elige la base
--  según la empresa del token. Así los datos de salud y fiscales de dos razones sociales
--  nunca comparten tablas, y todo el motor existente sigue funcionando sin filtros extra.
--  La tabla existe en todas las bases, pero solo se lee la de la matriz.
--
--  MULTIAGENCIA (dentro de cada empresa): agencias con código de establecimiento SUNAT,
--  almacenes por agencia y un ROL DISTINTO POR AGENCIA para cada usuario (RF-01, RF-07).
-- =====================================================================

-- ------------------------------------------------------------ registro de empresas
CREATE TABLE IF NOT EXISTS core.empresa (
  id               text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9_]{1,29}$'),
  ruc              text NOT NULL CHECK (ruc ~ '^(10|15|17|20)[0-9]{9}$'),
  razon_social     text NOT NULL CHECK (length(trim(razon_social)) >= 3),
  nombre_comercial text NOT NULL CHECK (length(trim(nombre_comercial)) >= 2),
  base_datos       text NOT NULL CHECK (base_datos ~ '^[a-z][a-z0-9_]{2,62}$'),
  color            text NOT NULL DEFAULT '#185991' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  estado           text NOT NULL DEFAULT 'CREANDO' CHECK (estado IN ('CREANDO','ACTIVA','SUSPENDIDA','ERROR')),
  matriz           boolean NOT NULL DEFAULT false,
  detalle_error    text NOT NULL DEFAULT '',
  creado_por       text NOT NULL DEFAULT '',
  creado_en        timestamptz NOT NULL DEFAULT now(),
  actualizado_en   timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT matriz OR estado = 'ACTIVA')
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_empresa_ruc ON core.empresa (ruc);
CREATE UNIQUE INDEX IF NOT EXISTS ux_empresa_base ON core.empresa (base_datos);
CREATE UNIQUE INDEX IF NOT EXISTS ux_empresa_matriz ON core.empresa (matriz) WHERE matriz;

-- ------------------------------------------------------------------ agencias
CREATE TABLE IF NOT EXISTS core.agencia (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo        text NOT NULL CHECK (codigo ~ '^[A-Z0-9-]{2,12}$'),
  -- Código de establecimiento anexo ante SUNAT (0000 = domicilio fiscal).
  codigo_sunat  text NOT NULL DEFAULT '0000' CHECK (codigo_sunat ~ '^[0-9]{4}$'),
  nombre        text NOT NULL CHECK (length(trim(nombre)) >= 3),
  direccion     text NOT NULL DEFAULT '',
  ubigeo        text NOT NULL DEFAULT '' CHECK (ubigeo = '' OR ubigeo ~ '^[0-9]{6}$'),
  telefono      text NOT NULL DEFAULT '',
  -- Número de WhatsApp de la agencia: el QR de la etiqueta abre este chat (RF-20).
  whatsapp      text NOT NULL DEFAULT '' CHECK (whatsapp = '' OR whatsapp ~ '^[0-9]{9,15}$'),
  email         text NOT NULL DEFAULT '',
  principal     boolean NOT NULL DEFAULT false,
  estado        text NOT NULL DEFAULT 'ACTIVA' CHECK (estado IN ('ACTIVA','INACTIVA')),
  creado_en     timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT principal OR estado = 'ACTIVA')
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_agencia_codigo ON core.agencia (codigo);
CREATE UNIQUE INDEX IF NOT EXISTS ux_agencia_nombre ON core.agencia (lower(nombre));
CREATE UNIQUE INDEX IF NOT EXISTS ux_agencia_principal ON core.agencia (principal) WHERE principal;

INSERT INTO core.agencia (codigo, codigo_sunat, nombre, principal)
SELECT 'PRINCIPAL', '0000', 'Sede principal', true
WHERE NOT EXISTS (SELECT 1 FROM core.agencia);

-- Cada almacén pertenece a una agencia (el stock se maneja por almacén).
ALTER TABLE core.almacen ADD COLUMN IF NOT EXISTS agencia_id uuid REFERENCES core.agencia(id);
UPDATE core.almacen SET agencia_id = (SELECT id FROM core.agencia WHERE principal) WHERE agencia_id IS NULL;
ALTER TABLE core.almacen ALTER COLUMN agencia_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS ix_almacen_agencia ON core.almacen (agencia_id);

-- ---------------------------------------------------- rol de cada usuario por agencia
-- Un usuario solo opera en las agencias asignadas y con el rol de cada una.
-- core.usuario_rol se conserva como "rol principal" (el de su agencia principal) porque
-- el motor existente lo usa; los triggers de abajo mantienen ambos en sincronía.
CREATE TABLE IF NOT EXISTS core.usuario_agencia (
  usuario_id uuid NOT NULL REFERENCES core.usuario(id) ON DELETE CASCADE,
  agencia_id uuid NOT NULL REFERENCES core.agencia(id) ON DELETE RESTRICT,
  rol_id     text NOT NULL REFERENCES core.rol(id) ON DELETE RESTRICT,
  principal  boolean NOT NULL DEFAULT false,
  asignado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (usuario_id, agencia_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_usuario_agencia_principal ON core.usuario_agencia (usuario_id) WHERE principal;
CREATE INDEX IF NOT EXISTS ix_usuario_agencia_agencia ON core.usuario_agencia (agencia_id);

-- Un alta o cambio de rol por el camino antiguo (usuario_rol) actualiza la agencia principal del usuario.
CREATE OR REPLACE FUNCTION core.tg_usuario_rol_a_agencia() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE core.usuario_agencia SET rol_id = NEW.rol_id
   WHERE usuario_id = NEW.usuario_id AND principal AND rol_id <> NEW.rol_id;
  IF NOT EXISTS (SELECT 1 FROM core.usuario_agencia WHERE usuario_id = NEW.usuario_id) THEN
    INSERT INTO core.usuario_agencia (usuario_id, agencia_id, rol_id, principal)
    SELECT NEW.usuario_id, a.id, NEW.rol_id, true FROM core.agencia a WHERE a.principal;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS tg_usuario_rol_a_agencia ON core.usuario_rol;
CREATE TRIGGER tg_usuario_rol_a_agencia AFTER INSERT OR UPDATE OF rol_id ON core.usuario_rol
  FOR EACH ROW EXECUTE FUNCTION core.tg_usuario_rol_a_agencia();

-- Usuarios ya existentes: su rol actual en la agencia principal.
INSERT INTO core.usuario_agencia (usuario_id, agencia_id, rol_id, principal)
SELECT ur.usuario_id, a.id, ur.rol_id, true
  FROM core.usuario_rol ur CROSS JOIN core.agencia a
 WHERE a.principal
   AND NOT EXISTS (SELECT 1 FROM core.usuario_agencia x WHERE x.usuario_id = ur.usuario_id)
ON CONFLICT DO NOTHING;

-- La sesión recuerda en qué agencia se está trabajando (al renovar no cambia de agencia).
ALTER TABLE core.refresh_token ADD COLUMN IF NOT EXISTS agencia_id uuid REFERENCES core.agencia(id) ON DELETE SET NULL;

-- ------------------------------------------------------------ permisos nuevos
INSERT INTO core.permiso (id, grupo, descripcion) VALUES
  ('empresas.gestionar', 'Seguridad', 'Crear empresas (cada una con su propia base de datos), editarlas y suspenderlas. Solo desde la empresa principal'),
  ('agencias.gestionar', 'Seguridad', 'Crear y editar agencias, sus datos SUNAT y sus almacenes'),
  ('agencias.consolidado', 'Gerencia', 'Ver reportes consolidados de todas las agencias (sin esto, solo la agencia activa)')
ON CONFLICT (id) DO UPDATE SET grupo = EXCLUDED.grupo, descripcion = EXCLUDED.descripcion;

-- ------------------------------------------------------- roles de Dermofarm (PDF §9)
-- Se reutilizan los identificadores que el motor ya conoce (VENDEDOR, PRODUCCION) con su
-- nombre de farmacia, y se agregan Químico Farmacéutico y Contador.
INSERT INTO core.rol (id, nombre, corto, descripcion, perfil, icono, inicio, orden) VALUES
  ('QF', 'Químico Farmacéutico', 'Q.F.', 'Fórmulas, producción, verificación de calidad y firma de preparaciones', 'web', 'shield', '/panel', 3),
  ('CONTADOR', 'Contador', 'Contabilidad', 'Comprobantes, caja, conciliación y reportes contables (solo lectura en operación)', 'web', 'chart', '/panel', 7)
ON CONFLICT (id) DO UPDATE SET nombre = EXCLUDED.nombre, corto = EXCLUDED.corto, descripcion = EXCLUDED.descripcion;

UPDATE core.rol SET nombre = 'Administrador', corto = 'Administración', descripcion = 'Empresas, agencias, usuarios, maestros y configuración', orden = 1 WHERE id = 'ADMINISTRADOR';
UPDATE core.rol SET nombre = 'Gerente', corto = 'Gerencia', descripcion = 'Dashboards, reportes y aprobaciones; consolidado de agencias', orden = 2 WHERE id = 'GERENTE';
UPDATE core.rol SET nombre = 'Preparador', corto = 'Preparación', descripcion = 'Prepara las órdenes de producción y registra el consumo real (sin costos)', icono = 'flask', orden = 4 WHERE id = 'PRODUCCION';
UPDATE core.rol SET nombre = 'Cajero / Vendedor', corto = 'Caja y ventas', descripcion = 'Atención, punto de venta, cobros y caja de su agencia', perfil = 'web', icono = 'wallet', orden = 5 WHERE id = 'VENDEDOR';
UPDATE core.rol SET nombre = 'Almacén', corto = 'Almacén', descripcion = 'Stock, lotes, vencimientos, compras e ingreso de mercadería', perfil = 'web', orden = 6 WHERE id = 'ALMACEN';
UPDATE core.rol SET orden = 0 WHERE id = 'SUPERADMIN';
UPDATE core.rol SET orden = 9 WHERE id = 'SOPORTE';
UPDATE core.rol SET orden = 10 WHERE id = 'CLIENTE';

-- Roles propios de la panadería: se retiran si nadie los usa.
DELETE FROM core.rol r WHERE r.id IN ('DESPACHO', 'COMPRAS')
  AND NOT EXISTS (SELECT 1 FROM core.usuario_rol ur WHERE ur.rol_id = r.id)
  AND NOT EXISTS (SELECT 1 FROM core.usuario_agencia ua WHERE ua.rol_id = r.id);

-- Permisos de cada rol: se reescriben completos para que la matriz sea exactamente la de Dermofarm.
CREATE TEMP TABLE x_matriz (rol_id text, permiso_id text) ON COMMIT DROP;
INSERT INTO x_matriz (rol_id, permiso_id)
SELECT r, p FROM (VALUES
  ('ADMINISTRADOR', ARRAY['panel.ver','dashboard.ver','costos.ver','maestros.ver','maestros.editar','recetas.ver','recetas.editar',
    'inventario.ver','inventario.mover','produccion.ver','produccion.planificar','pedidos.ver','pedidos.ver_todos','pedidos.gestionar',
    'ventas.registrar','ventas.stock','ventas.anular','cobranza.ver','cobranza.registrar','cobranza.anular','clientes.ver','clientes.gestionar',
    'reportes.ver','usuarios.gestionar','usuarios.ver','roles.gestionar','parametros.gestionar','config.gestionar','auditoria.ver',
    'catalogo.ver','descuentos.aprobar','proveedores.gestionar','compras.registrar','compras.ver','compras.verificar','compras.autorizar',
    'compras.anular','insumos.gestionar','compras.pagar','deudas.ver','caja.abrir','caja.grande.ver','caja.grande.gestionar',
    'gastos.registrar','conteo.aprobar','reclamos.ver','reclamos.gestionar','comprobantes.subir','requisiciones.atender',
    'alertas.stock','alertas.ventas','empresas.gestionar','agencias.gestionar','agencias.consolidado']),
  ('GERENTE', ARRAY['panel.ver','dashboard.ver','costos.ver','maestros.ver','recetas.ver','inventario.ver','produccion.ver',
    'pedidos.ver','pedidos.ver_todos','cobranza.ver','clientes.ver','reportes.ver','usuarios.ver','auditoria.ver','catalogo.ver',
    'ventas.anular','cobranza.anular','descuentos.aprobar','conteo.aprobar','compras.ver','compras.autorizar','deudas.ver',
    'caja.grande.ver','reclamos.ver','alertas.stock','alertas.ventas','agencias.consolidado']),
  ('QF', ARRAY['panel.ver','maestros.ver','recetas.ver','recetas.editar','inventario.ver','produccion.ver','produccion.ejecutar',
    'produccion.planificar','pedidos.ver','pedidos.ver_todos','clientes.ver','catalogo.ver','reportes.ver','alertas.stock',
    'requisiciones.atender','compras.ver']),
  ('PRODUCCION', ARRAY['panel.ver','recetas.ver','produccion.ver','produccion.ejecutar','inventario.ver','catalogo.ver']),
  ('VENDEDOR', ARRAY['panel.ver','catalogo.ver','pedidos.ver','pedidos.ver_todos','pedidos.crear','pedidos.gestionar',
    'ventas.registrar','ventas.stock','cobranza.ver','cobranza.registrar','clientes.ver','clientes.gestionar','inventario.ver',
    'caja.abrir','gastos.registrar','reclamos.ver','reclamos.gestionar','comprobantes.subir']),
  ('ALMACEN', ARRAY['panel.ver','maestros.ver','inventario.ver','inventario.mover','recetas.ver','catalogo.ver','produccion.ver',
    'requisiciones.atender','compras.registrar','compras.ver','compras.verificar','insumos.gestionar','proveedores.gestionar',
    'reportes.ver','alertas.stock']),
  ('CONTADOR', ARRAY['panel.ver','dashboard.ver','costos.ver','maestros.ver','inventario.ver','reportes.ver','compras.ver',
    'deudas.ver','compras.pagar','cobranza.ver','clientes.ver','caja.grande.ver','auditoria.ver','agencias.consolidado'])
) AS m(r, ps), unnest(ps) AS p;

DELETE FROM core.rol_permiso WHERE rol_id IN (SELECT DISTINCT rol_id FROM x_matriz);
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT x.rol_id, x.permiso_id FROM x_matriz x
  JOIN core.rol r ON r.id = x.rol_id JOIN core.permiso p ON p.id = x.permiso_id
ON CONFLICT DO NOTHING;
-- El Superadministrador conserva todo, incluido lo nuevo.
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT 'SUPERADMIN', id FROM core.permiso WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = 'SUPERADMIN')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------- menú de Dermofarm
-- Fuera lo que solo tiene sentido en una panadería (las rutas siguen protegidas por permiso).
DELETE FROM core.navegacion WHERE id IN ('n-hoja-produccion','n-despacho','n-promociones','n-avisos-clientes',
  'n-pagos-costos','n-analisis-precios','n-periodos','n-punto-equilibrio','n-cif','n-listas-precio');

INSERT INTO core.navegacion (id, grupo, etiqueta, ruta, icono, permiso_id, orden, grupo_orden) VALUES
  ('n-empresas', 'Configuración y Seguridad', 'Empresas', '/sistema/empresas', 'building', 'empresas.gestionar', 1, 7),
  ('n-agencias', 'Configuración y Seguridad', 'Agencias', '/sistema/agencias', 'store', 'agencias.gestionar', 2, 7)
ON CONFLICT (id) DO NOTHING;

UPDATE core.navegacion n SET grupo = v.grupo, etiqueta = v.etiqueta, icono = v.icono, orden = v.orden, grupo_orden = v.grupo_orden
FROM (VALUES
  ('n-panel',          '',                          'Inicio',                 'home',      1, 1),
  ('n-pedidos',        'Ventas y Caja',             'Notas de pedido',        'clipboard', 1, 2),
  ('n-catalogo',       'Ventas y Caja',             'Catálogo',               'tag',       2, 2),
  ('n-caja',           'Ventas y Caja',             'Caja',                   'wallet',    3, 2),
  ('n-cobranza',       'Ventas y Caja',             'Cuentas por cobrar',     'wallet',    4, 2),
  ('n-aprobaciones',   'Ventas y Caja',             'Aprobaciones',           'check',     5, 2),
  ('n-reclamos',       'Ventas y Caja',             'Libro de reclamaciones', 'bell',      6, 2),
  ('n-produccion',     'Producción',                'Órdenes de producción',  'flask',     1, 3),
  ('n-recetas',        'Producción',                'Fórmulas maestras',      'recipe',    2, 3),
  ('n-requisiciones',  'Producción',                'Requisiciones',          'clipboard', 3, 3),
  ('n-almacen',        'Inventario y Compras',      'Stock',                  'box',       1, 4),
  ('n-kardex',         'Inventario y Compras',      'Kárdex',                 'ledger',    2, 4),
  ('n-vencidos',       'Inventario y Compras',      'Lotes por vencer',       'box',       3, 4),
  ('n-compras',        'Inventario y Compras',      'Compras',                'sack',      4, 4),
  ('n-conteos',        'Inventario y Compras',      'Inventario físico',      'clipboard', 5, 4),
  ('n-deudas',         'Inventario y Compras',      'Cuentas por pagar',      'wallet',    6, 4),
  ('n-caja-grande',    'Finanzas',                  'Cuentas y bancos',       'wallet',    1, 5),
  ('n-gastos',         'Finanzas',                  'Gastos',                 'wallet',    2, 5),
  ('n-dashboard',      'Gerencia y Reportes',       'Dashboard gerencial',    'chart',     1, 6),
  ('n-reportes',       'Gerencia y Reportes',       'Centro de reportes',     'report',    2, 6),
  ('n-productos',      'Maestros',                  'Productos',              'tag',       1, 7),
  ('n-insumos',        'Maestros',                  'Insumos',                'flask',     2, 7),
  ('n-categorias',     'Maestros',                  'Categorías',             'clipboard', 3, 7),
  ('n-clientes',       'Maestros',                  'Clientes',               'user',      4, 7),
  ('n-proveedores',    'Maestros',                  'Proveedores',            'truck',     5, 7),
  ('n-almacenes',      'Maestros',                  'Almacenes',              'box',       6, 7),
  ('n-catalogos',      'Maestros',                  'Tablas auxiliares',      'clipboard', 7, 7),
  ('n-empresas',       'Configuración y Seguridad', 'Empresas',               'building',  1, 8),
  ('n-agencias',       'Configuración y Seguridad', 'Agencias',               'store',     2, 8),
  ('n-usuarios',       'Configuración y Seguridad', 'Usuarios',               'shield',    3, 8),
  ('n-roles',          'Configuración y Seguridad', 'Roles y permisos',       'shield',    4, 8),
  ('n-parametros',     'Configuración y Seguridad', 'Parámetros',             'settings',  5, 8),
  ('n-config',         'Configuración y Seguridad', 'Configuración',          'settings',  6, 8),
  ('n-auditoria',      'Configuración y Seguridad', 'Auditoría',              'ledger',    7, 8)
) AS v(id, grupo, etiqueta, icono, orden, grupo_orden)
WHERE n.id = v.id;

-- --------------------------------------------------------------- marca Dermofarm
UPDATE core.configuracion
   SET valor = valor || '{"nombreApp": "Dermofarm", "colorPrimario": "#185991", "colorAcento": "#2E86C1"}'::jsonb
 WHERE clave = 'marca';
UPDATE core.negocio SET nombre = 'Dermofarm', claim = 'Soluciones en Dermatología' WHERE id = 1 AND nombre = 'Dermofarm';
