import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  ESTADOS_APROBACION_PRODUCTO,
  MOLIENDAS_CAFE,
  PROCESOS_CAFE,
  TUESTES_CAFE,
} from '../../common/cafe-marketplace.constants';

// Datos de café de un producto. El precio, el stock y las fotos se siguen
// manejando en el inventario normal.
export class UpsertProductoCafeDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  variedad?: string;

  @IsOptional()
  @IsIn(PROCESOS_CAFE as unknown as string[])
  proceso?: string;

  @IsOptional()
  @IsIn(TUESTES_CAFE as unknown as string[])
  tueste?: string;

  @IsOptional()
  @IsIn(MOLIENDAS_CAFE as unknown as string[])
  molienda?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  pesoG?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  notasTaza?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  puntajeSca?: number;

  @IsOptional()
  @IsIn(ESTADOS_APROBACION_PRODUCTO as unknown as string[])
  estadoAprobacion?: string;

  @IsOptional()
  @IsBoolean()
  disponible?: boolean;
}
