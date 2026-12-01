-- ¿La carpeta de Drive del producto ya tiene archivos? Aditivo/idempotente.
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "driveHasFiles" BOOLEAN NOT NULL DEFAULT false;
