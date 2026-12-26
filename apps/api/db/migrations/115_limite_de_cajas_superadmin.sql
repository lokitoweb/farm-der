-- 115 · El máximo de cajas por agencia (empieza en 3) lo cambia solo el Superadministrador; él puede dar la casilla a otro rol.
INSERT INTO core.permiso (id, grupo, descripcion)
VALUES ('cajas.limite', 'Seguridad', 'Cambiar cuántas cajas puede tener cada agencia')
ON CONFLICT (id) DO NOTHING;
INSERT INTO core.rol_permiso (rol_id, permiso_id) SELECT id, 'cajas.limite' FROM core.rol WHERE id = 'SUPERADMIN' ON CONFLICT DO NOTHING;
UPDATE core.parametro SET descripcion = 'Máximo de cajas activas por agencia (1 a 50). Cada caja nueva nace con su propia serie. Lo cambia quien tenga el permiso cajas.limite'
 WHERE clave = 'cajas_por_agencia';
-- Empresa sin ningún usuario Superadministrador: lo maneja su Administrador (si no, nadie podría cambiarlo).
INSERT INTO core.rol_permiso (rol_id, permiso_id)
  SELECT 'ADMINISTRADOR', 'cajas.limite' WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = 'ADMINISTRADOR')
     AND NOT EXISTS (SELECT 1 FROM core.usuario_agencia ua JOIN core.usuario u ON u.id = ua.usuario_id AND u.eliminado_en IS NULL WHERE ua.rol_id = 'SUPERADMIN')
ON CONFLICT DO NOTHING;
