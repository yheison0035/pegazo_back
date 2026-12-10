import { BadRequestException } from '@nestjs/common';

// Reglas puras del perfil de marca (sin BD), para poder probarlas aisladas.

export type DatosActivacionMarca = {
  estadoMarca?: string | null;
  nombrePublico?: string | null;
  slug?: string | null;
  comisionPct?: number | string | { toString(): string } | null;
};

// Qué le falta a una marca para pasar a ACTIVA (lista vacía = puede activarse).
// La comisión es una decisión comercial por marca: no hay valor por defecto.
export function faltantesParaActivarMarca(m: DatosActivacionMarca): string[] {
  const faltan: string[] = [];
  if (!String(m.nombrePublico ?? '').trim()) faltan.push('nombrePublico');
  if (!String(m.slug ?? '').trim()) faltan.push('slug');
  if (m.comisionPct === null || m.comisionPct === undefined)
    faltan.push('comisionPct');
  return faltan;
}

// Lanza 400 si se intenta dejar la marca ACTIVA sin los datos mínimos.
export function assertPuedeQuedarEnEstado(m: DatosActivacionMarca): void {
  if (m.estadoMarca !== 'ACTIVA') return;
  const faltan = faltantesParaActivarMarca(m);
  if (faltan.length) {
    throw new BadRequestException(
      `Para activar la marca falta: ${faltan.join(', ')}.`,
    );
  }
}
