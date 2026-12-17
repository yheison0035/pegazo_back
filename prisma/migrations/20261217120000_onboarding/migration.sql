-- Asistente de alta ("arma tu CRM"): señales del registro por empresa.
-- Aditiva e idempotente.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "onboarding" JSONB;
