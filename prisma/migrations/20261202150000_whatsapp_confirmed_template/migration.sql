-- Plantilla de acuse de confirmacion por WhatsApp (opcional). Aditivo.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "whatsappConfirmedTemplate" TEXT;
