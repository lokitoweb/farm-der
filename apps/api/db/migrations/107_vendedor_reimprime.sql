-- 107 · Quien atiende reimprime la etiqueta sin ayuda de nadie (pedido del ingeniero, 22-dic-2026). Cada reimpresión sigue auditada.
INSERT INTO core.rol_permiso (rol_id, permiso_id)
  SELECT id, 'etiquetas.reimprimir' FROM core.rol WHERE id = 'VENDEDOR'
ON CONFLICT DO NOTHING;
UPDATE core.permiso SET descripcion = 'Reimprimir la etiqueta de una preparación (queda auditado quién y cuándo)' WHERE id = 'etiquetas.reimprimir';
