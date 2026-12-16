-- Plazo de desembolso POR ENTIDAD de financiación. Cada método de pago con
-- comportamiento FINANCIERA/ADDI puede fijar en cuántos días gira la entidad
-- (p. ej. ADDI 8, Sistecrédito 15). null = usa Company.financingDisbursementDays.
ALTER TABLE "PaymentMethodCatalog"
  ADD COLUMN IF NOT EXISTS "financingDays" INTEGER;
