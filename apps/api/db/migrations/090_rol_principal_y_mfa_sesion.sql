-- 090 · Corrige la sincronía usuario_rol → usuario_agencia y marca las sesiones que pasaron el segundo factor.
--
-- Un usuario puede tener varias filas en usuario_rol (heredado). El rol que manda es el de MAYOR rango
-- (menor core.rol.orden), igual que rolDeUsuario() en el API. El trigger de la 087 copiaba el último
-- insertado a la agencia principal; ahora copia el de mayor rango y también reacciona al borrar.
CREATE OR REPLACE FUNCTION core.tg_usuario_rol_a_agencia() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  u uuid := coalesce(NEW.usuario_id, OLD.usuario_id);
  top text;
BEGIN
  SELECT ur.rol_id INTO top FROM core.usuario_rol ur JOIN core.rol r ON r.id = ur.rol_id
   WHERE ur.usuario_id = u ORDER BY r.orden, r.id LIMIT 1;
  IF top IS NULL THEN RETURN NULL; END IF;  -- sin rol (se está reasignando): no se toca la agencia
  UPDATE core.usuario_agencia SET rol_id = top WHERE usuario_id = u AND principal AND rol_id <> top;
  IF NOT EXISTS (SELECT 1 FROM core.usuario_agencia WHERE usuario_id = u) THEN
    INSERT INTO core.usuario_agencia (usuario_id, agencia_id, rol_id, principal)
    SELECT u, a.id, top, true FROM core.agencia a WHERE a.principal;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS tg_usuario_rol_a_agencia ON core.usuario_rol;
CREATE TRIGGER tg_usuario_rol_a_agencia AFTER INSERT OR UPDATE OR DELETE ON core.usuario_rol
  FOR EACH ROW EXECUTE FUNCTION core.tg_usuario_rol_a_agencia();

-- Repara a quien quedó con el rol equivocado en su agencia principal.
UPDATE core.usuario_agencia ua SET rol_id = t.rol_id
  FROM (SELECT DISTINCT ON (ur.usuario_id) ur.usuario_id, ur.rol_id
          FROM core.usuario_rol ur JOIN core.rol r ON r.id = ur.rol_id ORDER BY ur.usuario_id, r.orden, r.id) t
 WHERE ua.usuario_id = t.usuario_id AND ua.principal AND ua.rol_id <> t.rol_id;

-- La sesión recuerda si se abrió con segundo factor: cambiar de agencia o renovar hacia un rol que
-- lo exige pide volver a ingresar si la sesión no lo pasó.
ALTER TABLE core.refresh_token ADD COLUMN IF NOT EXISTS mfa boolean NOT NULL DEFAULT false;
