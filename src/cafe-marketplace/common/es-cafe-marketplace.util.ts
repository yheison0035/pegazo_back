// Punto ÚNICO de aislamiento del marketplace del café. Toda lógica compartida
// que necesite comportarse distinto para este tipo de negocio debe preguntar
// aquí, nunca comparar el texto del tipo por su cuenta.

// Clave del tipo en BusinessTypeConfig / Company.type (convención del repo:
// MAYÚSCULAS con guion bajo).
export const CAFE_MARKETPLACE_TYPE = 'CAFE_MARKETPLACE';

// Normaliza un tipo de negocio para compararlo (tolera minúsculas y espacios).
function normalizarTipo(type?: string | null): string {
  return String(type ?? '')
    .trim()
    .toUpperCase();
}

// ¿Es un tipo de negocio del marketplace del café? Acepta la clave del tipo.
export function esTipoCafeMarketplace(type?: string | null): boolean {
  return normalizarTipo(type) === CAFE_MARKETPLACE_TYPE;
}

// ¿La empresa es el marketplace del café? Acepta cualquier objeto con `type`
// (Company, el resultado de un select, etc.). null/undefined → false.
export function esCafeMarketplace(
  company?: { type?: string | null } | null,
): boolean {
  return esTipoCafeMarketplace(company?.type);
}
