-- ============================================================================
-- europeatvstore · Corrección de precios: pulidoras/polichadoras de carro
-- ----------------------------------------------------------------------------
-- #1077 Pulidora 12V brushless 125mm (menor potencia) y #1141 Polichadora 21V
-- 150mm (mayor potencia). Ajuste manual del dueño: la 12V más barata que la 21V.
-- Tachado = online x1,20. Reversible vía _bak_precios_fix_pulidoras_20261211.
-- ============================================================================

-- 1) Backup de los valores actuales.
CREATE TABLE IF NOT EXISTS "_bak_precios_fix_pulidoras_20261211" AS
SELECT id, name, "salePrice", "onlinePrice", "oldPrice"
FROM "Inventory"
WHERE id IN (1077, 1141);

-- 2) Aplicar precios (online, tachado), acotado a europeatvstore.
UPDATE "Inventory" AS i
SET "onlinePrice" = v.online,
    "oldPrice"    = v.oldp
FROM (VALUES
  (1077, 169900, 203900),  -- 12V 125mm (menor potencia)
  (1141, 220900, 264900)   -- 21V 150mm (mayor potencia)
) AS v(id, online, oldp)
WHERE i.id = v.id
  AND i."localId" IN (
    SELECT l.id FROM "Local" l
    JOIN "Company" c ON c.id = l."companyId"
    WHERE c.domain IN ('europeatvstore.com', 'www.europeatvstore.com')
  );

-- 3) Verificación.
SELECT id, name, "salePrice", "onlinePrice", "oldPrice"
FROM "Inventory"
WHERE id IN (1077, 1141)
ORDER BY id;
