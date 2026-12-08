-- Activa el componente "googleFeed" (feed de Google Shopping) para
-- europeatvstore, preservando el resto de storeComponents. Con respaldo.
BEGIN;

CREATE TABLE IF NOT EXISTS "_backup_storecomponents_europeatvstore" AS
SELECT id, "storeComponents", now() AS backed_up_at
FROM "Company"
WHERE "domain" = 'europeatvstore.com';

UPDATE "Company"
SET "storeComponents" =
  COALESCE("storeComponents", '{}'::jsonb)
  || jsonb_build_object('googleFeed', jsonb_build_object('enabled', true))
WHERE "domain" = 'europeatvstore.com';

COMMIT;

-- Verificación:
-- SELECT "domain", "storeComponents" FROM "Company" WHERE "domain" = 'europeatvstore.com';
