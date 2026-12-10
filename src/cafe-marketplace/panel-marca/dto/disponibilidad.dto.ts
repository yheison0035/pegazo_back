import { IsBoolean } from 'class-validator';

// true = disponible, false = agotado.
export class DisponibilidadDto {
  @IsBoolean()
  disponible: boolean;
}
