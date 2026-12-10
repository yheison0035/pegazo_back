import { BadRequestException } from '@nestjs/common';
import { generateSlug } from '@/utils/slug.util';

const MAX_SLUG = 80;

// Slug de URL a partir de un texto libre (nombre o slug escrito a mano):
// minúsculas, sin tildes ni símbolos. Lanza 400 si no queda nada utilizable.
export function normalizarSlug(texto: string | null | undefined): string {
  const slug = generateSlug(String(texto ?? ''))
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, '');
  if (!slug) {
    throw new BadRequestException('No se pudo generar un slug válido.');
  }
  return slug;
}
