-- 112 · Los comprobantes enviados al ambiente de pruebas (o simulados) no tienen validez tributaria: quedan marcados y su
-- impresión lo dice. El modo simulado inventaba un «hash»; el valor resumen solo puede venir del XML firmado, así que se borra.
ALTER TABLE core.comprobante ADD COLUMN IF NOT EXISTS prueba boolean NOT NULL DEFAULT false;
UPDATE core.comprobante SET prueba = true WHERE codigo_sunat IS NOT NULL
   AND (sunat_mensaje LIKE '%SIMULADO%' OR NOT EXISTS (SELECT 1 FROM core.configuracion WHERE clave = 'facturacion' AND valor->>'ambiente' = 'PRODUCCION' AND valor->>'proveedor' <> 'SIMULADO'));
UPDATE core.comprobante SET hash = '' WHERE sunat_mensaje LIKE '%SIMULADO%';
