-- Fase 6 · Correcciones de la revisión de seguridad de ventas y gestión.
-- Envío a SUNAT con «candado»: un comprobante lo envía un solo proceso a la vez (POS, reenvío o tarea de reintentos).
ALTER TABLE core.comprobante ADD COLUMN IF NOT EXISTS enviando_hasta timestamptz;
-- Quién editó por última vez una regla de incentivo: no puede aprobar los incentivos que salen de ella.
ALTER TABLE core.incentivo_regla ADD COLUMN IF NOT EXISTS actualizado_por uuid REFERENCES core.usuario(id);
-- El Gerente anula ventas del POS: la devolución del dinero sale de su propio turno de caja.
INSERT INTO core.rol_permiso (rol_id, permiso_id)
SELECT 'GERENTE', 'caja.turno' WHERE EXISTS (SELECT 1 FROM core.rol WHERE id = 'GERENTE') AND EXISTS (SELECT 1 FROM core.permiso WHERE id = 'caja.turno')
ON CONFLICT DO NOTHING;

-- Ventas sin agencia (pantallas heredadas de ventas y pedidos): pertenecen a la agencia principal. Así el
-- filtro por agencia de los reportes las incluye y nadie sin consolidado ve ventas «sin sede».
CREATE OR REPLACE FUNCTION core.venta_agencia_defecto() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.agencia_id IS NULL THEN
    NEW.agencia_id := (SELECT id FROM core.agencia WHERE principal ORDER BY creado_en LIMIT 1);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS tg_venta_agencia_defecto ON core.venta;
CREATE TRIGGER tg_venta_agencia_defecto BEFORE INSERT ON core.venta FOR EACH ROW EXECUTE FUNCTION core.venta_agencia_defecto();
UPDATE core.venta SET agencia_id = (SELECT id FROM core.agencia WHERE principal ORDER BY creado_en LIMIT 1) WHERE agencia_id IS NULL;
