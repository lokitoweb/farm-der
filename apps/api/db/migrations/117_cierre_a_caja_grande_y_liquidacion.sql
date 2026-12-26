-- Informe de correcciones del 26/12/2026: el cierre de turno entra a Caja grande, liquidación para firmar y reapertura con motivo.

-- Un ingreso por medio de pago y por cierre. Lo demás (agencia, caja, cajero, hora) se lee del turno (origen_id).
ALTER TABLE core.movimiento_caja ADD COLUMN medio text REFERENCES core.medio_pago(codigo);
ALTER TABLE core.movimiento_caja DROP CONSTRAINT movimiento_caja_tipo_check;
ALTER TABLE core.movimiento_caja ADD CONSTRAINT movimiento_caja_tipo_check CHECK (tipo IN ('SALDO_INICIAL','AJUSTE','RENDICION','CIERRE_CAJA_CHICA',
  'FONDO_CAJA_CHICA','PAGO_COMPRA','PAGO_COSTO','DEPOSITO_SALIDA','DEPOSITO_ENTRADA','ANULACION_COBRO','CIERRE_TURNO'));
CREATE UNIQUE INDEX ux_movimiento_caja_cierre ON core.movimiento_caja (origen_id, medio) WHERE tipo = 'CIERRE_TURNO' AND estado = 'VIGENTE';

-- NULL en un turno cerrado = todavía no entró a Caja grande (los anteriores a esta versión o los que esperan una cuenta).
ALTER TABLE core.turno_caja ADD COLUMN en_caja_grande timestamptz, ADD COLUMN impresiones integer NOT NULL DEFAULT 0;
-- Efectivo que se lleva a la caja fuerte a mitad de turno: sale del cajón y entra a Caja grande con el cierre.
ALTER TABLE core.turno_movimiento ADD COLUMN a_caja_grande boolean NOT NULL DEFAULT false;
ALTER TABLE core.turno_movimiento ADD CONSTRAINT ck_turno_mov_retiro CHECK (NOT a_caja_grande OR tipo = 'EGRESO');

INSERT INTO core.permiso (id, grupo, descripcion)
VALUES ('caja.turnos.reabrir', 'Caja', 'Reabrir un turno ya cerrado, con motivo: su dinero sale de Caja grande hasta el nuevo cierre') ON CONFLICT (id) DO NOTHING;
INSERT INTO core.rol_permiso (rol_id, permiso_id) SELECT id, 'caja.turnos.reabrir' FROM core.rol WHERE id IN ('SUPERADMIN','ADMINISTRADOR') ON CONFLICT DO NOTHING;
-- Quien registra proveedores consulta su RUC en SUNAT.
INSERT INTO core.rol_permiso (rol_id, permiso_id) SELECT rol_id, 'consultas.documento' FROM core.rol_permiso WHERE permiso_id = 'proveedores.gestionar' ON CONFLICT DO NOTHING;
