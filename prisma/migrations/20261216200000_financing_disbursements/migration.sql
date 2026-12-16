-- Entidades de financiación (ADDI, Sistecrédito, Brilla…): la venta es ingreso
-- al emitirse, pero el dinero lo desembolsa la entidad días después menos su
-- comisión. Nuevo comportamiento FINANCIERA + estado PENDIENTE_DESEMBOLSO +
-- metadatos de desembolso en la venta + plazo por defecto en la empresa.

-- 1) Nuevos valores de enum (idempotentes).
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'FINANCIERA';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'PENDIENTE_DESEMBOLSO';

-- 2) Metadatos de financiación en la venta.
ALTER TABLE "Sale"
  ADD COLUMN IF NOT EXISTS "financingExpectedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "financingCommission" DECIMAL(14,2),
  ADD COLUMN IF NOT EXISTS "financingDisbursedAt" TIMESTAMP(3);

-- 3) Plazo por defecto (días) de desembolso de las financieras, por empresa.
ALTER TABLE "Company"
  ADD COLUMN IF NOT EXISTS "financingDisbursementDays" INTEGER NOT NULL DEFAULT 8;
