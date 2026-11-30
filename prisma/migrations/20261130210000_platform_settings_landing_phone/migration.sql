-- Ajustes generales de la plataforma (singleton id=1). Empieza con el teléfono
-- de la landing para cotizar por WhatsApp. Idempotente/aditivo.
CREATE TABLE IF NOT EXISTS "PlatformSettings" (
  "id" INTEGER NOT NULL DEFAULT 1,
  "landingPhone" TEXT NOT NULL DEFAULT '573133274389',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformSettings_pkey" PRIMARY KEY ("id")
);

-- Asegura la fila única por defecto.
INSERT INTO "PlatformSettings" ("id", "landingPhone")
VALUES (1, '573133274389')
ON CONFLICT ("id") DO NOTHING;
