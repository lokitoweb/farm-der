-- Textos de la pantalla de ingreso y crédito de quien desarrolla el sistema: se editan en Configuración (pedido del dueño, 29/12/2026).
INSERT INTO core.configuracion (clave, valor) VALUES
  ('ingreso', '{"titulo":"De la receta médica a la piel del paciente, con trazabilidad total.","bienvenida":"Bienvenido","subtitulo":"Ingresa a tu sistema de gestión farmacéutica.","mascota":true,
    "pasos":["Receta","Preparación","Q.F.","Etiqueta","Venta"],
    "beneficios":[{"titulo":"Fórmulas magistrales","texto":"Lotes, vencimientos y etiqueta"},{"titulo":"Multiempresa","texto":"Varias agencias, una plataforma"},{"titulo":"Seguro y auditado","texto":"Permisos por rol, bitácora inmutable"}]}'),
  ('desarrollador', '{"mostrar":true,"etiqueta":"Powered by","nombre":"ESOLUTIONSNET","url":"https://www.esolutionsnetperu.com","logoId":null,"enIngreso":true,"enMenu":true}')
ON CONFLICT (clave) DO NOTHING;
