import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

const STATUSES = [
  'NUEVO',
  'EN_CURSO',
  'CALIFICADO',
  'PRUEBA',
  'DEMO',
  'NUEVO_TIPO',
  'HUMANO',
  'GANADO',
  'PERDIDO',
];

export class UpdatePlatformLeadDto {
  @IsOptional()
  @IsIn(STATUSES)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class ReplyPlatformLeadDto {
  @IsString()
  @MaxLength(4000)
  text: string;
}

export class SimulatePlatformLeadDto {
  @IsString()
  @MaxLength(30)
  phone: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  optionId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  text?: string;

  @IsOptional()
  @IsBoolean()
  reset?: boolean;
}
