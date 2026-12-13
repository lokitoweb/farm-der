-- Fase 6 · Menú de la migración de datos (cada importación exige el permiso de su alta manual).
INSERT INTO core.navegacion (id, grupo, etiqueta, ruta, icono, permiso_id, orden, grupo_orden)
SELECT 'n-migracion', 'Configuración y Seguridad', 'Migración de datos', '/sistema/migracion', 'download', 'maestros.editar', 90,
       coalesce((SELECT max(grupo_orden) FROM core.navegacion WHERE grupo = 'Configuración y Seguridad'), (SELECT max(grupo_orden) + 1 FROM core.navegacion), 0)
WHERE EXISTS (SELECT 1 FROM core.permiso WHERE id = 'maestros.editar')
ON CONFLICT (id) DO NOTHING;
