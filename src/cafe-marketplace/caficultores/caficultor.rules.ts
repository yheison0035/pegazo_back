import { BadRequestException } from '@nestjs/common';

// Regla de negocio (Ley 1581 de 2012, protección de datos): un caficultor solo
// se publica en la tienda si hay registro de su autorización firmada para usar
// su imagen, su voz y sus datos: el documento (URL) y la fecha de firma.

export type DatosAutorizacionCaficultor = {
  publicado?: boolean | null;
  autorizacionUrl?: string | null;
  autorizacionFecha?: Date | string | null;
};

export function tieneAutorizacionFirmada(
  c: DatosAutorizacionCaficultor,
  ahora: Date = new Date(),
): boolean {
  const url = String(c.autorizacionUrl ?? '').trim();
  if (!url) return false;
  if (!c.autorizacionFecha) return false;
  const fecha = new Date(c.autorizacionFecha);
  if (isNaN(fecha.getTime())) return false;
  // Una autorización no puede estar firmada en el futuro.
  return fecha.getTime() <= ahora.getTime();
}

// Lanza 400 si el caficultor queda publicado sin autorización firmada. Se
// evalúa sobre el estado FINAL (lo guardado + los cambios), así también
// bloquea quitar la autorización de un caficultor ya publicado.
export function assertPuedePublicarCaficultor(
  c: DatosAutorizacionCaficultor,
  ahora: Date = new Date(),
): void {
  if (!c.publicado) return;
  if (!tieneAutorizacionFirmada(c, ahora)) {
    throw new BadRequestException(
      'No se puede publicar un caficultor sin su autorización firmada (documento y fecha de firma).',
    );
  }
}
