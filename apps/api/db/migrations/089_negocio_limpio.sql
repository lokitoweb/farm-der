-- 089 · Datos del negocio limpios: la migración 006 traía la dirección, el teléfono, el correo y el
-- representante del proyecto anterior. Se vacían (solo si siguen siendo esos) para que cada empresa
-- registre los suyos en Configuración → Marca y en Empresas.
UPDATE core.negocio
   SET ruc = '', direccion = '', telefono = '', whatsapp = '', email = '', representante = '',
       claim = 'Soluciones en Dermatología', actualizado_en = now()
 WHERE id = 1 AND representante = 'Oscar Quilcate Rosell';

UPDATE core.configuracion SET valor = valor || '{"correoSoporte": ""}'::jsonb
 WHERE clave = 'legal' AND valor->>'correoSoporte' = 'contacto@dermofarm.pe';

-- El registro de la empresa principal tomó ese RUC al instalarse: queda uno provisional hasta que se registre el real.
UPDATE core.empresa SET ruc = '20000000001', actualizado_en = now() WHERE matriz AND ruc = '20481234567';
