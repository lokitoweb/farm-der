-- Un solo contador por serie de comprobante.
-- La serie B001/F001 tenía dos contadores: core.serie_comprobante (ventas de pedidos) y core.serie_agencia (punto de venta).
-- En una base nueva los dos empezaban en 1 y emitían el mismo número dos veces (SUNAT lo rechaza; la venta fallaba con 409).
-- Desde ahora boleta y factura salen solo de core.serie_agencia; aquí cada contador sigue después del número más alto ya emitido.
UPDATE core.serie_agencia sa SET correlativo = m.mx
FROM (
  SELECT serie, max(n) AS mx FROM (
    SELECT serie, correlativo AS n FROM core.venta WHERE serie IS NOT NULL AND correlativo IS NOT NULL
    UNION ALL
    SELECT serie, numero FROM core.comprobante
  ) u GROUP BY serie
) m
WHERE m.serie = sa.serie AND m.mx > sa.correlativo;

-- Las filas BOLETA/FACTURA del contador viejo ya no numeran nada: quedan inactivas para que nadie las tome por vigentes.
UPDATE core.serie_comprobante SET activo = false WHERE tipo IN ('BOLETA', 'FACTURA') AND activo;
