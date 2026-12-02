-- Confirmación del pedido por el cliente (tienda online, contra entrega) +
-- WhatsApp Business por empresa. Aditivo/idempotente.

-- Enum OrderConfirmStatus (idempotente).
DO $$ BEGIN
  CREATE TYPE "OrderConfirmStatus" AS ENUM ('PENDIENTE_CONFIRMAR', 'CONFIRMADO');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- Columnas en Sale.
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "confirmStatus" "OrderConfirmStatus";
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "confirmToken" TEXT;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "confirmedByCustomerAt" TIMESTAMP(3);
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "confirmRemindersSent" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "lastConfirmReminderAt" TIMESTAMP(3);
CREATE UNIQUE INDEX IF NOT EXISTS "Sale_confirmToken_key" ON "Sale"("confirmToken");

-- WhatsApp Business por empresa.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "whatsappToken" TEXT;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "whatsappPhoneId" TEXT;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "whatsappOrderTemplate" TEXT;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "whatsappLang" TEXT DEFAULT 'es';
