-- Respuestas del ingeniero (26/12/2026): canje de comprobantes que SUNAT ya no acepta, régimen con sus topes, firmas de la liquidación y RUC del proveedor.
INSERT INTO core.parametro (clave, valor, tipo, descripcion) VALUES
  ('canje_comprobantes', 'true', 'booleano', 'Permitir canjear una boleta o factura rechazada, o que venció sin llegar a SUNAT, por una nueva'),
  ('canje_plazo_factura_dias', '3', 'numero', 'Días que SUNAT da para enviar una factura, contados desde el siguiente a su emisión'),
  ('canje_plazo_boleta_dias', '7', 'numero', 'Días que SUNAT da para enviar una boleta, contados desde el siguiente a su emisión'),
  ('facturacion_regimen', 'SIN_DEFINIR', 'texto', 'Régimen tributario: SIN_DEFINIR, NRUS, RER, RMT o GENERAL. Se elige en Comprobantes → Régimen y tope'),
  ('facturacion_tope_anual', '0', 'numero', 'Tope de ingresos al año (S/), sin IGV. 0 = sin tope'),
  ('liquidacion_firmas', 'Vendedor encargado de caja, Supervisor', 'texto', 'Quiénes firman la liquidación de turno, separados por comas (de 1 a 4). El primero es quien cierra la caja'),
  ('proveedor_ruc_obligatorio', 'true', 'booleano', 'Exigir el RUC al registrar un proveedor. Los que ya están sin RUC se pueden seguir usando')
ON CONFLICT (clave) DO NOTHING;

INSERT INTO core.permiso (id, grupo, descripcion)
VALUES ('comprobantes.canjear', 'Facturación', 'Canjear por uno nuevo un comprobante rechazado o vencido sin llegar a SUNAT') ON CONFLICT (id) DO NOTHING;
INSERT INTO core.rol_permiso (rol_id, permiso_id) SELECT id, 'comprobantes.canjear' FROM core.rol WHERE id IN ('SUPERADMIN','ADMINISTRADOR') ON CONFLICT DO NOTHING;
