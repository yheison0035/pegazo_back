-- Contenido enriquecido de la tienda online por producto (editable, opcional).
-- Aditivo y seguro: NULL por defecto => la ficha online no cambia para nadie.
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "ecommerceContent" JSONB;
