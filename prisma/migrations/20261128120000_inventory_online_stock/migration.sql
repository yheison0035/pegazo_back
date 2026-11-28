-- Tienda online · cantidad virtual por producto (aditivo e idempotente):
--   - Inventory.onlineStock: bucket de stock SOLO para la tienda online. null =
--     la tienda usa el stock real (comportamiento actual, no rompe tiendas ya
--     activas). Con valor, la tienda muestra/vende contra esta cantidad y al
--     comprar se descuenta esta, nunca el stock real.
--   npx prisma db execute --file prisma/migrations/20261128120000_inventory_online_stock/migration.sql --schema prisma/schema.prisma
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "onlineStock" INTEGER;
