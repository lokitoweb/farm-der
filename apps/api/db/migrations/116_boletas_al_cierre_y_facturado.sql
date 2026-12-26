-- 116 · Boletas que esperan el cierre de caja para ir a SUNAT, y control de lo facturado en el mes con tope y alerta.
-- retenido: la boleta ya tiene número pero todavía no se envía. Si se anula así, a SUNAT se le informa solo su baja
-- (RS 097-2012, art. 14.2: también se da de baja la boleta que no se había informado, hasta 7 días después de generarla).
ALTER TABLE core.comprobante ADD COLUMN retenido boolean NOT NULL DEFAULT false;
CREATE INDEX ix_comprobante_retenido ON core.comprobante (creado_en) WHERE retenido;
CREATE INDEX ix_comprobante_facturado ON core.comprobante (fecha_emision) WHERE codigo_sunat IS NOT NULL;

INSERT INTO core.parametro (clave, valor, tipo, descripcion) VALUES
  ('facturacion_tope_mensual', '0', 'numero', 'Tope de facturación al mes (S/), sumando boletas y facturas de todas las agencias. 0 = sin tope. Confírmalo con tu contador'),
  ('facturacion_alerta', '0.80', 'porcentaje', 'Avisar cuando lo facturado del mes llegue a este porcentaje del tope')
ON CONFLICT (clave) DO NOTHING;

INSERT INTO core.permiso (id, grupo, descripcion)
VALUES ('facturado.ver', 'Facturación', 'Ver lo facturado del mes frente al tope y recibir la alerta') ON CONFLICT (id) DO NOTHING;
INSERT INTO core.rol_permiso (rol_id, permiso_id)
  SELECT id, 'facturado.ver' FROM core.rol WHERE id IN ('SUPERADMIN','ADMINISTRADOR','GERENTE','CONTADOR') ON CONFLICT DO NOTHING;

-- Avisos de facturación que ya salieron: cada clave avisa una sola vez.
CREATE TABLE core.aviso_facturacion (clave text PRIMARY KEY, enviado_en timestamptz NOT NULL DEFAULT now());
