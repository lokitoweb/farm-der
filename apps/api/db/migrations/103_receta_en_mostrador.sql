-- =====================================================================
--  103 · La receta dentro del punto de venta (conversación con el ingeniero, dic-2026)
--
--  - Paciente menor de edad: apoderado (quién lo trae). También sirve para encontrar su historial.
--  - Precio en letras de la etiqueta («ABJ»): clave de 10 letras para los dígitos 1 2 3 4 5 6 7 8 9 0.
--    Por defecto A=1 … I=9, J=0 (las letras de la muestra); por confirmar con el cliente. Vacía = no se imprime.
--  - Firma del Q.F.: activada, la receta se registra y se cobra, pero la etiqueta y la entrega esperan la firma
--    (RF-21 y flujo A del informe). Desactivada, la receta queda lista al registrarla.
--  - Menú: «Nueva atención» pasa al punto de venta; «Catálogo» era la tienda del sistema anterior.
-- =====================================================================
ALTER TABLE core.paciente ADD COLUMN IF NOT EXISTS apoderado_nombre text NOT NULL DEFAULT '';
ALTER TABLE core.paciente ADD COLUMN IF NOT EXISTS apoderado_doc text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS ix_paciente_apoderado_doc ON core.paciente (apoderado_doc) WHERE apoderado_doc <> '';

INSERT INTO core.parametro (clave, valor, tipo, descripcion) VALUES
  ('etiqueta_clave_precio', 'ABCDEFGHIJ', 'texto', 'Precio en letras de la etiqueta: 10 letras distintas para los dígitos 1 2 3 4 5 6 7 8 9 0. Con ABCDEFGHIJ, S/ 20 sale «BJ». Vacío = no se imprime'),
  ('preparacion_exige_firma_qf', 'true', 'booleano', 'La receta se puede cobrar al registrarla, pero su etiqueta y entrega esperan la firma del Q.F. «false» = queda lista sin firma'),
  ('etiqueta_qf_responsable', '', 'texto', 'Químico farmacéutico que sale en la etiqueta cuando la preparación no lleva firma (nombre y CQFP)')
ON CONFLICT (clave) DO NOTHING;
-- La muestra del cliente lleva el teléfono del paciente (se puede volver a ocultar en Parámetros).
UPDATE core.parametro SET valor = 'true' WHERE clave = 'etiqueta_mostrar_telefono';

-- Lista sin firma: solo cuando el parámetro lo permitió (queda marcado en el checklist).
ALTER TABLE core.orden_preparacion DROP CONSTRAINT IF EXISTS orden_preparacion_check1;
ALTER TABLE core.orden_preparacion ADD CONSTRAINT orden_preparacion_check1 CHECK (
  estado NOT IN ('VERIFICADA', 'ENTREGADA') OR (verificado_en IS NOT NULL AND (qf_id IS NOT NULL OR checklist ? 'sinFirma')));

CREATE INDEX IF NOT EXISTS ix_preparacion_paciente ON core.orden_preparacion (paciente_id, creado_en DESC) WHERE paciente_id IS NOT NULL;

DELETE FROM core.navegacion WHERE id IN ('n-atencion', 'n-catalogo');
