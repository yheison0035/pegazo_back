// Valores permitidos de los campos de texto con estado del marketplace del
// café. Se guardan como texto en la BD (igual que StoreReview.status) y se
// validan aquí, en un solo lugar.

export const ESTADOS_MARCA = ['BORRADOR', 'ACTIVA', 'SUSPENDIDA'] as const;
export type EstadoMarca = (typeof ESTADOS_MARCA)[number];

export const ESTADOS_APROBACION_PRODUCTO = [
  'PENDIENTE',
  'APROBADO',
  'RECHAZADO',
] as const;

export const PROCESOS_CAFE = ['LAVADO', 'NATURAL', 'HONEY'] as const;
export const TUESTES_CAFE = ['CLARO', 'MEDIO', 'OSCURO'] as const;
export const MOLIENDAS_CAFE = ['GRANO', 'MEDIA', 'FINA'] as const;

export const TIPOS_CUENTA_BANCARIA = ['AHORROS', 'CORRIENTE'] as const;

// Id de un video de YouTube (11 caracteres). Solo se guarda el id, nunca la URL.
export const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

// Slug para URLs públicas: minúsculas, números y guiones.
export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
