-- Lo último del sistema anterior (panadería) que quedaba a la vista: tipos de insumo y textos.
-- Los tipos se quitan solo si ningún insumo los usa; en ese caso quedan con un nombre propio de la farmacia.
DELETE FROM core.tipo_insumo t WHERE t.codigo IN ('HARINA','LEVADURA','HUEVO','LACTEO','RELLENO','AZUCAR')
  AND NOT EXISTS (SELECT 1 FROM core.insumo i WHERE i.tipo = t.codigo);
UPDATE core.tipo_insumo SET nombre = CASE codigo WHEN 'HARINA' THEN 'Base sólida' WHEN 'LEVADURA' THEN 'Activo auxiliar' WHEN 'HUEVO' THEN 'Emulsionante'
  WHEN 'LACTEO' THEN 'Emoliente' WHEN 'RELLENO' THEN 'Excipiente de relleno' WHEN 'AZUCAR' THEN 'Edulcorante' WHEN 'GRASA' THEN 'Grasa / cera' END
 WHERE codigo IN ('HARINA','LEVADURA','HUEVO','LACTEO','RELLENO','AZUCAR','GRASA');
UPDATE core.permiso SET descripcion = 'Registrar ventas de stock: producto ya elaborado, con precio por producto, directo a despacho' WHERE id = 'ventas.stock';
UPDATE core.parametro SET descripcion = replace(replace(replace(descripcion, 'horas de horno', 'horas de equipo'), 'kg de masa', 'kg preparados'), 'El pan vencido', 'El producto vencido')
 WHERE descripcion ~* '\m(pan|horno|masa)\M';
