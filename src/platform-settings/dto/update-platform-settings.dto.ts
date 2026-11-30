import { IsOptional, IsString, Matches } from 'class-validator';

export class UpdatePlatformSettingsDto {
  // Teléfono para cotizar de la landing. Se acepta con o sin indicativo; el
  // servicio lo normaliza (si son 10 dígitos, antepone 57). Aquí solo validamos
  // que sean dígitos (se permiten espacios/guiones que luego se limpian).
  @IsOptional()
  @IsString()
  @Matches(/^[0-9()+\-\s]{7,20}$/, {
    message: 'El teléfono debe tener entre 7 y 20 dígitos',
  })
  landingPhone?: string;
}
