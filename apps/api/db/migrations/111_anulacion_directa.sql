-- 111 · Anular con la caja de la venta todavía abierta no emite nota de crédito: el comprobante queda ANULADO y,
-- si era electrónico, se comunica su baja a SUNAT. Cerrada la caja, se anula con nota de crédito como hasta ahora.
ALTER TABLE core.comprobante
  ADD COLUMN IF NOT EXISTS baja_estado text NOT NULL DEFAULT 'NO_APLICA' CHECK (baja_estado IN ('NO_APLICA','PENDIENTE','ACEPTADO','RECHAZADO')),
  ADD COLUMN IF NOT EXISTS baja_ticket text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS baja_mensaje text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS ix_comprobante_baja_pendiente ON core.comprobante (proximo_intento) WHERE baja_estado = 'PENDIENTE';
