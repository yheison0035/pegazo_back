-- Marketplace del café (tipo CAFE_MARKETPLACE): tablas de extensión. Solo crea
-- tablas nuevas; no agrega, renombra ni cambia columnas de tablas existentes.
-- Idempotente (IF NOT EXISTS / DO $$ … EXCEPTION).

-- Perfil público de la marca (1:1 con Local).
CREATE TABLE IF NOT EXISTS "MarcaPerfil" (
  "id" SERIAL NOT NULL,
  "companyId" INTEGER NOT NULL,
  "localId" INTEGER NOT NULL,
  "slug" TEXT NOT NULL,
  "nombrePublico" TEXT NOT NULL,
  "eslogan" TEXT,
  "quienesSomos" TEXT,
  "historia" TEXT,
  "productorNombre" TEXT,
  "productorFotoUrl" TEXT,
  "pais" TEXT NOT NULL DEFAULT 'CO',
  "departamento" TEXT,
  "municipio" TEXT,
  "vereda" TEXT,
  "finca" TEXT,
  "alturaMsnm" INTEGER,
  "variedades" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "logoUrl" TEXT,
  "portadaUrl" TEXT,
  "galeria" JSONB,
  "sitioWeb" TEXT,
  "redes" JSONB,
  "certificaciones" JSONB,
  "youtubeHistoriaCortoId" TEXT,
  "youtubeHistoriaLargoId" TEXT,
  "youtubeProcesoCortoId" TEXT,
  "youtubeProcesoLargoId" TEXT,
  "comisionPct" DECIMAL(5,2),
  "slaDespachoHoras" INTEGER NOT NULL DEFAULT 48,
  "estadoMarca" TEXT NOT NULL DEFAULT 'BORRADOR',
  "banco" TEXT,
  "tipoCuenta" TEXT,
  "numeroCuenta" TEXT,
  "titularCuenta" TEXT,
  "nitOCc" TEXT,
  "seoTitulo" TEXT,
  "seoDescripcion" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MarcaPerfil_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MarcaPerfil_localId_key" ON "MarcaPerfil"("localId");
CREATE UNIQUE INDEX IF NOT EXISTS "MarcaPerfil_companyId_slug_key" ON "MarcaPerfil"("companyId", "slug");
CREATE INDEX IF NOT EXISTS "MarcaPerfil_companyId_idx" ON "MarcaPerfil"("companyId");
CREATE INDEX IF NOT EXISTS "MarcaPerfil_estadoMarca_idx" ON "MarcaPerfil"("estadoMarca");

DO $$ BEGIN
  ALTER TABLE "MarcaPerfil" ADD CONSTRAINT "MarcaPerfil_localId_fkey"
    FOREIGN KEY ("localId") REFERENCES "Local"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Pasos de "Conoce nuestro proceso".
CREATE TABLE IF NOT EXISTS "MarcaProcesoPaso" (
  "id" SERIAL NOT NULL,
  "marcaId" INTEGER NOT NULL,
  "orden" INTEGER NOT NULL DEFAULT 0,
  "titulo" TEXT NOT NULL,
  "descripcion" TEXT,
  "fotoUrl" TEXT,
  "videoClipUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MarcaProcesoPaso_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "MarcaProcesoPaso_marcaId_orden_idx" ON "MarcaProcesoPaso"("marcaId", "orden");

DO $$ BEGIN
  ALTER TABLE "MarcaProcesoPaso" ADD CONSTRAINT "MarcaProcesoPaso_marcaId_fkey"
    FOREIGN KEY ("marcaId") REFERENCES "MarcaPerfil"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Ficha de café del producto (1:1 con Inventory).
CREATE TABLE IF NOT EXISTS "ProductoCafe" (
  "id" SERIAL NOT NULL,
  "inventoryId" INTEGER NOT NULL,
  "marcaId" INTEGER NOT NULL,
  "variedad" TEXT,
  "proceso" TEXT,
  "tueste" TEXT,
  "molienda" TEXT,
  "pesoG" INTEGER,
  "notasTaza" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "puntajeSca" DECIMAL(5,2),
  "estadoAprobacion" TEXT NOT NULL DEFAULT 'PENDIENTE',
  "disponible" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProductoCafe_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ProductoCafe_inventoryId_key" ON "ProductoCafe"("inventoryId");
CREATE INDEX IF NOT EXISTS "ProductoCafe_marcaId_idx" ON "ProductoCafe"("marcaId");
CREATE INDEX IF NOT EXISTS "ProductoCafe_estadoAprobacion_idx" ON "ProductoCafe"("estadoAprobacion");

DO $$ BEGIN
  ALTER TABLE "ProductoCafe" ADD CONSTRAINT "ProductoCafe_inventoryId_fkey"
    FOREIGN KEY ("inventoryId") REFERENCES "Inventory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ProductoCafe" ADD CONSTRAINT "ProductoCafe_marcaId_fkey"
    FOREIGN KEY ("marcaId") REFERENCES "MarcaPerfil"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Colecciones propias de cada marca.
CREATE TABLE IF NOT EXISTS "MarcaColeccion" (
  "id" SERIAL NOT NULL,
  "marcaId" INTEGER NOT NULL,
  "nombre" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "descripcion" TEXT,
  "orden" INTEGER NOT NULL DEFAULT 0,
  "destacada" BOOLEAN NOT NULL DEFAULT false,
  "visible" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MarcaColeccion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MarcaColeccion_marcaId_slug_key" ON "MarcaColeccion"("marcaId", "slug");
CREATE INDEX IF NOT EXISTS "MarcaColeccion_marcaId_orden_idx" ON "MarcaColeccion"("marcaId", "orden");

DO $$ BEGIN
  ALTER TABLE "MarcaColeccion" ADD CONSTRAINT "MarcaColeccion_marcaId_fkey"
    FOREIGN KEY ("marcaId") REFERENCES "MarcaPerfil"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Producto ↔ colección (N:M).
CREATE TABLE IF NOT EXISTS "ProductoColeccion" (
  "id" SERIAL NOT NULL,
  "coleccionId" INTEGER NOT NULL,
  "productoCafeId" INTEGER NOT NULL,
  "orden" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ProductoColeccion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ProductoColeccion_coleccionId_productoCafeId_key" ON "ProductoColeccion"("coleccionId", "productoCafeId");
CREATE INDEX IF NOT EXISTS "ProductoColeccion_productoCafeId_idx" ON "ProductoColeccion"("productoCafeId");

DO $$ BEGIN
  ALTER TABLE "ProductoColeccion" ADD CONSTRAINT "ProductoColeccion_coleccionId_fkey"
    FOREIGN KEY ("coleccionId") REFERENCES "MarcaColeccion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ProductoColeccion" ADD CONSTRAINT "ProductoColeccion_productoCafeId_fkey"
    FOREIGN KEY ("productoCafeId") REFERENCES "ProductoCafe"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Caficultores aliados.
CREATE TABLE IF NOT EXISTS "Caficultor" (
  "id" SERIAL NOT NULL,
  "marcaId" INTEGER NOT NULL,
  "nombre" TEXT NOT NULL,
  "fotoUrl" TEXT,
  "vereda" TEXT,
  "municipio" TEXT,
  "finca" TEXT,
  "alturaMsnm" INTEGER,
  "variedades" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "historiaCorta" TEXT,
  "youtubeCortoId" TEXT,
  "youtubeLargoId" TEXT,
  "esLaMarca" BOOLEAN NOT NULL DEFAULT false,
  "orden" INTEGER NOT NULL DEFAULT 0,
  "publicado" BOOLEAN NOT NULL DEFAULT false,
  "autorizacionUrl" TEXT,
  "autorizacionFecha" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Caficultor_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "Caficultor_marcaId_orden_idx" ON "Caficultor"("marcaId", "orden");

DO $$ BEGIN
  ALTER TABLE "Caficultor" ADD CONSTRAINT "Caficultor_marcaId_fkey"
    FOREIGN KEY ("marcaId") REFERENCES "MarcaPerfil"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Refuerzo en BD de la regla de publicación: un caficultor publicado debe tener
-- la autorización firmada (documento y fecha).
DO $$ BEGIN
  ALTER TABLE "Caficultor" ADD CONSTRAINT "Caficultor_publicado_requiere_autorizacion"
    CHECK (NOT "publicado" OR ("autorizacionUrl" IS NOT NULL AND "autorizacionFecha" IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Producto ↔ caficultor (N:M).
CREATE TABLE IF NOT EXISTS "ProductoCaficultor" (
  "id" SERIAL NOT NULL,
  "productoCafeId" INTEGER NOT NULL,
  "caficultorId" INTEGER NOT NULL,
  CONSTRAINT "ProductoCaficultor_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ProductoCaficultor_productoCafeId_caficultorId_key" ON "ProductoCaficultor"("productoCafeId", "caficultorId");
CREATE INDEX IF NOT EXISTS "ProductoCaficultor_caficultorId_idx" ON "ProductoCaficultor"("caficultorId");

DO $$ BEGIN
  ALTER TABLE "ProductoCaficultor" ADD CONSTRAINT "ProductoCaficultor_productoCafeId_fkey"
    FOREIGN KEY ("productoCafeId") REFERENCES "ProductoCafe"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ProductoCaficultor" ADD CONSTRAINT "ProductoCaficultor_caficultorId_fkey"
    FOREIGN KEY ("caficultorId") REFERENCES "Caficultor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
