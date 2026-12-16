import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/**
 * Todo lo que una empresa puede configurar de su tienda online desde el CRM.
 * Nada de esto es obligatorio: la tienda funciona con lo que haya y usa
 * valores por defecto para el resto.
 */
export class UpdateWebsiteDto {
  /* ---------- Identidad / diseño (Company) ---------- */

  @IsOptional()
  @IsString()
  @MaxLength(120)
  websiteName?: string;

  @IsOptional()
  @IsString()
  logo?: string;

  @IsOptional()
  @IsString()
  favicon?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  theme?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  fontFamily?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  primaryColor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  secondaryColor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  accentColor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  ctaColor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  heroTitle?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  heroSubtitle?: string;

  /* ---------- Contacto / redes / SEO (WebsiteSetting) ---------- */

  @IsOptional()
  @IsString()
  facebook?: string;

  @IsOptional()
  @IsString()
  instagram?: string;

  @IsOptional()
  @IsString()
  whatsapp?: string;

  @IsOptional()
  @IsString()
  youtube?: string;

  @IsOptional()
  @IsString()
  tiktok?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  schedule?: string;

  @IsOptional()
  @IsString()
  footerText?: string;

  @IsOptional()
  @IsString()
  @MaxLength(70)
  metaTitle?: string;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  metaDescription?: string;

  /** Código de verificación de Google (meta-etiqueta google-site-verification). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  googleSiteVerification?: string;

  /* ---------- Mejoras del catálogo web (por tienda) ---------- */

  /** 'online' = pago en línea (Wompi); 'whatsapp' = cierre por WhatsApp con el carrito. */
  @IsOptional()
  @IsIn(['online', 'whatsapp'])
  checkoutMode?: string;

  /** Oculta la sección de bienvenida/intro del home de la tienda. */
  @IsOptional()
  @IsBoolean()
  hideWelcome?: boolean;

  /** Resalta las categorías como protagonistas del home. */
  @IsOptional()
  @IsBoolean()
  highlightCategories?: boolean;

  /** Activa el blog de la tienda (/blog + artículos). */
  @IsOptional()
  @IsBoolean()
  blogEnabled?: boolean;

  /** Local (sede) cuyo inventario se publica en la tienda. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  ecommerceLocalId?: number;

  /**
   * Interruptor global de la cantidad que usa la TIENDA ONLINE:
   *  - true  => usa la "Cantidad tienda online" de cada producto.
   *  - false => usa el STOCK REAL de bodega para todos los productos.
   */
  @IsOptional()
  @IsBoolean()
  ecommerceUseOnlineStock?: boolean;

  /* ---------- Infraestructura (solo plataforma) ---------- */

  @IsOptional()
  @IsString()
  domain?: string;

  @IsOptional()
  @IsBoolean()
  websiteEnabled?: boolean;
}
