-- Lo técnico del sistema queda solo para el Superadministrador (pedido del dueño, 28/12/2026): Configuración, Roles y permisos,
-- Empresas y el límite de cajas. El Administrador conserva usuarios, agencias, maestros, parámetros, auditoría y toda la operación.
-- Solo donde ya hay un Superadministrador activo: en una empresa nueva el primer usuario es Administrador y nadie más podría configurarla.
DELETE FROM core.rol_permiso
 WHERE rol_id = 'ADMINISTRADOR' AND permiso_id IN ('config.gestionar', 'roles.gestionar', 'empresas.gestionar', 'cajas.limite')
   AND EXISTS (SELECT 1 FROM core.usuario u JOIN core.usuario_agencia ua ON ua.usuario_id = u.id
                WHERE ua.rol_id = 'SUPERADMIN' AND u.estado = 'ACTIVO');
UPDATE core.rol SET descripcion = 'Usuarios, agencias, maestros, parámetros y operación' WHERE id = 'ADMINISTRADOR';
