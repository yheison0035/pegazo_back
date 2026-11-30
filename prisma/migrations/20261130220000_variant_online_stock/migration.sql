-- Stock online POR COLOR: bucket virtual por variante (independiente del stock
-- real). Null = la variante cae al bucket del producto o al stock real.
-- Aditivo e idempotente.
ALTER TABLE "InventoryVariant"
  ADD COLUMN IF NOT EXISTS "onlineStock" DOUBLE PRECISION;
