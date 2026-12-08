import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

// Cambio de estado de una reseña (moderación en el CRM).
export class SetReviewStatusDto {
  @IsIn(['APROBADA', 'RECHAZADA', 'PENDIENTE'])
  status: 'APROBADA' | 'RECHAZADA' | 'PENDIENTE';
}

// Respuesta pública del dueño a una reseña.
export class ReplyReviewDto {
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  reply?: string;
}
