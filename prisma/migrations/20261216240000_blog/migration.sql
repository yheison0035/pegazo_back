-- Blog multi-tenant: artículos por empresa + toggle de activación en la tienda.
-- Aditiva e idempotente (IF NOT EXISTS). No afecta a ningún otro tipo de negocio:
-- el blog solo aparece en la tienda cuando WebsiteSetting.blogEnabled = true.

-- Toggle de la tienda (activar/desactivar el blog por tienda).
ALTER TABLE "WebsiteSetting"
  ADD COLUMN IF NOT EXISTS "blogEnabled" BOOLEAN NOT NULL DEFAULT false;

-- Tabla de artículos.
CREATE TABLE IF NOT EXISTS "BlogPost" (
  "id"              SERIAL       NOT NULL,
  "companyId"       INTEGER      NOT NULL,
  "title"           TEXT         NOT NULL,
  "slug"            TEXT         NOT NULL,
  "excerpt"         TEXT,
  "content"         TEXT,
  "coverImage"      TEXT,
  "status"          TEXT         NOT NULL DEFAULT 'BORRADOR',
  "publishedAt"     TIMESTAMP(3),
  "metaTitle"       TEXT,
  "metaDescription" TEXT,
  "createdById"     INTEGER,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BlogPost_pkey" PRIMARY KEY ("id")
);

-- Slug único por empresa + índices de consulta.
CREATE UNIQUE INDEX IF NOT EXISTS "BlogPost_companyId_slug_key"
  ON "BlogPost" ("companyId", "slug");
CREATE INDEX IF NOT EXISTS "BlogPost_companyId_idx"
  ON "BlogPost" ("companyId");
CREATE INDEX IF NOT EXISTS "BlogPost_companyId_status_idx"
  ON "BlogPost" ("companyId", "status");

-- FK a Company con borrado en cascada.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'BlogPost_companyId_fkey'
  ) THEN
    ALTER TABLE "BlogPost"
      ADD CONSTRAINT "BlogPost_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "Company"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
