-- 088 · Un almacén creado sin indicar agencia pertenece a la agencia principal.
-- Las pantallas de almacenes existentes no envían agencia: así siguen funcionando y nunca queda un almacén huérfano.
CREATE OR REPLACE FUNCTION core.agencia_principal() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT id FROM core.agencia WHERE principal $$;

ALTER TABLE core.almacen ALTER COLUMN agencia_id SET DEFAULT core.agencia_principal();
