-- 108 · El administrador puede dar la casilla de firmar a cualquier rol (nadie reparte un permiso que no tiene).
-- Firme quien firme, la etiqueta lleva al químico responsable (parámetro etiqueta_qf_responsable); quién firmó queda en la preparación.
INSERT INTO core.rol_permiso (rol_id, permiso_id)
  SELECT id, 'produccion.verificar' FROM core.rol WHERE id = 'ADMINISTRADOR'
ON CONFLICT DO NOTHING;
UPDATE core.permiso SET descripcion = 'Firmar preparaciones con control de calidad y su propia clave (obligatorio en producción anticipada). La etiqueta sale con el químico responsable'
 WHERE id = 'produccion.verificar';
UPDATE core.parametro SET descripcion = 'Químico responsable que sale en todas las etiquetas, firme quien firme. Vacío = el nombre de quien firmó'
 WHERE clave = 'etiqueta_qf_responsable';
