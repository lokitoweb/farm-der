-- 109 · Cada comprobante guarda la tasa de IGV con que se emitió: si el parámetro cambia, reimprimir, reenviar a SUNAT
-- o anular un comprobante anterior sigue usando la suya. Los que ya existen se emitieron con 18 %.
ALTER TABLE core.comprobante ADD COLUMN IF NOT EXISTS igv_tasa numeric(6,4) NOT NULL DEFAULT 0.18 CHECK (igv_tasa BETWEEN 0 AND 1);
UPDATE core.parametro SET descripcion = 'Tasa de IGV de las ventas nuevas. Los precios ya la incluyen; qué producto está gravado, exonerado o inafecto se elige en su ficha'
 WHERE clave = 'igv';
