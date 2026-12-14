-- Token anterior (para detectar ayudantes/Apps Script desactualizados).
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "bankNotifyPrevToken" TEXT;
ALTER TABLE "LocalBankNotify" ADD COLUMN IF NOT EXISTS "prevToken" TEXT;

-- Registro de golpes al webhook con token inválido (enlace desactualizado).
CREATE TABLE IF NOT EXISTS "BankInvalidHit" (
  "id" SERIAL PRIMARY KEY,
  "token" TEXT NOT NULL,
  "companyId" INTEGER,
  "localId" INTEGER,
  "hits" INTEGER NOT NULL DEFAULT 1,
  "lastRaw" TEXT,
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "BankInvalidHit_token_key" ON "BankInvalidHit"("token");
CREATE INDEX IF NOT EXISTS "BankInvalidHit_companyId_idx" ON "BankInvalidHit"("companyId");
CREATE INDEX IF NOT EXISTS "BankInvalidHit_lastSeenAt_idx" ON "BankInvalidHit"("lastSeenAt");
