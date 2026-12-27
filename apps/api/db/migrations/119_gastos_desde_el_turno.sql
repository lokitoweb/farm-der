-- Gastos (26/12/2026): «Caja por turno» reemplazó a Caja chica en el menú (095), pero el gasto seguía exigiendo una caja chica
-- que ya no se podía abrir. Ahora sale del turno abierto; las cajas chicas que existan siguen igual.
ALTER TABLE core.pago_costo ADD COLUMN IF NOT EXISTS turno_id uuid REFERENCES core.turno_caja(id);
ALTER TABLE core.pago_costo DROP CONSTRAINT IF EXISTS pago_costo_caja_check;
ALTER TABLE core.pago_costo ADD CONSTRAINT pago_costo_caja_check CHECK (caja IN ('CHICA', 'GRANDE', 'TURNO'));
ALTER TABLE core.pago_costo DROP CONSTRAINT IF EXISTS ck_pago_costo_turno;
ALTER TABLE core.pago_costo ADD CONSTRAINT ck_pago_costo_turno CHECK ((caja = 'TURNO') = (turno_id IS NOT NULL));
UPDATE core.permiso SET descripcion = 'Registrar gastos de su caja (menú, movilidad, útiles…)' WHERE id = 'gastos.registrar';
