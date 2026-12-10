import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { YOUTUBE_ID_REGEX } from '../../common/cafe-marketplace.constants';

const YOUTUBE_MSG = 'Debe ser solo el id del video de YouTube (11 caracteres).';

export class CreateCaficultorDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  nombre: string;

  @IsOptional()
  @IsString()
  fotoUrl?: string;

  @IsOptional()
  @IsString()
  vereda?: string;

  @IsOptional()
  @IsString()
  municipio?: string;

  @IsOptional()
  @IsString()
  finca?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6000)
  alturaMsnm?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  variedades?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(600)
  historiaCorta?: string;

  @IsOptional()
  @Matches(YOUTUBE_ID_REGEX, { message: YOUTUBE_MSG })
  youtubeCortoId?: string;

  @IsOptional()
  @Matches(YOUTUBE_ID_REGEX, { message: YOUTUBE_MSG })
  youtubeLargoId?: string;

  @IsOptional()
  @IsBoolean()
  esLaMarca?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  orden?: number;

  // Solo se acepta true si hay autorización firmada (ver caficultor.rules.ts).
  @IsOptional()
  @IsBoolean()
  publicado?: boolean;

  // Documento firmado (URL del archivo). null = se quita.
  @IsOptional()
  @IsString()
  autorizacionUrl?: string | null;

  // Fecha de firma (ISO 8601). null = se quita.
  @IsOptional()
  @IsDateString()
  autorizacionFecha?: string | null;
}
