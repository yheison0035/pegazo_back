-- Dedup del id de mensaje de WhatsApp (providerMessageId) y constraint @unique.
-- Blinda el anti-duplicado del webhook: si Meta reintenta el mismo mensaje y la
-- comprobacion isDuplicate() corre en paralelo, la insercion doble la bloquea la
-- base de datos (no solo la aplicacion). Los OUT del bot van con providerMessageId
-- NULL; Postgres trata los NULL como distintos en un indice unico, asi que varios
-- NULL conviven sin problema. Aditiva e idempotente.

-- 1) Dedup de valores no nulos repetidos: conservar la fila mas antigua (menor id).
DELETE FROM "PlatformLeadMessage" a
USING "PlatformLeadMessage" b
WHERE a."providerMessageId" IS NOT NULL
  AND a."providerMessageId" = b."providerMessageId"
  AND a.id > b.id;

-- 2) Reemplazar el indice no unico por el indice unico que espera Prisma (_key).
DROP INDEX IF EXISTS "PlatformLeadMessage_providerMessageId_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "PlatformLeadMessage_providerMessageId_key"
  ON "PlatformLeadMessage"("providerMessageId");
