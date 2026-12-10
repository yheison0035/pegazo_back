import {
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  ESTADOS_MARCA,
  TIPOS_CUENTA_BANCARIA,
  YOUTUBE_ID_REGEX,
} from '../../common/cafe-marketplace.constants';

const YOUTUBE_MSG = 'Debe ser solo el id del video de YouTube (11 caracteres).';

// Alta del perfil de una marca sobre un Local ya creado desde el CRM.
export class CreateMarcaPerfilDto {
  // Local (sede) de la empresa del marketplace que representa a la marca.
  @Type(() => Number)
  @IsInt()
  localId: number;

  // Si no viene, se genera a partir de nombrePublico.
  @IsOptional()
  @IsString()
  @MaxLength(80)
  slug?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  nombrePublico: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  eslogan?: string;

  @IsOptional()
  @IsString()
  quienesSomos?: string;

  @IsOptional()
  @IsString()
  historia?: string;

  @IsOptional()
  @IsString()
  productorNombre?: string;

  @IsOptional()
  @IsString()
  productorFotoUrl?: string;

  // ISO 3166-1 alfa-2 (CO por defecto).
  @IsOptional()
  @Matches(/^[A-Z]{2}$/, { message: 'pais debe ser un código de 2 letras.' })
  pais?: string;

  @IsOptional()
  @IsString()
  departamento?: string;

  @IsOptional()
  @IsString()
  municipio?: string;

  @IsOptional()
  @IsString()
  vereda?: string;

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
  logoUrl?: string;

  @IsOptional()
  @IsString()
  portadaUrl?: string;

  // [{ url, alt? }]
  @IsOptional()
  @IsArray()
  galeria?: any[];

  @IsOptional()
  @IsString()
  sitioWeb?: string;

  // { instagram?, facebook?, tiktok?, youtube?, whatsapp? }
  @IsOptional()
  @IsObject()
  redes?: Record<string, any>;

  // [{ nombre, entidad?, vigencia?, url? }]
  @IsOptional()
  @IsArray()
  certificaciones?: any[];

  @IsOptional()
  @Matches(YOUTUBE_ID_REGEX, { message: YOUTUBE_MSG })
  youtubeHistoriaCortoId?: string;

  @IsOptional()
  @Matches(YOUTUBE_ID_REGEX, { message: YOUTUBE_MSG })
  youtubeHistoriaLargoId?: string;

  @IsOptional()
  @Matches(YOUTUBE_ID_REGEX, { message: YOUTUBE_MSG })
  youtubeProcesoCortoId?: string;

  @IsOptional()
  @Matches(YOUTUBE_ID_REGEX, { message: YOUTUBE_MSG })
  youtubeProcesoLargoId?: string;

  // Porcentaje 0–100 sobre los productos (no sobre el envío).
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  comisionPct?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  slaDespachoHoras?: number;

  @IsOptional()
  @IsIn(ESTADOS_MARCA as unknown as string[])
  estadoMarca?: string;

  @IsOptional()
  @IsString()
  banco?: string;

  @IsOptional()
  @IsIn(TIPOS_CUENTA_BANCARIA as unknown as string[])
  tipoCuenta?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9-]{4,30}$/, {
    message: 'numeroCuenta solo admite números y guiones.',
  })
  numeroCuenta?: string;

  @IsOptional()
  @IsString()
  titularCuenta?: string;

  @IsOptional()
  @IsString()
  nitOCc?: string;

  @IsOptional()
  @IsString()
  @MaxLength(70)
  seoTitulo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(170)
  seoDescripcion?: string;
}
