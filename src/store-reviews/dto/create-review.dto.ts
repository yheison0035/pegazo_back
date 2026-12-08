import {
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

// Reseña enviada desde la TIENDA ONLINE (pública).
export class CreateReviewDto {
  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @IsString()
  @MinLength(3)
  @MaxLength(80)
  authorName: string;

  @IsString()
  @MinLength(5)
  @MaxLength(1500)
  comment: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  authorEmail?: string;
}
