/**
 * Componentes de la TIENDA ONLINE (niveles comercializables).
 *
 * `Company.storeComponents` es un mapa { [clave]: { enabled, ...config } } que la
 * plataforma enciende/apaga por negocio desde «Tienda online → Componentes».
 * Permite vender la tienda por niveles (sencilla / media / pro) cobrando según lo
 * que el cliente use. Ausente o `enabled` falso = componente APAGADO (la tienda
 * se comporta como antes de existir el componente).
 */

export type StoreComponentKey =
  | 'reviews'
  | 'faq'
  | 'categorySeo'
  | 'googleFeed';

type ComponentConfig = Record<string, any>;

function componentsMap(company: any): Record<string, ComponentConfig> {
  const raw = company?.storeComponents;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as Record<string, ComponentConfig>;
}

/** Config cruda de un componente (objeto vacío si no está definido). */
export function componentConfig(
  company: any,
  key: StoreComponentKey,
): ComponentConfig {
  const entry = componentsMap(company)[key];
  return entry && typeof entry === 'object' && !Array.isArray(entry)
    ? entry
    : {};
}

/** ¿Está ENCENDIDO el componente para este negocio? */
export function isComponentEnabled(
  company: any,
  key: StoreComponentKey,
): boolean {
  return componentConfig(company, key).enabled === true;
}

export interface ReviewsConfig {
  enabled: boolean;
  /** Aprobar automáticamente sin pasar por moderación. Default: false. */
  autoApprove: boolean;
  /** Solo pueden reseñar quienes compraron el producto. Default: false. */
  requirePurchase: boolean;
  /** Permitir reseñas de invitados (sin sesión). Default: true. */
  allowGuest: boolean;
}

/** Config normalizada del componente de reseñas (con sus valores por defecto). */
export function reviewsConfig(company: any): ReviewsConfig {
  const c = componentConfig(company, 'reviews');
  return {
    enabled: c.enabled === true,
    autoApprove: c.autoApprove === true,
    requirePurchase: c.requirePurchase === true,
    allowGuest: c.allowGuest !== false, // por defecto permitido
  };
}
