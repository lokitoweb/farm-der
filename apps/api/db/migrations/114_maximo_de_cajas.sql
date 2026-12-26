-- 114 · Máximo de cajas activas por agencia (indicación del cliente: 3). Se cambia en Parámetros, sin tocar el sistema.
INSERT INTO core.parametro (clave, valor, tipo, descripcion)
VALUES ('cajas_por_agencia', '3', 'numero', 'Máximo de cajas activas por agencia (1 a 20). Cada caja nueva nace con su propia serie')
ON CONFLICT (clave) DO NOTHING;
