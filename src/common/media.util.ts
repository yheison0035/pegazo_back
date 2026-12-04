import { Prisma } from '@prisma/client';

// Galería de productos: las fotos y los videos cortos comparten la misma tabla
// (InventoryImage). Un video se reconoce por su URL de Cloudinary
// ("/video/upload/") o por su extensión, sin columnas nuevas en la BD.
export const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov'];

export function isVideoUrl(url?: string | null): boolean {
  if (!url) return false;
  const lower = String(url).toLowerCase();
  if (lower.includes('/video/upload/')) return true;
  const path = lower.split(/[?#]/)[0];
  return VIDEO_EXTENSIONS.some((ext) => path.endsWith(ext));
}

// Tipo de recurso de Cloudinary según la URL guardada (para poder borrarlo).
export function cloudinaryResourceType(url?: string | null): 'image' | 'video' {
  return isVideoUrl(url) ? 'video' : 'image';
}

// Imagen principal para cards, listados, SEO, correos…: la primera que NO es un
// video. Acepta URLs sueltas u objetos { url } (como vienen de Prisma).
export function firstImageUrl(
  images?: Array<string | { url?: string | null } | null> | null,
): string | null {
  for (const item of images || []) {
    const url = typeof item === 'string' ? item : item?.url;
    if (url && !isVideoUrl(url)) return url;
  }
  return null;
}

// Filtro de Prisma para traer solo fotos (excluye videos). Se usa en las
// consultas que piden únicamente la imagen principal (take: 1).
export const IMAGE_ONLY_WHERE: Prisma.InventoryImageWhereInput = {
  NOT: [
    { url: { contains: '/video/upload/' } },
    ...VIDEO_EXTENSIONS.map((ext) => ({
      url: { endsWith: ext, mode: Prisma.QueryMode.insensitive },
    })),
  ],
};
