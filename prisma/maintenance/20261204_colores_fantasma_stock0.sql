-- Limpieza de "colores fantasma" (variantes de color con stock REAL 0) en los 27
-- productos multicolor de europeatvstore. Soft-delete reversible (isActive=false),
-- con respaldo previo. NO toca variantes con stock. NO borra filas (historial de
-- pedidos intacto).

-- 1) RESPALDO: guarda las variantes que se van a desactivar (para poder revertir).
CREATE TABLE IF NOT EXISTS "_backup_colores0_20261204" AS
SELECT * FROM "InventoryVariant"
WHERE "inventoryId" IN
  (6,405,139,69,44,34,3,36,10,407,404,302,133,118,33,22,5,
   1115,1114,422,421,419,140,131,117,56,53)
  AND "stock" = 0
  AND "isActive" = true;

-- 2) SOFT-DELETE: desactiva esas variantes (desaparecen de la tienda, se conservan).
UPDATE "InventoryVariant"
SET "isActive" = false
WHERE "inventoryId" IN
  (6,405,139,69,44,34,3,36,10,407,404,302,133,118,33,22,5,
   1115,1114,422,421,419,140,131,117,56,53)
  AND "stock" = 0
  AND "isActive" = true;
