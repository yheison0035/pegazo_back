-- Fotos de evidencia del comprador en las reseñas (estilo Mercado Libre).
ALTER TABLE "StoreReview"
  ADD COLUMN IF NOT EXISTS "images" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
