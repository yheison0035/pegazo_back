-- Activa el COMPONENTE de reseñas para europeatvstore (nivel de tienda).
-- Reseñas con moderación (el dueño aprueba), invitados permitidos (más volumen),
-- sin exigir compra. Luego se ajusta desde superplatform → Tienda online →
-- Componentes si se quiere cambiar.

-- 1) Respaldo del valor actual (por si acaso).
DROP TABLE IF EXISTS _backup_storecomponents_20261208;
CREATE TABLE _backup_storecomponents_20261208 AS
SELECT id, domain, "storeComponents"
FROM "Company"
WHERE "domain" = 'europeatvstore.com';

-- 2) Fusiona (no pisa otros componentes futuros) la clave reviews.
UPDATE "Company"
SET "storeComponents" =
  COALESCE("storeComponents", '{}'::jsonb)
  || '{"reviews":{"enabled":true,"autoApprove":false,"requirePurchase":false,"allowGuest":true}}'::jsonb
WHERE "domain" = 'europeatvstore.com';

-- 3) Verificación.
SELECT id, domain, "storeComponents"->'reviews' AS reviews
FROM "Company"
WHERE "domain" = 'europeatvstore.com';
