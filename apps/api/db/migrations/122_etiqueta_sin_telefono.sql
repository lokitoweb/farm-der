-- Pedido del ingeniero (29/12/2026): el teléfono del paciente no va en la etiqueta. Se puede volver a mostrar desde Parámetros.
UPDATE core.parametro SET valor = 'false' WHERE clave = 'etiqueta_mostrar_telefono';
