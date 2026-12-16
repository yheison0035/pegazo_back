import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

// Crear/editar un artículo del blog (desde el CRM). El contenido es HTML del
// editor enriquecido. El slug se deriva del título si no se envía.
export class CreateBlogPostDto {
  @IsString()
  @MinLength(2)
  @MaxLength(180)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  slug?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  excerpt?: string;

  @IsOptional()
  @IsString()
  content?: string;

  @IsOptional()
  @IsString()
  @MaxLength(600)
  coverImage?: string;

  @IsOptional()
  @IsIn(['BORRADOR', 'PUBLICADO'])
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(70)
  metaTitle?: string;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  metaDescription?: string;
}

export class UpdateBlogPostDto extends CreateBlogPostDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(180)
  declare title: string;
}
