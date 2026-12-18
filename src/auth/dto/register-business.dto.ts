import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';

export const PLAN_IDS = ['DESPEGUE', 'IMPULSO', 'ALTURA', 'ORBITA'] as const;

// Auto-registro público: el cliente crea su empresa y su usuario administrador
// en un solo paso, y queda listo para trabajar (plan gratuito por defecto).
export class RegisterBusinessDto {
  @IsString()
  @MinLength(2)
  companyName: string;

  @IsOptional()
  @IsString()
  type?: string;

  @IsString()
  @MinLength(2)
  ownerName: string;

  @IsEmail()
  email: string;

  @IsString()
  @MinLength(6)
  password: string;

  @IsOptional()
  @IsString()
  phone?: string;

  // Datos personales del dueño capturados en el alta (bot WhatsApp o formulario
  // web). Opcionales: solo se guardan si vienen, para precargar el perfil y no
  // volver a pedirlos. La fecha va en ISO (yyyy-mm-dd) o cualquier valor que
  // Date pueda parsear; si no parsea, se ignora.
  @IsOptional()
  @IsString()
  ownerDocument?: string;

  @IsOptional()
  @IsString()
  ownerBirthdate?: string;

  @IsOptional()
  @IsString()
  ownerCity?: string;

  // NIT de la empresa (si el cliente lo dio en el alta).
  @IsOptional()
  @IsString()
  nit?: string;

  // URL del logo ya subido a Cloudinary (opcional).
  @IsOptional()
  @IsString()
  logo?: string;

  // Plan obligatorio: el cliente debe elegir uno para continuar.
  @IsIn(PLAN_IDS as unknown as string[])
  plan: string;

  // Cupón de descuento opcional.
  @IsOptional()
  @IsString()
  couponCode?: string;

  // --- Resultado del ASISTENTE DE ALTA ("arma tu CRM") ---
  // Set EXACTO de módulos que eligió el cliente en el asistente. Se SANEA en el
  // servidor (solo claves conocidas + poda de huérfanos). Si llega vacío, la
  // empresa usa los módulos de su tipo. Ver sanitize-modules.util.ts.
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(60)
  enabledModules?: string[];

  // Flags de config derivados de las preguntas del asistente.
  @IsOptional()
  @IsBoolean()
  loyaltyEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  requireCashOpen?: boolean;

  @IsOptional()
  @IsBoolean()
  accountingEnabled?: boolean;

  // Señal "quiere tienda online" (no enciende websiteEnabled solo: eso requiere
  // dominio; es un aviso para que la plataforma le monte la tienda).
  @IsOptional()
  @IsBoolean()
  websiteWanted?: boolean;
}
