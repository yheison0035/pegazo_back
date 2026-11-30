import { IsOptional, IsString, IsInt, IsEnum, IsIn } from 'class-validator';
import { Type } from 'class-transformer';
import { Status } from '@prisma/client';

export class CreateLocalDto {
  @IsString()
  name: string;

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
  @IsInt()
  managerId?: number;

  // Solo lo usa el SUPER_PLATFORM_ADMIN para crear un local en una empresa
  // concreta. Los usuarios normales ignoran este campo (usan su companyId).
  @IsOptional()
  @IsInt()
  companyId?: number;

  @IsOptional()
  @IsEnum(Status)
  status?: Status;

  // Ancho de la impresora POS de la sede: 58 u 80 mm (por defecto 80).
  @IsOptional()
  @Type(() => Number)
  @IsIn([58, 80])
  posPaperWidth?: number;
}
