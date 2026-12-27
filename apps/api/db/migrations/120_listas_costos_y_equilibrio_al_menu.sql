-- Revisión de pantallas heredadas (26/12/2026): estas tres sí se cruzan con el sistema actual y no tenían entrada en el menú.
-- · Listas de precios: Clientes deja elegir una lista; ahora Punto de venta y Cotizaciones cobran con ella.
-- · Costos fijos: de aquí sale el punto de equilibrio del Dashboard gerencial.
-- · Punto de equilibrio por producto: usa los Gastos y las ventas.
INSERT INTO core.navegacion (id, grupo, etiqueta, ruta, icono, permiso_id, orden, grupo_orden)
SELECT v.id, v.grupo, v.etiqueta, v.ruta, v.icono, v.permiso, v.orden, g.grupo_orden
  FROM (VALUES ('n-listas-precio', 'Maestros', 'Listas de precios', '/maestros/listas-precio', 'tag', 'maestros.editar', 10),
               ('n-cif', 'Finanzas', 'Costos fijos', '/maestros/cif', 'wallet', 'maestros.editar', 3),
               ('n-punto-equilibrio', 'Gerencia y Reportes', 'Punto de equilibrio', '/gerencia/punto-equilibrio', 'chart', 'costos.ver', 3)
       ) AS v(id, grupo, etiqueta, ruta, icono, permiso, orden)
  JOIN (SELECT grupo, max(grupo_orden) AS grupo_orden FROM core.navegacion GROUP BY grupo) g ON g.grupo = v.grupo
ON CONFLICT (id) DO NOTHING;

-- Pantallas heredadas que se retiraron de la web (no se cruzaban con nada o repetían una actual). Sus tablas y datos se conservan.
DELETE FROM core.navegacion WHERE ruta IN ('/produccion', '/produccion/hoja', '/maestros/recetas', '/almacen/requisiciones',
  '/compras/pagos-costos', '/caja', '/gerencia/periodos', '/gerencia/analisis-precios');
