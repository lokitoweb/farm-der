-- Plantillas de los correos (recuperación y aviso de cambio de contraseña). Vacío = textos originales, que viven en src/correo.ts.
INSERT INTO core.configuracion (clave, valor) VALUES ('plantillas', '{}') ON CONFLICT (clave) DO NOTHING;
CREATE INDEX IF NOT EXISTS ix_audit_accion_fecha ON audit.evento (accion, ocurrido_en DESC);
