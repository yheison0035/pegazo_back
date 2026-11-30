import { IsOptional, IsString, IsEnum, IsInt, IsIn } from 'class-validator';
import { Type } from 'class-transformer';
import { Status } from '@prisma/client';

export class UpdateLocalDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  department?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  logo?: string;

  @IsOptional()
  @IsString()
  nit?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsEnum(Status)
  status?: Status;

  @IsOptional()
  @IsInt()
  managerId?: number;

  // Ancho de la impresora POS de la sede: 58 u 80 mm.
  @IsOptional()
  @Type(() => Number)
  @IsIn([58, 80])
  posPaperWidth?: number;
}
