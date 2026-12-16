// Entidades de financiación (ADDI, Sistecrédito, Brilla…). El comportamiento lo
// define el `code` del método de pago: FINANCIERA es el genérico y ADDI se
// conserva por compatibilidad. Una venta cobrada con uno de estos métodos es
// ingreso al emitirse, pero el dinero NO entra en la venta: queda como cuenta
// por cobrar a la entidad, que lo desembolsa días después menos su comisión.

// Códigos (enum PaymentMethod) que se comportan como financiera.
export const FINANCING_CODES = ['ADDI', 'FINANCIERA'] as const;

// ¿El método (enum PaymentMethod) es de una entidad de financiación?
export function isFinancingMethod(method?: string | null): boolean {
  return !!method && (FINANCING_CODES as readonly string[]).includes(method);
}

// Fecha estimada de desembolso = fecha de venta + días pactados con la entidad.
export function estimateDisbursementDate(saleDate: Date, days: number): Date {
  const d = new Date(saleDate);
  d.setDate(d.getDate() + (Number.isFinite(days) ? days : 8));
  return d;
}
