-- "Seguir vendiendo sin stock" (backorder, tipo Shopify) por producto. Aditivo.
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "allowBackorder" BOOLEAN NOT NULL DEFAULT false;
