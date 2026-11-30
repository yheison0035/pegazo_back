-- Ancho de impresora POS por sede (58 u 80 mm). Aditivo e idempotente.
ALTER TABLE "Local" ADD COLUMN IF NOT EXISTS "posPaperWidth" INTEGER NOT NULL DEFAULT 80;
