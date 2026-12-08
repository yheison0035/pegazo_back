-- Texto SEO por categoría (componente comercializable "categorySeo").
ALTER TABLE "Category" ADD COLUMN IF NOT EXISTS "seoContent" JSONB;
