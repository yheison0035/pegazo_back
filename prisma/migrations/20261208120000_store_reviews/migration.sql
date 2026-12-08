-- Componentes de la tienda online (niveles comercializables) en Company.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "storeComponents" JSONB;

-- Reseñas (estrellas) de la tienda online.
CREATE TABLE IF NOT EXISTS "StoreReview" (
  "id" SERIAL NOT NULL,
  "companyId" INTEGER NOT NULL,
  "inventoryId" INTEGER NOT NULL,
  "customerId" INTEGER,
  "authorName" TEXT NOT NULL,
  "authorEmail" TEXT,
  "rating" INTEGER NOT NULL,
  "title" TEXT,
  "comment" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDIENTE',
  "verifiedPurchase" BOOLEAN NOT NULL DEFAULT false,
  "reply" TEXT,
  "repliedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "approvedAt" TIMESTAMP(3),
  CONSTRAINT "StoreReview_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "StoreReview_companyId_idx" ON "StoreReview"("companyId");
CREATE INDEX IF NOT EXISTS "StoreReview_inventoryId_status_idx" ON "StoreReview"("inventoryId", "status");
CREATE INDEX IF NOT EXISTS "StoreReview_status_idx" ON "StoreReview"("status");

DO $$ BEGIN
  ALTER TABLE "StoreReview" ADD CONSTRAINT "StoreReview_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "StoreReview" ADD CONSTRAINT "StoreReview_inventoryId_fkey"
    FOREIGN KEY ("inventoryId") REFERENCES "Inventory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "StoreReview" ADD CONSTRAINT "StoreReview_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
