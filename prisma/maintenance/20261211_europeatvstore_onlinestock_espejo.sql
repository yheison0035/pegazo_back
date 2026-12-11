-- ============================================================================
-- europeatvstore · "Cantidad tienda online" = stock real (espejo automático)
-- ----------------------------------------------------------------------------
-- Pone Inventory."onlineStock" = NULL en TODOS los productos de europeatvstore.
-- Con onlineStock en NULL, la tienda online muestra y vende contra el STOCK REAL
-- (suma de variantes) y se sincroniza sola: no queda un "cubo" virtual fijo.
--
-- Alcance: locales de la empresa cuyo dominio es europeatvstore.com.
-- Reversible: la tabla _bak_onlinestock_20261211 guarda el valor anterior.
-- ============================================================================

-- 1) Backup de los valores actuales (solo filas afectadas: las que tenían cubo).
CREATE TABLE IF NOT EXISTS "_bak_onlinestock_20261211" AS
SELECT i.id, i."onlineStock"
FROM "Inventory" i
WHERE i."localId" IN (
  SELECT l.id FROM "Local" l
  JOIN "Company" c ON c.id = l."companyId"
  WHERE c.domain IN ('europeatvstore.com', 'www.europeatvstore.com')
)
AND i."onlineStock" IS NOT NULL;

-- 2) Cuántos tenían un cubo fijo antes del cambio (informativo).
SELECT COUNT(*) AS "con_cubo_antes" FROM "_bak_onlinestock_20261211";

-- 3) Espejo: la tienda online usa el stock real.
UPDATE "Inventory" i
SET "onlineStock" = NULL
WHERE i."localId" IN (
  SELECT l.id FROM "Local" l
  JOIN "Company" c ON c.id = l."companyId"
  WHERE c.domain IN ('europeatvstore.com', 'www.europeatvstore.com')
)
AND i."onlineStock" IS NOT NULL;

-- 4) Verificación: deben quedar 0 productos con cubo fijo.
SELECT COUNT(*) AS "con_cubo_despues"
FROM "Inventory" i
WHERE i."localId" IN (
  SELECT l.id FROM "Local" l
  JOIN "Company" c ON c.id = l."companyId"
  WHERE c.domain IN ('europeatvstore.com', 'www.europeatvstore.com')
)
AND i."onlineStock" IS NOT NULL;
