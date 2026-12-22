-- =====================================================================
--  106 · Aprobar recetas es un permiso del rol (pedido del ingeniero, 22-dic-2026)
--
--  El químico no siempre está y quien atiende no puede esperarlo. A quien tenga «Aprobar recetas» la receta que
--  registra en el punto de venta le queda aprobada y su etiqueta sale para imprimir; queda anotado quién la aprobó.
--  Quien no lo tenga la deja «por aprobar». Reemplaza al parámetro general preparacion_exige_firma_qf: un solo control, por rol.
--  La firma del Q.F. con su clave sigue existiendo (produccion.verificar) y es la única que libera producción anticipada.
-- =====================================================================
INSERT INTO core.permiso (id, grupo, descripcion) VALUES
  ('recetas_medicas.aprobar', 'Recetas médicas', 'Aprobar recetas del punto de venta sin la firma del Q.F.: la etiqueta se imprime al registrarla (queda anotado quién aprobó)')
ON CONFLICT (id) DO NOTHING;
INSERT INTO core.rol_permiso (rol_id, permiso_id)
  SELECT id, 'recetas_medicas.aprobar' FROM core.rol WHERE id IN ('SUPERADMIN', 'ADMINISTRADOR', 'VENDEDOR', 'QF')
ON CONFLICT DO NOTHING;
DELETE FROM core.parametro WHERE clave = 'preparacion_exige_firma_qf';
UPDATE core.permiso SET descripcion = 'Firmar una preparación como Químico Farmacéutico, con control de calidad y su clave (obligatorio en producción anticipada)' WHERE id = 'produccion.verificar';
