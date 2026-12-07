import {
  IsString,
  IsOptional,
  IsNumber,
  IsInt,
  IsArray,
  IsBoolean,
  IsObject,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { Status } from '@prisma/client';

class VariantDto {
  @IsString()
  color: string;

  @IsOptional()
  @IsString()
  size?: string;

  @IsNumber()
  stock: number;
}

export class CreateInventoryDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  barcode?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsNumber()
  purchasePrice: number;

  @IsOptional()
  @IsNumber()
  oldPrice?: number;

  @IsNumber()
  salePrice: number;

  // Precio para la tienda online (si no se envía, la tienda usa salePrice).
  @IsOptional()
  @IsNumber()
  onlinePrice?: number;

  // Habilitar el producto en la tienda online.
  @IsOptional()
  @IsBoolean()
  publishInEcommerce?: boolean;

  @IsOptional()
  @IsNumber()
  minStock?: number;

  @IsOptional()
  @IsString()
  unit?: string;

  // Unidad de medida del catálogo (deriva `unit` UNIDAD/PESO en el backend).
  @IsOptional()
  @IsInt()
  unitId?: number;

  // ¿Controla inventario/stock? (false = elaborado sin stock, ej. platos).
  @IsOptional()
  @IsBoolean()
  trackStock?: boolean;

  // "Seguir vendiendo sin stock" (backorder, como Shopify). Si true, la tienda
  // online sigue vendiendo aunque el stock real llegue a 0. Desactivado por
  // defecto; se activa por producto.
  @IsOptional()
  @IsBoolean()
  allowBackorder?: boolean;

  // Contenido enriquecido de la tienda online (producto estrella, garantía,
  // viñetas y bloques de uso). Objeto libre; el servicio lo sanea. Opcional.
  @IsOptional()
  @IsObject()
  ecommerceContent?: Record<string, any>;

  @IsOptional()
  @IsString()
  expiryDate?: string;

  @IsOptional()
  @IsString()
  lot?: string;

  @IsOptional()
  status?: Status;

  @IsOptional()
  localId?: number;

  @IsOptional()
  providerId?: number;

  @IsOptional()
  categoryId?: number;

  @IsOptional()
  brandId?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VariantDto)
  variants: VariantDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FeatureDto)
  features?: FeatureDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SpecificationDto)
  specifications?: SpecificationDto[];
}

class FeatureDto {
  @IsString()
  title: string;

  @IsOptional()
  @IsNumber()
  order?: number;

  @IsOptional()
  @IsBoolean()
  visible?: boolean;
}

class SpecificationDto {
  @IsString()
  key: string;

  @IsString()
  value: string;

  @IsOptional()
  @IsNumber()
  order?: number;

  @IsOptional()
  @IsBoolean()
  visible?: boolean;
}
