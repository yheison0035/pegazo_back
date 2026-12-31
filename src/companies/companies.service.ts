import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomBytes } from 'crypto';
import { applyLoyaltyVisit } from '@/common/loyalty.util';
import { sanitizeEnabledModules } from '@/common/sanitize-modules.util';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '@/prisma.service';
import { MailService } from '@/mail/mail.service';
import { CreateCompanyDto } from './dto/create-company.dto';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { BUSINESS_TYPE_LABELS } from '@/business-types/business-types.seed';
import { getAccessibleLocalIds } from '@/common/access-locals.util';
import {
  resolveLocalNotify,
  mergeLocalNotify,
} from '@/common/notify-config.util';
import {
  anchorToBillingDay,
  effectiveNextPayment,
  daysUntilColombia,
} from '@/common/billing-date.util';
import { Role, Status, Prisma, BusinessType } from '@prisma/client';
import { PlansConfigService } from '@/common/plans-config.service';

@Injectable()
export class CompaniesService {
  private readonly logger = new Logger(CompaniesService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private plansConfig: PlansConfigService,
  ) {}

  // Sede sobre la que se consulta/edita el HORARIO (cada local maneja el suyo):
  // el administrador queda en SU local; el dueño usa el que indique (?localId) o
  // el horario general de la empresa (null) si no elige/solo hay una sede.
  private async resolveSettingsLocal(
    user: any,
    localId?: any,
  ): Promise<number | null> {
    const ids = await getAccessibleLocalIds(this.prisma, user);
    if (ids === null) {
      return localId && /^\d+$/.test(String(localId)) ? Number(localId) : null;
    }
    return ids.length ? ids[0] : null;
  }

  // Configuración self-service que ve/edita el dueño de la empresa.
  async getOwnSettings(user: any, localId?: any) {
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        name: true,
        logo: true,
        phone: true,
        email: true,
        type: true,
        nit: true,
        crmTheme: true,
        crmFont: true,
        terminology: true,
        requireCashOpen: true,
        accountingBasis: true,
        booksClosedUntil: true,
        accountingEnabled: true,
        responsableIVA: true,
        preciosIncluyenIVA: true,
        defaultTaxRate: true,
        businessName: true,
        dv: true,
        personType: true,
        taxRegime: true,
        fiscalAddress: true,
        fiscalCity: true,
        loyaltyEnabled: true,
        loyaltyTier1Visits: true,
        loyaltyTier1Percent: true,
        loyaltyTier2Visits: true,
        loyaltyTier2Percent: true,
        loyaltyMaxDays: true,
        creditRemindersEnabled: true,
        creditReminderDaysBefore: true,
        openHour: true,
        closeHour: true,
        // Horario por día (si lo configuró) vive en bookingConfig.weekHours.
        bookingConfig: true,
        // Correo propio del negocio (sin la contraseña).
        mailHost: true,
        mailPort: true,
        mailUser: true,
        mailFromName: true,
        mailFromEmail: true,
      },
    });
    // ¿Tiene correo listo para enviar? (host + usuario + contraseña).
    const withPass: any = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      omit: { mailPassword: false },
    });
    const mailConfigured = !!(
      withPass?.mailHost &&
      withPass?.mailUser &&
      withPass?.mailPassword
    );
    // Horario por local: si hay una sede resuelta y tiene horario propio, se
    // devuelve ese; si no, el horario general de la empresa.
    const cfg: any = company?.bookingConfig || {};
    const settingsLocal = await this.resolveSettingsLocal(user, localId);
    const localWeek =
      settingsLocal != null
        ? cfg.localHours?.[String(settingsLocal)]?.weekHours
        : null;
    const weekHours = localWeek || cfg.weekHours || null;
    // ¿La sede tiene horario semanal PROPIO? (si no, hereda el general).
    const hoursOwn = settingsLocal != null && !!localWeek;
    // Excepciones por fecha (días especiales) de la sede en contexto (o las
    // generales si la sede no tiene propias).
    const localOverrides =
      settingsLocal != null
        ? cfg.localHours?.[String(settingsLocal)]?.dateOverrides
        : null;
    const dateOverrides = localOverrides || cfg.dateOverrides || null;

    // Apariencia POR LOCAL: si hay una sede resuelta con tema/fuente propios se
    // devuelven esos; si no, los de la empresa (que son el valor por defecto).
    let crmTheme = company?.crmTheme || 'orange';
    let crmFont = company?.crmFont || 'system';
    if (settingsLocal != null) {
      const loc = await this.prisma.local.findFirst({
        where: { id: settingsLocal, companyId: user.companyId },
        select: { crmTheme: true, crmFont: true },
      });
      crmTheme = loc?.crmTheme || company?.crmTheme || 'orange';
      crmFont = loc?.crmFont || company?.crmFont || 'system';
    }

    return {
      success: true,
      data: {
        ...company,
        crmTheme,
        crmFont,
        weekHours,
        dateOverrides,
        hoursLocalId: settingsLocal,
        hoursOwn,
        appearanceLocalId: settingsLocal,
        mailConfigured,
      },
    };
  }

  // ---- Página pública de citas (/booking/:slug) ----
  // El dueño edita el "skin" y la marca de su página de citas. Se guarda en
  // Company.bookingConfig (JSON). La categorización (serviceGroups) NO se toca
  // aquí (la gestiona la plataforma).
  async getBookingPageConfig(user: any) {
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        name: true,
        logo: true,
        phone: true,
        slug: true,
        type: true,
        primaryColor: true,
        bookingConfig: true,
        publicPageEnabled: true,
      },
    });
    const cfg: any = company?.bookingConfig || {};
    // Prefijo de la URL pública según el tipo: servicios → /booking (citas),
    // comida → /menu, demás productos → /catalog.
    const t = String(company?.type || '').toUpperCase();
    const APPT = ['SERVICIOS', 'BARBERIA', 'ODONTOLOGIA', 'LAVADO_VEHICULOS', 'CANCHAS_SINTETICAS', 'GIMNASIO', 'TALLER_MECANICO', 'VETERINARIA'];
    const FOOD = ['RESTAURANTE', 'COMIDA_RAPIDA', 'CAFETERIA', 'BAR', 'PIZZERIA', 'ASADERO'];
    const publicPath = APPT.includes(t)
      ? 'booking'
      : FOOD.includes(t)
        ? 'menu'
        : 'catalog';
    return {
      success: true,
      data: {
        name: company?.name || '',
        logo: company?.logo || null,
        slug: company?.slug || null,
        enabled: company?.publicPageEnabled !== false,
        type: company?.type || null,
        publicPath,
        phone: company?.phone || '',
        defaultAccent: company?.primaryColor || '',
        skin: cfg.skin || '',
        catalogTheme: cfg.catalogTheme || '',
        accent: cfg.accent || '',
        tagline: cfg.tagline || '',
        subtitle: cfg.subtitle || '',
        whatsapp: cfg.whatsapp || '',
        // Número al que llegan los PEDIDOS del catálogo (carrito → WhatsApp). Si
        // se deja vacío, el catálogo usa el WhatsApp de contacto.
        orderWhatsapp: cfg.orderWhatsapp || '',
        // Tipografía del catálogo público (id de crmFonts en el front).
        catalogFont: cfg.catalogFont || '',
        heroImage: cfg.heroImage || '',
        ravenImage: cfg.ravenImage || '',
        musicUrl: cfg.musicUrl || '',
        introCta: cfg.intro?.cta || '',
        introPills: cfg.intro?.pills || '',
        // Colores del skin elegante (negro / gris; el plateado es el acento).
        elegantBlack: cfg.elegantBlack || '',
        elegantGray: cfg.elegantGray || '',
      },
    };
  }

  async updateBookingPageConfig(user: any, dto: any) {
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: { bookingConfig: true },
    });
    const cfg: any = { ...((company?.bookingConfig as any) || {}) };

    const setStr = (k: string) => {
      if (dto[k] !== undefined) {
        const v = String(dto[k] ?? '').trim();
        if (v) cfg[k] = v;
        else delete cfg[k];
      }
    };

    if (dto.skin !== undefined) {
      const skin = String(dto.skin || '').trim();
      if (['dark', 'elegant', 'light', 'classic'].includes(skin)) cfg.skin = skin;
      else delete cfg.skin;
    }
    // Tema del catálogo/menú (página pública de productos).
    if (dto.catalogTheme !== undefined) {
      const th = String(dto.catalogTheme || '').trim();
      if (
        [
          'clean',
          'dark',
          'warm',
          'fresh',
          'bold',
          'rose',
          'ocean',
          'lavender',
          'teal',
          'coral',
          'mono',
        ].includes(th)
      )
        cfg.catalogTheme = th;
      else delete cfg.catalogTheme;
    }
    setStr('accent');
    setStr('tagline');
    setStr('subtitle');
    setStr('heroImage');
    setStr('ravenImage');
    setStr('musicUrl');

    // Colores del skin elegante: solo se aceptan HEX válidos (#rgb / #rrggbb).
    const setHex = (k: string) => {
      if (dto[k] !== undefined) {
        const v = String(dto[k] ?? '').trim();
        if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v)) cfg[k] = v;
        else delete cfg[k];
      }
    };
    setHex('elegantBlack');
    setHex('elegantGray');
    if (dto.whatsapp !== undefined) {
      const w = String(dto.whatsapp || '').replace(/\D/g, '');
      if (w) cfg.whatsapp = w;
      else delete cfg.whatsapp;
    }
    // Número de WhatsApp para recibir PEDIDOS del catálogo (solo dígitos).
    if (dto.orderWhatsapp !== undefined) {
      const w = String(dto.orderWhatsapp || '').replace(/\D/g, '');
      if (w) cfg.orderWhatsapp = w;
      else delete cfg.orderWhatsapp;
    }
    // Tipografía del catálogo: solo se aceptan ids conocidos (deben coincidir con
    // CRM_FONTS del front, src/config/crmFonts.js). 'system' = fuente por defecto.
    if (dto.catalogFont !== undefined) {
      const CATALOG_FONTS = [
        'system',
        'inter',
        'roboto',
        'poppins',
        'montserrat',
        'opensans',
        'lato',
        'nunito',
        'dmsans',
        'worksans',
        'jakarta',
      ];
      const f = String(dto.catalogFont || '').trim();
      if (f && f !== 'system' && CATALOG_FONTS.includes(f)) cfg.catalogFont = f;
      else delete cfg.catalogFont;
    }

    // Intro (portada) — se preserva serviceGroups y demás claves existentes.
    if (dto.introCta !== undefined || dto.introPills !== undefined) {
      const intro = { ...(cfg.intro || {}) };
      if (dto.introCta !== undefined) {
        const v = String(dto.introCta || '').trim();
        if (v) intro.cta = v;
        else delete intro.cta;
      }
      if (dto.introPills !== undefined) {
        const v = String(dto.introPills || '').trim();
        if (v) intro.pills = v;
        else delete intro.pills;
      }
      if (Object.keys(intro).length) cfg.intro = intro;
      else delete cfg.intro;
    }

    // Slug (enlace público /booking/:slug). El dueño puede fijarlo/cambiarlo o
    // vaciarlo (desactiva su página). Se normaliza y se valida que sea único.
    const data: any = { bookingConfig: cfg };
    if (dto.slug !== undefined) {
      const raw = String(dto.slug || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
      if (!raw) {
        data.slug = null; // vacío = quita el enlace público
      } else {
        if (raw.length < 3) {
          throw new BadRequestException(
            'El enlace debe tener al menos 3 caracteres (letras, números o guiones).',
          );
        }
        const taken = await this.prisma.company.findFirst({
          where: { slug: raw, id: { not: user.companyId } },
          select: { id: true },
        });
        if (taken) {
          throw new BadRequestException('Ese enlace ya está en uso. Elige otro.');
        }
        data.slug = raw;
      }
    }

    await this.prisma.company.update({
      where: { id: user.companyId },
      data,
    });

    return this.getBookingPageConfig(user);
  }

  // --- ETIQUETAS DE PRODUCTO (codigo de barras) ---
  // Diseno de la etiqueta que el duenio personaliza una vez y se usa en todos
  // los terminales. Se lee aqui y tambien viaja en /auth/me (company.labelConfig)
  // para no pedir un fetch extra al imprimir.
  async getLabelConfig(user: any) {
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: { labelConfig: true, name: true },
    });
    return {
      success: true,
      data: {
        template: (company?.labelConfig as any) || null,
        companyName: company?.name || '',
      },
    };
  }

  // Guarda el diseno saneado (solo claves conocidas, numeros acotados, enums y
  // arrays validados) para no guardar basura ni valores que rompan la impresion.
  async updateLabelConfig(user: any, dto: any) {
    const FORMATS = ['CODE128', 'EAN13', 'CODE39'];
    const FIELDS = ['name', 'barcode', 'price'];
    const clamp = (v: any, min: number, max: number, fallback: number) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return fallback;
      return Math.min(max, Math.max(min, n));
    };
    const src = dto || {};
    const out: any = {};

    out.columns = src.columns === 1 || src.columns === 2 ? src.columns : 2;
    out.labelWidthMm = clamp(src.labelWidthMm, 10, 82, 35);
    out.labelHeightMm = clamp(src.labelHeightMm, 10, 120, 25);
    out.gapMm = clamp(src.gapMm, 0, 20, 2);
    out.paddingMm = clamp(src.paddingMm, 0, 10, 1.5);
    out.format = FORMATS.includes(src.format) ? src.format : 'CODE128';
    out.nameSize = clamp(src.nameSize, 5, 20, 9);
    out.barHeight = clamp(src.barHeight, 10, 80, 32);
    out.priceSize = clamp(src.priceSize, 5, 24, 12);
    out.showName = src.showName !== false;
    out.showBarcode = src.showBarcode !== false;
    out.showValue = src.showValue !== false;
    out.showPrice = src.showPrice !== false;
    out.showStoreName = !!src.showStoreName;
    out.storeName = String(src.storeName ?? '').trim().slice(0, 40);

    // Orden: subconjunto valido y sin repetidos de los 3 campos conocidos; si
    // llega mal, cae al orden por defecto.
    const order = Array.isArray(src.order)
      ? src.order.filter((k: any) => FIELDS.includes(k))
      : [];
    const uniqueOrder = [...new Set(order)];
    out.order = uniqueOrder.length ? uniqueOrder : ['name', 'barcode', 'price'];

    await this.prisma.company.update({
      where: { id: user.companyId },
      data: { labelConfig: out },
    });

    return { success: true, data: out };
  }

  // Correo propio del negocio (SMTP). La contraseña solo se actualiza si viene
  // (para no borrarla al guardar el resto). Enviar '' explícito la limpia.
  async updateMailConfig(
    user: any,
    dto: {
      mailHost?: string | null;
      mailPort?: number | null;
      mailUser?: string | null;
      mailPassword?: string;
      mailFromName?: string | null;
      mailFromEmail?: string | null;
    },
  ) {
    const data: any = {
      mailHost: dto.mailHost?.trim() || null,
      mailPort: dto.mailPort ? Number(dto.mailPort) : null,
      mailUser: dto.mailUser?.trim() || null,
      mailFromName: dto.mailFromName?.trim() || null,
      mailFromEmail: dto.mailFromEmail?.trim() || null,
    };
    // La contraseña solo se toca si el campo viene definido en el DTO.
    if (dto.mailPassword !== undefined) {
      data.mailPassword = dto.mailPassword ? dto.mailPassword : null;
    }
    await this.prisma.company.update({
      where: { id: user.companyId },
      data,
    });
    return this.getOwnSettings(user);
  }

  // Pasarela Wompi PROPIA de la tienda del negocio. Devuelve la llave pública y
  // banderas de si los secretos están puestos (nunca los secretos en sí).
  // Métodos de pago que el dueño acepta en su tienda online (COD/ONLINE/ADDI).
  async getStorePayments(user: any) {
    const c = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        storePaymentMethods: true,
        wompiEnabled: true,
        wompiPublicKey: true,
        onlinePaymentDiscountPercent: true,
      },
    });
    return {
      success: true,
      data: {
        storePaymentMethods: c?.storePaymentMethods || [],
        wompiReady: !!(c?.wompiEnabled && c?.wompiPublicKey),
        onlinePaymentDiscountPercent: c?.onlinePaymentDiscountPercent ?? 0,
      },
    };
  }

  async updateStorePayments(user: any, dto: any) {
    const ALLOWED = ['COD', 'ONLINE', 'ADDI'];
    const methods = Array.isArray(dto?.storePaymentMethods)
      ? [...new Set(dto.storePaymentMethods)].filter((m) => ALLOWED.includes(m as string))
      : [];
    // % de descuento por pagar en línea (incentivo al prepago). Acotado a [0,100].
    // Si no viene en el body, se conserva el valor actual (no se pisa a 0).
    const data: any = { storePaymentMethods: methods as string[] };
    if (dto?.onlinePaymentDiscountPercent !== undefined) {
      const pct = Math.round(Number(dto.onlinePaymentDiscountPercent));
      data.onlinePaymentDiscountPercent =
        Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
    }
    const c = await this.prisma.company.update({
      where: { id: user.companyId },
      data,
      select: {
        storePaymentMethods: true,
        onlinePaymentDiscountPercent: true,
      },
    });
    return { success: true, data: c };
  }

  // Componentes de la TIENDA ONLINE (niveles comercializables). Solo lo maneja
  // SUPER_PLATFORM_ADMIN desde «Negocio → Tienda online → Componentes»: enciende/
  // apaga cada extra por negocio para cobrar según lo que use (sencilla/media/pro).
  async getStoreComponents(id: number) {
    const c = await this.prisma.company.findUnique({
      where: { id },
      select: { storeComponents: true },
    });
    return { success: true, data: { storeComponents: c?.storeComponents || {} } };
  }

  async updateStoreComponents(id: number, dto: any) {
    const src =
      dto?.storeComponents && typeof dto.storeComponents === 'object'
        ? dto.storeComponents
        : {};
    // Solo componentes CONOCIDOS, con su forma saneada (se irá ampliando).
    const out: any = {};
    const reviews = src.reviews;
    if (reviews && typeof reviews === 'object') {
      out.reviews = {
        enabled: !!reviews.enabled,
        autoApprove: !!reviews.autoApprove,
        requirePurchase: !!reviews.requirePurchase,
        allowGuest: reviews.allowGuest !== false,
      };
    }
    const faq = src.faq;
    if (faq && typeof faq === 'object') {
      out.faq = { enabled: !!faq.enabled };
    }
    const categorySeo = src.categorySeo;
    if (categorySeo && typeof categorySeo === 'object') {
      out.categorySeo = { enabled: !!categorySeo.enabled };
    }
    const googleFeed = src.googleFeed;
    if (googleFeed && typeof googleFeed === 'object') {
      out.googleFeed = { enabled: !!googleFeed.enabled };
    }
    const c = await this.prisma.company.update({
      where: { id },
      data: { storeComponents: out },
      select: { storeComponents: true },
    });
    return { success: true, data: c };
  }

  // Envíos de la tienda online (métodos on/off + tarifa fija + gratis desde X).
  async getStoreShipping(user: any) {
    const c = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: { storeShipping: true },
    });
    return { success: true, data: { storeShipping: c?.storeShipping || null } };
  }

  async updateStoreShipping(user: any, dto: any) {
    const src = dto?.storeShipping || {};
    const num = (v: any) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    const numOrNull = (v: any) => {
      if (v === '' || v == null) return null;
      const n = Math.round(Number(v));
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    // Solo métodos conocidos; con-tarifa (shipping/local_delivery) vs solo-toggle.
    const withFee = ['shipping', 'local_delivery'];
    const toggleOnly = ['pickup', 'dine_in'];
    const out: any = {};
    for (const k of withFee) {
      const m = src[k] || {};
      out[k] = {
        enabled: !!m.enabled,
        fee: num(m.fee),
        freeFrom: numOrNull(m.freeFrom),
      };
    }
    for (const k of toggleOnly) {
      const m = src[k] || {};
      out[k] = { enabled: !!m.enabled };
    }

    // Umbral GLOBAL de envío gratis (aplica a las transportadoras).
    out.freeFrom = numOrNull(src.freeFrom);

    // "El precio ya incluye el envío": oculta los tipos de envío/transportadoras
    // en el checkout y cobra $0 de envío. El valor del producto ya lo incluye.
    out.shippingIncluded = src.shippingIncluded === true;

    // Transportadoras (contra entrega / envío nacional): tarifa nacional +
    // overrides por departamento, cada una con costo y tiempo de entrega. Se
    // sanea todo aquí (el body llega como `any`).
    const str = (v: any, max: number) =>
      v == null ? null : String(v).slice(0, max).trim() || null;
    if (Array.isArray(src.carriers)) {
      out.carriers = src.carriers.slice(0, 20).map((c: any, i: number) => ({
        id: (str(c?.id, 40) || `carrier-${i + 1}`).toLowerCase(),
        name: str(c?.name, 60) || 'Transportadora',
        logo: str(c?.logo, 500),
        enabled: c?.enabled !== false,
        cod: c?.cod !== false,
        national: {
          cost: num(c?.national?.cost),
          days: str(c?.national?.days, 60),
        },
        overrides: Array.isArray(c?.overrides)
          ? c.overrides
              .filter((o: any) => o && str(o.department, 60))
              .slice(0, 40)
              .map((o: any) => ({
                department: str(o.department, 60),
                cost: num(o.cost),
                days: str(o.days, 60),
              }))
          : [],
      }));
    }

    const c = await this.prisma.company.update({
      where: { id: user.companyId },
      data: { storeShipping: out },
      select: { storeShipping: true },
    });
    return { success: true, data: c };
  }

  async getWompiConfig(user: any) {
    const c: any = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      omit: {
        wompiIntegritySecret: false,
        wompiEventsSecret: false,
        wompiPrivateKey: false,
      },
    });
    return {
      success: true,
      data: {
        wompiEnabled: !!c?.wompiEnabled,
        wompiPublicKey: c?.wompiPublicKey || '',
        hasIntegrity: !!c?.wompiIntegritySecret,
        hasEvents: !!c?.wompiEventsSecret,
        hasPrivate: !!c?.wompiPrivateKey,
      },
    };
  }

  // Guarda la config de Wompi del negocio. Cada secreto solo se actualiza si
  // viene en el DTO (para no borrarlo al reguardar). '' explícito lo limpia.
  async updateWompiConfig(
    user: any,
    dto: {
      wompiEnabled?: boolean;
      wompiPublicKey?: string | null;
      wompiIntegritySecret?: string;
      wompiEventsSecret?: string;
      wompiPrivateKey?: string;
    },
  ) {
    const data: any = {};
    if (dto.wompiPublicKey !== undefined) {
      data.wompiPublicKey = dto.wompiPublicKey?.trim() || null;
    }
    if (dto.wompiIntegritySecret !== undefined) {
      data.wompiIntegritySecret = dto.wompiIntegritySecret?.trim() || null;
    }
    if (dto.wompiEventsSecret !== undefined) {
      data.wompiEventsSecret = dto.wompiEventsSecret?.trim() || null;
    }
    if (dto.wompiPrivateKey !== undefined) {
      data.wompiPrivateKey = dto.wompiPrivateKey?.trim() || null;
    }

    // Estado que quedará tras aplicar los cambios (para validar el encendido).
    const current: any = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      omit: {
        wompiIntegritySecret: false,
        wompiEventsSecret: false,
        wompiPrivateKey: false,
      },
    });
    const finalPublic =
      data.wompiPublicKey !== undefined
        ? data.wompiPublicKey
        : current?.wompiPublicKey;
    const finalIntegrity =
      data.wompiIntegritySecret !== undefined
        ? data.wompiIntegritySecret
        : current?.wompiIntegritySecret;
    const finalEvents =
      data.wompiEventsSecret !== undefined
        ? data.wompiEventsSecret
        : current?.wompiEventsSecret;

    // Ya no hay un "activar" manual: la tienda queda conectada a pagos en línea
    // automáticamente en cuanto la cuenta Wompi está completa (llave pública +
    // secreto de integridad + secreto de eventos). Si falta alguno, se apaga.
    data.wompiEnabled = !!(finalPublic && finalIntegrity && finalEvents);

    await this.prisma.company.update({
      where: { id: user.companyId },
      data,
    });
    return this.getWompiConfig(user);
  }

  // ---- WhatsApp Business de la empresa (confirmación de pedidos) ----
  async getWhatsappConfig(user: any) {
    const c: any = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      omit: { whatsappToken: false },
    });
    return {
      success: true,
      data: {
        whatsappPhoneId: c?.whatsappPhoneId || '',
        whatsappOrderTemplate: c?.whatsappOrderTemplate || '',
        whatsappConfirmedTemplate: c?.whatsappConfirmedTemplate || '',
        whatsappLang: c?.whatsappLang || 'es',
        hasToken: !!c?.whatsappToken,
        // Confirma por WhatsApp si están los 3: token + phoneId + plantilla.
        whatsappEnabled: !!(
          c?.whatsappToken &&
          c?.whatsappPhoneId &&
          c?.whatsappOrderTemplate
        ),
        // La URL exacta que debe llevar el botón de la plantilla en Meta.
        confirmUrlBase: c?.domain
          ? `https://${c.domain}/pedido/confirmar?t={{1}}`
          : null,
      },
    };
  }

  async updateWhatsappConfig(
    user: any,
    dto: {
      whatsappPhoneId?: string | null;
      whatsappOrderTemplate?: string | null;
      whatsappConfirmedTemplate?: string | null;
      whatsappLang?: string | null;
      whatsappToken?: string;
    },
  ) {
    const data: any = {};
    if (dto.whatsappPhoneId !== undefined) {
      data.whatsappPhoneId = dto.whatsappPhoneId?.trim() || null;
    }
    if (dto.whatsappOrderTemplate !== undefined) {
      data.whatsappOrderTemplate = dto.whatsappOrderTemplate?.trim() || null;
    }
    if (dto.whatsappConfirmedTemplate !== undefined) {
      data.whatsappConfirmedTemplate =
        dto.whatsappConfirmedTemplate?.trim() || null;
    }
    if (dto.whatsappLang !== undefined) {
      data.whatsappLang = dto.whatsappLang?.trim() || 'es';
    }
    // El token solo se cambia si mandan uno nuevo (no vacío): así se puede editar
    // el resto sin volver a pegar el token cada vez.
    if (dto.whatsappToken && dto.whatsappToken.trim()) {
      data.whatsappToken = dto.whatsappToken.trim();
    }

    await this.prisma.company.update({
      where: { id: user.companyId },
      data,
    });
    return this.getWhatsappConfig(user);
  }

  // Envía un correo de prueba con el SMTP guardado de la empresa al destinatario.
  async sendMailTest(user: any, to: string) {
    const c: any = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      omit: { mailPassword: false },
    });
    if (!c?.mailHost || !c?.mailUser || !c?.mailPassword) {
      throw new BadRequestException(
        'Primero configura y guarda tu correo (host, usuario y contraseña).',
      );
    }
    try {
      await this.mail.sendTest(
        to,
        {
          host: c.mailHost,
          port: c.mailPort,
          user: c.mailUser,
          pass: c.mailPassword,
          fromEmail: c.mailFromEmail || c.mailUser,
          fromName: c.mailFromName || c.websiteName || c.name,
        },
        c.websiteName || c.name || 'Tu tienda',
      );
    } catch (e: any) {
      throw new BadRequestException(
        `No se pudo enviar: ${e?.message || 'revisa los datos del correo'}`,
      );
    }
    return { success: true, message: `Correo de prueba enviado a ${to}.` };
  }

  // Config fiscal mínima para el punto de venta (accesible a cualquier vendedor,
  // no solo dueño/admin): el POS la necesita para mostrar el IVA y el total real
  // a cobrar. Devuelve solo lo justo, nunca datos sensibles de facturación.
  async getFiscalConfig(user: any) {
    const c = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        responsableIVA: true,
        preciosIncluyenIVA: true,
        defaultTaxRate: true,
      },
    });
    return {
      success: true,
      data: c || {
        responsableIVA: false,
        preciosIncluyenIVA: true,
        defaultTaxRate: 0,
      },
    };
  }

  // Overrides de vocabulario propios de la empresa (se fusionan sobre los
  // términos por tipo de negocio en el frontend con getTerms).
  async updateTerminology(user: any, dto: any) {
    const ALLOWED = [
      'attendant',
      'attendantPlural',
      'service',
      'servicePlural',
      'product',
      'productPlural',
      'sale',
      'salePlural',
      'appointment',
      'appointmentPlural',
      'customer',
      'customerPlural',
      'catalogLabel',
    ];
    const clean: Record<string, string> = {};
    if (dto && typeof dto === 'object') {
      for (const k of ALLOWED) {
        const v = dto[k];
        if (typeof v === 'string' && v.trim()) {
          clean[k] = v.trim().slice(0, 40);
        }
      }
    }
    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data: { terminology: Object.keys(clean).length ? clean : Prisma.DbNull },
      select: { terminology: true },
    });
    return { success: true, data: company };
  }

  // Datos básicos de la empresa (nombre, logo, contacto).
  async updateProfile(
    user: any,
    dto: {
      name?: string;
      logo?: string;
      phone?: string;
      email?: string;
      nit?: string;
    },
  ) {
    const data: any = {};
    if (dto.name?.trim()) data.name = dto.name.trim();
    if (dto.logo !== undefined) data.logo = dto.logo || null;
    if (dto.phone !== undefined) data.phone = dto.phone || null;
    if (dto.email !== undefined) data.email = dto.email || null;
    if (dto.nit !== undefined) data.nit = dto.nit || null;

    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data,
      select: { name: true, logo: true, phone: true, email: true, nit: true },
    });
    return { success: true, data: company };
  }

  // Horario de atención (para disponibilidad de citas). CADA LOCAL maneja el
  // suyo: si hay una sede resuelta se guarda en bookingConfig.localHours[localId];
  // si no (dueño sin sede / empresa de un solo local) se guarda el general.
  async updateHours(
    user: any,
    dto: {
      openHour?: number;
      closeHour?: number;
      localId?: number;
      // Horario por DÍA de la semana (clave 0=Dom..6=Sáb). Cada día:
      // { open, close, closed }. El negocio puede manejar horarios distintos.
      weekHours?: Record<string, { open?: number; close?: number; closed?: boolean }>;
      // Excepciones por FECHA concreta (días especiales), clave 'YYYY-MM-DD'.
      // Cada una { open, close, closed }. Mandan sobre el horario semanal SOLO
      // ese día. Enviar el conjunto completo: reemplaza el guardado.
      dateOverrides?: Record<
        string,
        { open?: number; close?: number; closed?: boolean }
      >;
      // Hace que la sede vuelva a usar el horario GENERAL (borra el suyo propio).
      resetWeekHours?: boolean;
    },
  ) {
    const clamp = (h: number) => Math.min(23, Math.max(0, Math.floor(Number(h))));
    const data: any = {};
    const settingsLocal = await this.resolveSettingsLocal(user, dto.localId);

    if (settingsLocal == null) {
      if (dto.openHour != null) data.openHour = clamp(dto.openHour);
      if (dto.closeHour != null) data.closeHour = clamp(dto.closeHour);
    }

    const needsCfg =
      (dto.weekHours && typeof dto.weekHours === 'object') ||
      (dto.dateOverrides && typeof dto.dateOverrides === 'object') ||
      (dto.resetWeekHours === true && settingsLocal != null);

    if (needsCfg) {
      const company = await this.prisma.company.findUnique({
        where: { id: user.companyId },
        select: { bookingConfig: true },
      });
      const cfg: any = { ...((company?.bookingConfig as any) || {}) };

      // ── Horario por día de la semana ──
      if (dto.weekHours && typeof dto.weekHours === 'object') {
        const clean: Record<
          string,
          { open: number; close: number; closed: boolean }
        > = {};
        const opens: number[] = [];
        const closes: number[] = [];
        for (let d = 0; d <= 6; d++) {
          const src = dto.weekHours[String(d)];
          if (!src) continue;
          const closed = !!src.closed;
          let open = clamp(src.open ?? 9);
          let close = clamp(src.close ?? 20);
          if (close <= open) close = Math.min(23, open + 1);
          clean[String(d)] = { open, close, closed };
          if (!closed) {
            opens.push(open);
            closes.push(close);
          }
        }
        const openMin = opens.length ? Math.min(...opens) : undefined;
        const closeMax = closes.length ? Math.max(...closes) : undefined;

        if (settingsLocal != null) {
          cfg.localHours = { ...(cfg.localHours || {}) };
          cfg.localHours[String(settingsLocal)] = {
            ...(cfg.localHours[String(settingsLocal)] || {}),
            weekHours: clean,
            ...(openMin != null && { openHour: openMin }),
            ...(closeMax != null && { closeHour: closeMax }),
          };
        } else {
          cfg.weekHours = clean;
          if (openMin != null) data.openHour = openMin;
          if (closeMax != null) data.closeHour = closeMax;
        }
      }

      // ── Excepciones por fecha (días especiales) ──
      if (dto.dateOverrides && typeof dto.dateOverrides === 'object') {
        const cleanOv: Record<
          string,
          { open: number; close: number; closed: boolean }
        > = {};
        const entries = Object.entries(dto.dateOverrides).slice(0, 180);
        for (const [key, src] of entries) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !src) continue;
          const closed = !!src.closed;
          let open = clamp(src.open ?? 9);
          let close = clamp(src.close ?? 20);
          if (close <= open) close = Math.min(23, open + 1);
          cleanOv[key] = { open, close, closed };
        }

        if (settingsLocal != null) {
          cfg.localHours = { ...(cfg.localHours || {}) };
          cfg.localHours[String(settingsLocal)] = {
            ...(cfg.localHours[String(settingsLocal)] || {}),
            dateOverrides: cleanOv,
          };
        } else {
          cfg.dateOverrides = cleanOv;
        }
      }

      // ── Volver al horario general ──
      // Quita el horario semanal propio de la sede para que herede el general.
      // Conserva sus días especiales si los tiene; si la sede se queda sin nada
      // propio, se elimina su entrada por completo.
      if (dto.resetWeekHours === true && settingsLocal != null) {
        const key = String(settingsLocal);
        const existing = cfg.localHours?.[key];
        if (existing) {
          const entry: any = { ...existing };
          delete entry.weekHours;
          delete entry.openHour;
          delete entry.closeHour;
          cfg.localHours = { ...cfg.localHours };
          if (Object.keys(entry).length === 0) {
            delete cfg.localHours[key];
          } else {
            cfg.localHours[key] = entry;
          }
        }
      }

      data.bookingConfig = cfg;
    }

    if (
      data.openHour != null &&
      data.closeHour != null &&
      data.closeHour <= data.openHour
    ) {
      data.closeHour = data.openHour + 1;
    }

    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data,
      select: { openHour: true, closeHour: true, bookingConfig: true },
    });
    const cfgOut: any = company.bookingConfig || {};
    // Horario PROPIO de la sede (si lo tiene) y el EFECTIVO (propio o, si no, el
    // general). El front muestra el efectivo; hoursOwn indica si es propio.
    const localWeekOut =
      settingsLocal != null
        ? cfgOut.localHours?.[String(settingsLocal)]?.weekHours || null
        : null;
    const weekOut = localWeekOut || cfgOut.weekHours || null;
    const localOvOut =
      settingsLocal != null
        ? cfgOut.localHours?.[String(settingsLocal)]?.dateOverrides || null
        : null;
    const overridesOut = localOvOut || cfgOut.dateOverrides || null;
    return {
      success: true,
      data: {
        openHour: company.openHour,
        closeHour: company.closeHour,
        hoursLocalId: settingsLocal,
        hoursOwn: settingsLocal != null && !!localWeekOut,
        weekHours: weekOut,
        dateOverrides: overridesOut,
      },
    };
  }

  // Sincroniza la fidelización con el historial de ventas: reproduce, cliente
  // por cliente y en orden cronológico, todas sus ventas completadas por la
  // lógica de escalones (respetando la ventana de días). Deja a cada cliente en
  // su posición real del ciclo. Es re-ejecutable (recalcula desde cero).
  async syncLoyaltyFromSales(user: any) {
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        loyaltyEnabled: true,
        loyaltyTier1Visits: true,
        loyaltyTier1Percent: true,
        loyaltyTier2Visits: true,
        loyaltyTier2Percent: true,
        loyaltyMaxDays: true,
      },
    });
    if (!company?.loyaltyEnabled) {
      throw new BadRequestException(
        'Activa la fidelización antes de sincronizar.',
      );
    }

    // Ventas identificadas y completadas (no anuladas/devueltas), ordenadas por
    // cliente y fecha. El "Consumidor Final" (222222222222) no acumula.
    const sales = await this.prisma.sale.findMany({
      where: {
        customerId: { not: null },
        saleStatus: { notIn: ['CANCELADA', 'RECHAZADA', 'DEVUELTA'] as any },
        local: { is: { companyId: user.companyId } },
        customer: { is: { document: { not: '222222222222' } } },
      },
      select: { customerId: true, saleDate: true },
      orderBy: [{ customerId: 'asc' }, { saleDate: 'asc' }],
    });

    // Reproduce el historial por cliente. Al llegar al tope, el cliente queda
    // "graduado" (completed) y ya no acumula (fidelización solo para los
    // primeros cortes).
    const state = new Map<
      number,
      { stamps: number; last: Date | null; completed: boolean }
    >();
    for (const s of sales) {
      const cid = s.customerId as number;
      const cur = state.get(cid) || { stamps: 0, last: null, completed: false };
      if (cur.completed) {
        state.set(cid, { ...cur, last: new Date(s.saleDate) });
        continue;
      }
      const r = applyLoyaltyVisit(
        company as any,
        {
          loyaltyStamps: cur.stamps,
          loyaltyLastVisit: cur.last,
          loyaltyCompleted: false,
        },
        new Date(s.saleDate),
      );
      state.set(cid, {
        stamps: r.newCount,
        last: new Date(s.saleDate),
        completed: r.completed,
      });
    }

    // Reinicia a cero los clientes de la empresa que no tuvieron ventas (para
    // que un re-cálculo sea consistente) y aplica el estado calculado.
    const ops: any[] = [];
    for (const [cid, st] of state) {
      ops.push(
        this.prisma.customer.update({
          where: { id: cid },
          data: {
            loyaltyStamps: st.stamps,
            loyaltyLastVisit: st.last,
            loyaltyCompleted: st.completed,
          },
        }),
      );
    }

    // Ejecuta en lotes para no saturar la conexión.
    const chunkSize = 100;
    for (let i = 0; i < ops.length; i += chunkSize) {
      await this.prisma.$transaction(ops.slice(i, i + chunkSize));
    }

    return {
      success: true,
      message: 'Fidelización sincronizada con las ventas',
      data: {
        customersUpdated: state.size,
        salesProcessed: sales.length,
      },
    };
  }

  // Configuración fiscal (IVA / datos para facturar).
  async updateFiscal(user: any, dto: any) {
    const data: any = {};
    if (typeof dto.responsableIVA === 'boolean')
      data.responsableIVA = dto.responsableIVA;
    if (typeof dto.preciosIncluyenIVA === 'boolean')
      data.preciosIncluyenIVA = dto.preciosIncluyenIVA;
    if (dto.defaultTaxRate != null) {
      const r = Math.min(100, Math.max(0, Number(dto.defaultTaxRate) || 0));
      data.defaultTaxRate = r;
    }
    if (dto.businessName !== undefined) data.businessName = dto.businessName || null;
    if (dto.dv !== undefined) data.dv = dto.dv || null;
    if (dto.personType !== undefined) data.personType = dto.personType || null;
    if (dto.taxRegime !== undefined) data.taxRegime = dto.taxRegime || null;
    if (dto.fiscalAddress !== undefined)
      data.fiscalAddress = dto.fiscalAddress || null;
    if (dto.fiscalCity !== undefined) data.fiscalCity = dto.fiscalCity || null;

    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data,
      select: {
        responsableIVA: true,
        preciosIncluyenIVA: true,
        defaultTaxRate: true,
        businessName: true,
        dv: true,
        personType: true,
        taxRegime: true,
        fiscalAddress: true,
        fiscalCity: true,
      },
    });
    return { success: true, data: company };
  }

  // Política de caja: exigir "abrir el día" (caja) para poder vender.
  // Recordatorios de crédito (fiado) por correo al cliente: interruptor global
  // de la empresa + días de antelación del aviso antes de que venza la cuota.
  async updateCreditReminders(
    user: any,
    dto: { creditRemindersEnabled?: boolean; creditReminderDaysBefore?: number },
  ) {
    const data: any = {};
    if (typeof dto.creditRemindersEnabled === 'boolean') {
      data.creditRemindersEnabled = dto.creditRemindersEnabled;
    }
    if (dto.creditReminderDaysBefore != null) {
      data.creditReminderDaysBefore = Math.min(
        60,
        Math.max(0, Math.floor(Number(dto.creditReminderDaysBefore) || 0)),
      );
    }
    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data,
      select: {
        creditRemindersEnabled: true,
        creditReminderDaysBefore: true,
      },
    });
    return { success: true, data: company };
  }

  async updateCashPolicy(user: any, requireCashOpen: boolean) {
    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data: { requireCashOpen: !!requireCashOpen },
      select: { requireCashOpen: true },
    });
    return { success: true, data: company };
  }

  // Interruptor de la sección Contabilidad (activos fijos, etc.).
  async updateAccountingEnabled(user: any, enabled: boolean) {
    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data: { accountingEnabled: !!enabled },
      select: { accountingEnabled: true },
    });
    return { success: true, data: company };
  }

  // Base contable de los reportes: CASH (caja) o ACCRUAL (causación).
  async updateAccountingBasis(user: any, basis: string) {
    const value = String(basis || '').toUpperCase();
    if (!['CASH', 'ACCRUAL'].includes(value)) {
      throw new BadRequestException('Base contable no válida.');
    }
    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data: { accountingBasis: value },
      select: { accountingBasis: true },
    });
    return { success: true, data: company };
  }

  // Cierre de periodo: fija (o reabre) la fecha hasta la cual los libros están
  // cerrados. date = null reabre todo.
  async updateBooksClose(user: any, date: string | null) {
    const value = date ? new Date(date) : null;
    if (date && Number.isNaN(value?.getTime())) {
      throw new BadRequestException('Fecha de cierre no válida.');
    }
    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data: { booksClosedUntil: value },
      select: { booksClosedUntil: true },
    });
    return { success: true, data: company };
  }

  // Tema de diseño del panel/CRM (colores). Solo valores permitidos.
  // Apariencia POR LOCAL: si se resuelve una sede (el admin la suya; el dueño la
  // que elija), se guarda en ESE local y no afecta a los demás. Sin sede (dueño
  // en "General") se guarda en la empresa, que es el valor por defecto.
  // ───────── Notificaciones (recordatorios/confirmaciones) POR LOCAL ─────────
  // Recordatorios: para TODOS los negocios (citas por correo/WhatsApp, fiado por
  // correo). Confirmaciones: SOLO citas (WhatsApp 1h antes, con enlace).
  // Cada sede es independiente. El dueño configura la sede que elija (localId);
  // un administrador de sede, solo la suya.
  private notifyAccessibleLocals(
    accessible: number[] | null,
    locals: { id: number; name: string }[],
  ) {
    if (accessible === null) return locals;
    return locals.filter((l) => accessible.includes(l.id));
  }

  async getNotifySettings(user: any, localId?: any) {
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: { creditRemindersEnabled: true, type: true },
    });
    const allLocals = await this.prisma.local.findMany({
      where: { companyId: user.companyId, status: { not: 'ELIMINADO' as any } },
      select: { id: true, name: true, notifyConfig: true },
      orderBy: { id: 'asc' },
    });
    const accessible = await getAccessibleLocalIds(this.prisma, user);
    const visible = this.notifyAccessibleLocals(
      accessible,
      allLocals.map((l) => ({ id: l.id, name: l.name })),
    );

    // Sede objetivo: el administrador → la suya; el dueño → la elegida o la 1ª.
    let targetId: number | null = null;
    if (accessible === null) {
      targetId =
        localId && /^\d+$/.test(String(localId))
          ? Number(localId)
          : (visible[0]?.id ?? null);
    } else {
      const reqId =
        localId && /^\d+$/.test(String(localId)) ? Number(localId) : null;
      targetId =
        reqId && accessible.includes(reqId) ? reqId : (visible[0]?.id ?? null);
    }

    const target = allLocals.find((l) => l.id === targetId) || null;
    const config = resolveLocalNotify(target?.notifyConfig, {
      creditRemindersEnabled: company?.creditRemindersEnabled,
    });
    return {
      success: true,
      data: {
        localId: targetId,
        locals: visible,
        config,
        businessType: company?.type || null,
      },
    };
  }

  async updateNotifySettings(user: any, localId: any, patch: any) {
    const accessible = await getAccessibleLocalIds(this.prisma, user);
    let targetId: number | null;
    if (accessible === null) {
      targetId =
        localId && /^\d+$/.test(String(localId)) ? Number(localId) : null;
      if (targetId == null) {
        const first = await this.prisma.local.findFirst({
          where: { companyId: user.companyId },
          orderBy: { id: 'asc' },
          select: { id: true },
        });
        targetId = first?.id ?? null;
      }
    } else {
      const reqId =
        localId && /^\d+$/.test(String(localId)) ? Number(localId) : null;
      targetId =
        reqId && accessible.includes(reqId) ? reqId : (accessible[0] ?? null);
    }
    if (targetId == null) {
      throw new BadRequestException('No hay una sede para configurar.');
    }

    const local = await this.prisma.local.findFirst({
      where: { id: targetId, companyId: user.companyId },
      select: { notifyConfig: true },
    });
    if (!local) throw new NotFoundException('Sede no encontrada.');

    const merged = mergeLocalNotify(local.notifyConfig, patch);
    await this.prisma.local.update({
      where: { id: targetId },
      data: { notifyConfig: merged as any },
    });
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: { creditRemindersEnabled: true },
    });
    return {
      success: true,
      data: {
        localId: targetId,
        config: resolveLocalNotify(merged, {
          creditRemindersEnabled: company?.creditRemindersEnabled,
        }),
      },
    };
  }

  async updateCrmTheme(user: any, theme: string, localId?: any) {
    const allowed = [
      'orange',
      'blue',
      'emerald',
      'rose',
      'violet',
      'cyan',
      'graphite',
      'indigo',
      'wine',
      'midnight',
      'teal',
      'gold',
      'forest',
      'coffee',
      'onyx',
    ];
    const value = allowed.includes(theme) ? theme : 'orange';
    const settingsLocal = await this.resolveSettingsLocal(user, localId);
    if (settingsLocal != null) {
      const res = await this.prisma.local.updateMany({
        where: { id: settingsLocal, companyId: user.companyId },
        data: { crmTheme: value },
      });
      if (res.count > 0) {
        return { success: true, data: { crmTheme: value, localId: settingsLocal } };
      }
    }
    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data: { crmTheme: value },
      select: { crmTheme: true },
    });
    return { success: true, data: { ...company, localId: null } };
  }

  async updateCrmFont(user: any, font: string, localId?: any) {
    const allowed = [
      'system',
      'inter',
      'roboto',
      'poppins',
      'montserrat',
      'opensans',
      'lato',
      'nunito',
      'dmsans',
      'worksans',
      'jakarta',
    ];
    const value = allowed.includes(font) ? font : 'system';
    const settingsLocal = await this.resolveSettingsLocal(user, localId);
    if (settingsLocal != null) {
      const res = await this.prisma.local.updateMany({
        where: { id: settingsLocal, companyId: user.companyId },
        data: { crmFont: value },
      });
      if (res.count > 0) {
        return { success: true, data: { crmFont: value, localId: settingsLocal } };
      }
    }
    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data: { crmFont: value },
      select: { crmFont: true },
    });
    return { success: true, data: { ...company, localId: null } };
  }

  async updateLoyalty(
    user: any,
    dto: {
      loyaltyEnabled?: boolean;
      loyaltyTier1Visits?: number;
      loyaltyTier1Percent?: number;
      loyaltyTier2Visits?: number;
      loyaltyTier2Percent?: number;
      loyaltyMaxDays?: number;
      // legado
      loyaltyStampsRequired?: number;
      loyaltyReward?: string;
    },
  ) {
    const data: any = {};
    const int = (v: any, min: number, max: number, def: number) =>
      Math.min(max, Math.max(min, Math.floor(Number(v) || def)));

    if (typeof dto.loyaltyEnabled === 'boolean') {
      data.loyaltyEnabled = dto.loyaltyEnabled;
    }
    if (dto.loyaltyTier1Visits != null)
      data.loyaltyTier1Visits = int(dto.loyaltyTier1Visits, 1, 99, 4);
    if (dto.loyaltyTier1Percent != null)
      data.loyaltyTier1Percent = int(dto.loyaltyTier1Percent, 0, 100, 50);
    if (dto.loyaltyTier2Visits != null)
      data.loyaltyTier2Visits = int(dto.loyaltyTier2Visits, 1, 99, 8);
    if (dto.loyaltyTier2Percent != null)
      data.loyaltyTier2Percent = int(dto.loyaltyTier2Percent, 0, 100, 100);
    if (dto.loyaltyMaxDays != null)
      data.loyaltyMaxDays = int(dto.loyaltyMaxDays, 1, 365, 25);
    if (dto.loyaltyStampsRequired != null) {
      data.loyaltyStampsRequired = Math.max(
        1,
        Math.floor(Number(dto.loyaltyStampsRequired) || 10),
      );
    }
    if (typeof dto.loyaltyReward === 'string') {
      data.loyaltyReward = dto.loyaltyReward.trim() || '1 servicio gratis';
    }

    const company = await this.prisma.company.update({
      where: { id: user.companyId },
      data,
      select: {
        loyaltyEnabled: true,
        loyaltyTier1Visits: true,
        loyaltyTier1Percent: true,
        loyaltyTier2Visits: true,
        loyaltyTier2Percent: true,
        loyaltyMaxDays: true,
      },
    });
    return { success: true, data: company };
  }

  // AVISO DE VENCIMIENTO (cada día). El bloqueo por impago ahora es EN TIEMPO
  // REAL (muro de pago in-app + SubscriptionInterceptor que rechaza escrituras
  // cuando paidUntil < ahora), estilo Alegra/Siigo/Treinta: la empresa vencida
  // NO se pone INACTIVO (así el dueño puede entrar y ver cómo pagar). El estado
  // INACTIVO queda solo para la suspensión MANUAL desde la plataforma. Las
  // empresas sin paidUntil (null) no se ven afectadas (control manual).
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async autoSuspendOverdue() {
    const now = new Date();

    const overdue = await this.prisma.company.findMany({
      where: { status: Status.ACTIVO, paidUntil: { lt: now } },
      select: {
        id: true,
        name: true,
        monthlyPrice: true,
        paidUntil: true,
        users: {
          where: {
            role: Role.SUPER_ADMIN,
            status: { not: Status.ELIMINADO },
          },
          select: { email: true, name: true },
          take: 1,
        },
      },
    });

    if (overdue.length === 0) return;

    // Aviso "venció, realiza el pago" al dueño (ya NO se suspende automáticamente).
    for (const c of overdue) {
      const owner = c.users[0];
      if (!owner?.email || !c.paidUntil) continue;
      const days = this.daysBetween(now, c.paidUntil); // negativo (ya venció)
      void this.mail
        .sendRenewalReminder(owner.email, {
          ownerName: owner.name,
          companyName: c.name,
          paidUntil: c.paidUntil,
          daysLeft: days,
          price: c.monthlyPrice,
          whatsappUrl: this.buildRenewalWa(c.name, true),
        })
        .catch((e) =>
          this.logger.warn(
            `No se pudo enviar aviso de vencimiento a ${owner.email}: ${e?.message || e}`,
          ),
        );
    }
  }

  // RECORDATORIO PREVIO: cada día se avisa al dueño de las empresas cuyo plan
  // está por vencer (7, 3 y 1 días antes). Solo empresas activas con paidUntil.
  @Cron(CronExpression.EVERY_DAY_AT_9AM)
  async sendRenewalReminders() {
    const REMIND_DAYS = new Set([7, 3, 1]);
    const now = new Date();

    const companies = await this.prisma.company.findMany({
      where: { status: Status.ACTIVO, paidUntil: { not: null } },
      select: {
        id: true,
        name: true,
        monthlyPrice: true,
        paidUntil: true,
        users: {
          where: {
            role: Role.SUPER_ADMIN,
            status: { not: Status.ELIMINADO },
          },
          select: { email: true, name: true },
          take: 1,
        },
      },
    });

    let sent = 0;
    for (const c of companies) {
      if (!c.paidUntil) continue;
      const days = this.daysBetween(now, c.paidUntil);
      if (!REMIND_DAYS.has(days)) continue; // solo en 7 / 3 / 1 días antes
      const owner = c.users[0];
      if (!owner?.email) continue;
      try {
        await this.mail.sendRenewalReminder(owner.email, {
          ownerName: owner.name,
          companyName: c.name,
          paidUntil: c.paidUntil,
          daysLeft: days,
          price: c.monthlyPrice,
          whatsappUrl: this.buildRenewalWa(c.name, false),
        });
        sent++;
      } catch (e: any) {
        this.logger.warn(
          `No se pudo enviar recordatorio a ${owner.email}: ${e?.message || e}`,
        );
      }
    }

    if (sent > 0) {
      this.logger.log(`Recordatorios de renovación enviados: ${sent}.`);
    }
  }

  // Diferencia en días calendario (fecha - hoy). Negativo si ya pasó.
  private daysBetween(now: Date, target: Date | string): number {
    const t = new Date(target);
    const a = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const b = new Date(t.getFullYear(), t.getMonth(), t.getDate());
    return Math.round((b.getTime() - a.getTime()) / 86_400_000);
  }

  // Enlace de WhatsApp a Pegazo con el mensaje de renovación ya armado.
  private buildRenewalWa(companyName: string, expired: boolean): string {
    const nombre = companyName || 'mi negocio';
    const msg = expired
      ? `Hola, soy de "${nombre}" y quiero renovar mi plan de Pegazo (ya venció).`
      : `Hola, soy de "${nombre}" y quiero renovar mi plan de Pegazo antes de que venza.`;
    return `https://wa.me/573186356609?text=${encodeURIComponent(msg)}`;
  }

  // RESUMEN GLOBAL DE PLATAFORMA (para el dashboard del SUPER_PLATFORM_ADMIN)
  async platformOverview(user: any) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }

    const now = new Date();

    const [companies, totalUsers, totalLocals] = await this.prisma.$transaction([
      this.prisma.company.findMany({
        where: { status: { not: Status.ELIMINADO } },
        select: {
          id: true,
          name: true,
          status: true,
          type: true,
          plan: true,
          paidUntil: true,
          startDate: true,
          createdAt: true,
          monthlyPrice: true,
          discountedPrice: true,
          discountUntil: true,
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.user.count({ where: { status: { not: Status.ELIMINADO } } }),
      this.prisma.local.count({
        where: { status: { not: Status.ELIMINADO } },
      }),
    ]);

    const active = companies.filter((c) => c.status === Status.ACTIVO).length;
    const suspended = companies.filter(
      (c) => c.status === Status.INACTIVO,
    ).length;
    const pending = companies.filter(
      (c) => c.status === Status.PENDIENTE,
    ).length;
    const overdue = companies.filter(
      (c) => c.paidUntil && new Date(c.paidUntil) < now,
    ).length;

    // Precio efectivo/mes: si hay descuento vigente se usa ese, si no el normal.
    const effPrice = (c: (typeof companies)[number]) => {
      if (
        c.discountedPrice != null &&
        c.discountUntil &&
        new Date(c.discountUntil) > now
      ) {
        return c.discountedPrice;
      }
      return c.monthlyPrice ?? 0;
    };

    // MRR = ingreso recurrente mensual de las empresas ACTIVAS.
    const mrr = companies
      .filter((c) => c.status === Status.ACTIVO)
      .reduce((sum, c) => sum + effPrice(c), 0);
    const arr = mrr * 12;

    // Ingreso en riesgo: empresas vencidas (paidUntil pasado) que aún no se
    // suspenden o que ya cayeron por impago.
    const revenueAtRisk = companies
      .filter((c) => c.paidUntil && new Date(c.paidUntil) < now)
      .reduce((sum, c) => sum + effPrice(c), 0);

    // Desglose por tipo de negocio (solo cuenta las que dejan ingreso/activas
    // no; aquí contamos todas las no eliminadas para ver la mezcla del portafolio).
    const byTypeMap = new Map<string, number>();
    for (const c of companies) {
      byTypeMap.set(c.type, (byTypeMap.get(c.type) ?? 0) + 1);
    }
    const byType = [...byTypeMap.entries()]
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count);

    // Desglose por plan (null -> "Sin plan").
    const byPlanMap = new Map<string, number>();
    for (const c of companies) {
      const key = c.plan || 'Sin plan';
      byPlanMap.set(key, (byPlanMap.get(key) ?? 0) + 1);
    }
    const byPlan = [...byPlanMap.entries()]
      .map(([plan, count]) => ({ plan, count }))
      .sort((a, b) => b.count - a.count);

    // Crecimiento: altas por mes en los últimos 6 meses (por startDate o, si no,
    // createdAt). Se devuelven ordenadas del mes más antiguo al actual.
    const months: { key: string; label: string; count: number }[] = [];
    const monthLabels = [
      'Ene',
      'Feb',
      'Mar',
      'Abr',
      'May',
      'Jun',
      'Jul',
      'Ago',
      'Sep',
      'Oct',
      'Nov',
      'Dic',
    ];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      months.push({
        key,
        label: `${monthLabels[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`,
        count: 0,
      });
    }
    for (const c of companies) {
      const created = c.startDate ?? c.createdAt;
      if (!created) continue;
      const d = new Date(created);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const bucket = months.find((m) => m.key === key);
      if (bucket) bucket.count += 1;
    }

    const expiringSoon = companies
      .filter((c) => {
        if (!c.paidUntil) return false;
        const diffDays =
          (new Date(c.paidUntil).getTime() - now.getTime()) / 86_400_000;
        return diffDays >= 0 && diffDays <= 7;
      })
      .map((c) => ({ id: c.id, name: c.name, paidUntil: c.paidUntil }));

    return {
      success: true,
      data: {
        totals: {
          companies: companies.length,
          active,
          suspended,
          pending,
          overdue,
          users: totalUsers,
          locals: totalLocals,
          mrr,
          arr,
          revenueAtRisk,
        },
        byType,
        byPlan,
        growth: months,
        expiringSoon,
      },
    };
  }

  // VISTA 360° de una empresa (para el rol plataforma): todo de un vistazo sin
  // impersonar — datos, plan/cobro, tienda, usuarios y ventas del mes.
  async companyDetail(user: any, id: number) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }

    const company = await this.prisma.company.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        logo: true,
        type: true,
        status: true,
        phone: true,
        email: true,
        manager: true,
        plan: true,
        selfRegistered: true,
        paidUntil: true,
        startDate: true,
        paymentDay: true,
        billingMode: true,
        createdAt: true,
        monthlyPrice: true,
        discountedPrice: true,
        discountUntil: true,
        enabledModules: true,
        // Resultado del asistente de alta "arma tu CRM" (JSON: wantsWebsite, at).
        onboarding: true,
        bankNotifyEnabled: true,
        electronicInvoicingEnabled: true,
        isTestCompany: true,
        wompiEnabled: true,
        wompiPublicKey: true,
        websiteEnabled: true,
        websiteName: true,
        domain: true,
        crmTheme: true,
      },
    });
    if (!company) throw new NotFoundException('Empresa no encontrada');

    const now = new Date();
    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [users, locals, salesMonth, salesMonthPaid, payments] =
      await Promise.all([
      this.prisma.user.findMany({
        where: { companyId: id, status: { not: Status.ELIMINADO } },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          status: true,
          localId: true,
        },
        orderBy: [{ role: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.local.findMany({
        where: { companyId: id, status: { not: Status.ELIMINADO } },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.sale.aggregate({
        where: { local: { companyId: id }, createdAt: { gte: startMonth } },
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      this.prisma.sale.aggregate({
        where: {
          local: { companyId: id },
          createdAt: { gte: startMonth },
          paymentStatus: 'PAGADA' as any,
        },
        _sum: { totalAmount: true },
      }),
      this.prisma.companyPayment.findMany({
        where: { companyId: id },
        orderBy: { paidAt: 'desc' },
        take: 24,
      }),
    ]);

    // Próxima fecha de pago EFECTIVA (alineada al día de cobro, dinámica): los
    // "días restantes" y el estado cuentan hasta esa fecha del ciclo.
    const nextPaymentDate = effectiveNextPayment(
      company.paidUntil,
      company.startDate,
      company.paymentDay,
    );
    const daysLeft = daysUntilColombia(nextPaymentDate);

    return {
      success: true,
      data: {
        company,
        billing: {
          plan: company.plan,
          paidUntil: company.paidUntil,
          nextPaymentDate,
          daysLeft,
          overdue: daysLeft !== null && daysLeft < 0,
          monthlyPrice: company.monthlyPrice,
          discountedPrice: company.discountedPrice,
          discountUntil: company.discountUntil,
        },
        counts: {
          users: users.length,
          locals: locals.length,
        },
        locals,
        salesMonth: {
          count: salesMonth._count._all,
          total: salesMonth._sum.totalAmount || 0,
          paidTotal: salesMonthPaid._sum.totalAmount || 0,
        },
        users,
        payments: this.alignPaymentPeriods(
          payments,
          company.startDate,
          company.paymentDay,
        ),
        paymentsSummary: {
          totalPaid: payments.reduce((a, p) => a + (p.amount || 0), 0),
          count: payments.length,
          lastPaidAt: payments[0]?.paidAt ?? null,
        },
      },
    };
  }

  // Renovar/registrar el pago manual de una empresa: extiende paidUntil +N días
  // (por defecto 30) desde hoy o desde la fecha vigente si aún no ha vencido.
  // Suma `n` meses a una fecha anclando el día del mes a `day` (si viene), con
  // recorte al último día del mes (ej. día 31 en un mes de 30 -> 30).
  private addMonthsAnchored(base: Date, n: number, day?: number | null): Date {
    const d = new Date(base.getTime());
    const targetMonth = d.getUTCMonth() + n;
    const year = d.getUTCFullYear() + Math.floor(targetMonth / 12);
    const month = ((targetMonth % 12) + 12) % 12;
    const anchorDay = day && day >= 1 && day <= 31 ? day : d.getUTCDate();
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const dayOfMonth = Math.min(anchorDay, lastDay);
    return new Date(Date.UTC(year, month, dayOfMonth));
  }

  // Alinea las fechas del período cubierto de cada pago al DÍA DE COBRO, para que
  // el historial (p. ej. "→ 11/12") sea coherente con la próxima fecha efectiva
  // (→ 19/12). No cambia el registro en BD, solo lo que se muestra.
  private alignPaymentPeriods(
    payments: any[],
    startDate: Date | null,
    paymentDay: number | null,
  ): any[] {
    return (payments || []).map((p) => ({
      ...p,
      periodFrom: p.periodFrom
        ? effectiveNextPayment(p.periodFrom, startDate, paymentDay)
        : p.periodFrom,
      periodTo: p.periodTo
        ? effectiveNextPayment(p.periodTo, startDate, paymentDay)
        : p.periodTo,
    }));
  }

  // Registrar pago / renovar. Con `months` (recomendado) avanza `paidUntil`
  // por meses ANCLADOS al día de cobro (apto para pago adelantado: 1/3/6/12).
  // Con `days` (legado) avanza en días. Siempre extiende desde el mayor entre
  // paidUntil y hoy (no se pierde el tiempo ya pagado). Fija startDate/paymentDay
  // si faltan y reactiva si estaba suspendida.
  async renewCompany(
    user: any,
    id: number,
    opts:
      | {
          months?: number;
          days?: number;
          // Datos del pago para dejar historial (opcionales; si no vienen se
          // calculan con el precio de la empresa).
          unitPrice?: number;
          discountType?: 'AMOUNT' | 'PERCENT' | null;
          discountValue?: number;
          amount?: number;
          method?: string;
          note?: string;
          paidAt?: string | Date;
        }
      | number = {},
  ) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }
    // Compat: si llega un número, se interpreta como días (legado).
    const options =
      typeof opts === 'number' ? { days: opts } : opts || {};
    const months =
      options.months && options.months > 0 ? Math.floor(options.months) : null;
    const days =
      !months && options.days && options.days > 0
        ? Math.floor(options.days)
        : !months
          ? 30
          : null;

    const company = await this.prisma.company.findUnique({
      where: { id },
      select: {
        id: true,
        paidUntil: true,
        status: true,
        startDate: true,
        paymentDay: true,
        createdAt: true,
        monthlyPrice: true,
      },
    });
    if (!company) throw new NotFoundException('Empresa no encontrada');

    const now = new Date();
    const from =
      company.paidUntil && new Date(company.paidUntil) > now
        ? new Date(company.paidUntil)
        : now;

    // Día de cobro = SIEMPRE el día de "Cliente desde" (fuente de verdad del
    // ciclo). Si no hay inicio, cae al día guardado o, en última instancia, al de
    // hoy. Esto evita que un `paymentDay` viejo/desincronizado salte el ciclo.
    const startDate = company.startDate ?? company.createdAt ?? now;
    const billingDay = company.startDate
      ? new Date(company.startDate).getUTCDate()
      : (company.paymentDay ?? new Date(startDate).getUTCDate());

    // La fecha de pago SIEMPRE queda anclada al día de cobro (el ciclo):
    //  - por meses: addMonthsAnchored.
    //  - por días ("Días gratis"): se suman los días y se alinea al próximo día
    //    de cobro (ej. el 19), para que el "estado / días restantes" cuadre con
    //    el ciclo y no caiga en una fecha suelta.
    const paidUntil = months
      ? this.addMonthsAnchored(from, months, billingDay)
      : anchorToBillingDay(
          new Date(from.getTime() + (days as number) * 86_400_000),
          billingDay,
        );

    const updated = await this.prisma.company.update({
      where: { id },
      data: {
        paidUntil,
        // Deja organizada la suscripción: fecha de inicio y día de cobro. El día
        // se escribe SIEMPRE (autocorrige datos viejos desincronizados).
        ...(company.startDate ? {} : { startDate }),
        paymentDay: billingDay,
        // Si estaba suspendida (manual), al registrar pago se reactiva.
        ...(company.status === Status.INACTIVO && { status: Status.ACTIVO }),
      },
      select: {
        id: true,
        paidUntil: true,
        status: true,
        startDate: true,
        paymentDay: true,
      },
    });

    // Historial del pago: deja constancia de cuánto/cuántos meses/descuento/medio
    // y quién lo registró, junto con el período cubierto (de→hasta).
    const recordMonths =
      months ?? Math.max(1, Math.round((days as number) / 30));
    const unitPrice = Math.max(
      0,
      Math.round(
        Number(options.unitPrice ?? company.monthlyPrice ?? 0) || 0,
      ),
    );
    const gross = unitPrice * recordMonths;
    const discountType =
      options.discountType === 'AMOUNT' || options.discountType === 'PERCENT'
        ? options.discountType
        : null;
    const discountValue = Math.max(
      0,
      Math.round(Number(options.discountValue ?? 0) || 0),
    );
    const discountAmount =
      discountType === 'PERCENT'
        ? Math.round((gross * discountValue) / 100)
        : discountType === 'AMOUNT'
          ? discountValue
          : 0;
    const amount =
      options.amount != null && Number.isFinite(Number(options.amount))
        ? Math.max(0, Math.round(Number(options.amount)))
        : Math.max(0, gross - discountAmount);
    const method = options.method === 'EFECTIVO' ? 'EFECTIVO' : 'TRANSFERENCIA';
    const paidAt = options.paidAt ? new Date(options.paidAt) : now;

    const payment = await this.prisma.companyPayment.create({
      data: {
        companyId: id,
        months: recordMonths,
        unitPrice,
        gross,
        discountType,
        discountValue,
        amount,
        method,
        note: options.note ? String(options.note).trim() || null : null,
        paidAt,
        periodFrom: company.paidUntil ?? null,
        periodTo: paidUntil,
        registeredBy: user.id ?? null,
      },
    });

    return { success: true, data: { ...updated, payment } };
  }

  // Historial de pagos de una empresa (solo plataforma).
  async listCompanyPayments(user: any, id: number) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }
    const payments = await this.prisma.companyPayment.findMany({
      where: { companyId: id },
      orderBy: { paidAt: 'desc' },
    });
    const totalPaid = payments.reduce((a, p) => a + (p.amount || 0), 0);
    return {
      success: true,
      data: { payments, totalPaid, count: payments.length },
    };
  }

  // Días que faltan para el vencimiento, por FECHA de calendario: paidUntil se
  // guarda a medianoche UTC del día de vencimiento → se interpreta en UTC, y
  // "hoy" en zona Colombia. Así el día de vencimiento da 0 (vence hoy) y solo
  // pasa a negativo (vencida) al día siguiente. Consistente con el muro y el
  // banner del front.
  private daysLeftColombia(paidUntil: Date | null): number | null {
    if (!paidUntil) return null;
    const p = new Date(paidUntil);
    const b = Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate());
    const todayStr = new Date().toLocaleDateString('en-CA', {
      timeZone: 'America/Bogota',
    });
    const [ty, tm, td] = todayStr.split('-').map(Number);
    const a = Date.UTC(ty, tm - 1, td);
    return Math.round((b - a) / 86_400_000);
  }

  // Suscripción del PROPIO dueño (dashboard → Facturación). Estado de cobro +
  // historial de pagos de SU empresa. No requiere rol plataforma (lo ve el
  // SUPER_ADMIN/ADMIN de la empresa, scopeado a su companyId).
  // Fecha a mostrar como "Próximo pago". Si la empresa YA pagó (tiene paidUntil),
  // es la fecha pagada alineada a su día de cobro (dinámica). Si AÚN no ha pagado
  // (negocio recién registrado, sin paidUntil), el próximo pago es su FECHA DE
  // REGISTRO: el primer pago está pendiente para activar; si esa fecha ya pasó, el
  // módulo lo refleja como vencido. Mantiene el módulo conectado con el estado real.
  private resolveNextPaymentDate(
    paidUntil: Date | null | undefined,
    startDate: Date | null | undefined,
    paymentDay: number | null | undefined,
  ): Date | null {
    const paid = effectiveNextPayment(paidUntil, startDate, paymentDay);
    if (paid) return paid;
    return startDate ? new Date(startDate) : null;
  }

  async getOwnSubscription(user: any) {
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        name: true,
        status: true,
        plan: true,
        billingMode: true,
        monthlyPrice: true,
        startDate: true,
        paymentDay: true,
        paidUntil: true,
      },
    });
    if (!company) throw new NotFoundException('Empresa no encontrada');

    const payments = await this.prisma.companyPayment.findMany({
      where: { companyId: user.companyId },
      orderBy: { paidAt: 'desc' },
    });
    // Valor a pagar: el precio pactado de la empresa (monthlyPrice) o, si aún no
    // tiene uno (p. ej. negocio auto-registrado antes de su primer pago), el
    // precio de SU PLAN tomado de la config dinámica de planes (PlanConfig,
    // editable en SUPER_PLATFORM). Así el módulo queda CONECTADO con el plan.
    const monthlyPrice =
      company.monthlyPrice ?? this.plansConfig.priceOf(company.plan) ?? null;
    // Próxima fecha de pago EFECTIVA: la fecha pagada alineada al día de cobro
    // (dinámica: si cambia el día de cobro, se recalcula sin re-registrar).
    const nextPaymentDate = this.resolveNextPaymentDate(
      company.paidUntil,
      company.startDate,
      company.paymentDay,
    );
    const daysLeft = daysUntilColombia(nextPaymentDate);

    return {
      success: true,
      data: {
        name: company.name,
        status: company.status,
        plan: company.plan,
        planName: this.plansConfig.planName(company.plan),
        billingMode: company.billingMode,
        monthlyPrice,
        startDate: company.startDate,
        paymentDay: company.paymentDay,
        paidUntil: company.paidUntil,
        nextPaymentDate,
        daysLeft,
        overdue: daysLeft !== null && daysLeft < 0,
        payments: this.alignPaymentPeriods(
          payments,
          company.startDate,
          company.paymentDay,
        ),
        totalPaid: payments.reduce((a, p) => a + (p.amount || 0), 0),
        totalMonths: payments.reduce((a, p) => a + (p.months || 0), 0),
        count: payments.length,
      },
    };
  }

  // AUDITORÍA GLOBAL: últimos accesos de soporte (impersonaciones).
  async platformAudit(user: any, query: any = {}) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }
    const take = Math.min(Number(query.limit) || 50, 200);
    const logs = await this.prisma.impersonationLog.findMany({
      orderBy: { createdAt: 'desc' },
      take,
    });
    return { success: true, data: logs };
  }

  // ACTIVIDAD GLOBAL: últimos movimientos (creado/editado/eliminado) de TODAS
  // las empresas, con el nombre de la empresa resuelto.
  async platformActivity(user: any, query: any = {}) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }
    const take = Math.min(Number(query.limit) || 60, 200);
    const where: any = {};
    if (query.companyId) where.companyId = Number(query.companyId);
    if (query.entity) where.entity = String(query.entity);

    const logs = await this.prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        entity: true,
        entityId: true,
        action: true,
        userName: true,
        companyId: true,
        createdAt: true,
      },
    });

    const companyIds = [...new Set(logs.map((l) => l.companyId))];
    const companies = await this.prisma.company.findMany({
      where: { id: { in: companyIds } },
      select: { id: true, name: true },
    });
    const nameById = new Map(companies.map((c) => [c.id, c.name]));

    return {
      success: true,
      data: logs.map((l) => ({
        ...l,
        companyName: nameById.get(l.companyId) || `#${l.companyId}`,
      })),
    };
  }

  // LISTADO GLOBAL
  async findAllPaginated(user: any, query: any) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }

    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    const where: any = {
      status: { not: Status.ELIMINADO },
    };

    if (query.name) {
      where.name = { contains: query.name, mode: 'insensitive' };
    }

    if (query.type) {
      where.type = query.type;
    }

    if (query.manager) {
      where.manager = { contains: query.manager, mode: 'insensitive' };
    }

    if (query.phone) {
      where.phone = { contains: query.phone, mode: 'insensitive' };
    }

    if (query.status) {
      const status = query.status.toUpperCase();
      if (Object.values(Status).includes(status)) {
        where.status = status;
      }
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.company.findMany({
        where,
        include: {
          // Solo el administrador inicial (SUPER_ADMIN) y sin exponer contraseñas.
          users: {
            where: { role: Role.SUPER_ADMIN, status: { not: Status.ELIMINADO } },
            select: { id: true, email: true, name: true },
            orderBy: { id: 'asc' },
            take: 1,
          },
        },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.company.count({ where }),
    ]);

    // Se aplana el correo de acceso del administrador para el listado.
    const data = items.map(({ users, ...company }) => ({
      ...company,
      adminEmail: users[0]?.email ?? null,
      adminName: users[0]?.name ?? null,
    }));

    return {
      success: true,
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // OBTENER UNA EMPRESA
  async findOne(id: number, user: any) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }

    const company = await this.prisma.company.findUnique({
      where: { id },
      include: {
        users: {
          where: { role: Role.SUPER_ADMIN, status: { not: Status.ELIMINADO } },
          select: { id: true, email: true, name: true },
          orderBy: { id: 'asc' },
          take: 1,
        },
      },
    });

    if (!company) {
      throw new NotFoundException('Empresa no encontrada');
    }

    const { users, ...rest } = company;

    return {
      success: true,
      data: {
        ...rest,
        adminEmail: users[0]?.email ?? null,
        adminName: users[0]?.name ?? null,
      },
    };
  }

  // CREAR EMPRESA
  // El tipo de negocio es válido si es uno de los 17 base (enum) o si existe y
  // está activo en BusinessTypeConfig (tipos creados por la plataforma).
  async assertBusinessType(type?: string) {
    if (!type) return;
    const cfg = await this.prisma.businessTypeConfig.findUnique({
      where: { type },
      select: { active: true },
    });
    // Si hay fila de config, manda su estado (un tipo desactivado queda
    // inválido). Sin fila, se acepta solo si es uno de los base del enum.
    if (cfg) {
      if (!cfg.active) throw new BadRequestException('Tipo de negocio no válido.');
      return;
    }
    if ((Object.values(BusinessType) as string[]).includes(type)) return;
    throw new BadRequestException('Tipo de negocio no válido.');
  }

  // Convierte los defaults del tipo (JSON) en campos válidos de Company para el
  // create. Solo se aceptan campos conocidos y con el tipo correcto.
  private async companyDefaultsForType(type?: string) {
    if (!type) return {};
    const cfg = await this.prisma.businessTypeConfig.findUnique({
      where: { type },
      select: { defaults: true, active: true },
    });
    const d: any =
      cfg && cfg.active && cfg.defaults ? (cfg.defaults as any) : {};
    const out: any = {};
    if (typeof d.requireCashOpen === 'boolean')
      out.requireCashOpen = d.requireCashOpen;
    if (typeof d.loyaltyEnabled === 'boolean')
      out.loyaltyEnabled = d.loyaltyEnabled;
    if (Number.isInteger(d.openHour) && d.openHour >= 0 && d.openHour <= 23)
      out.openHour = d.openHour;
    if (Number.isInteger(d.closeHour) && d.closeHour >= 0 && d.closeHour <= 23)
      out.closeHour = d.closeHour;
    return out;
  }

  async create(dto: CreateCompanyDto, user: any) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }
    await this.assertBusinessType(dto.type);

    // Si se van a crear credenciales de administrador, validar el correo antes
    // (email es único global) y preparar el hash fuera de la transacción.
    let adminData: {
      email: string;
      password: string;
      name: string;
    } | null = null;

    if (dto.adminEmail && dto.adminPassword) {
      const exists = await this.prisma.user.findUnique({
        where: { email: dto.adminEmail },
      });
      if (exists) {
        throw new ConflictException(
          'Ya existe un usuario con ese correo. Usa otro para el administrador.',
        );
      }

      adminData = {
        email: dto.adminEmail,
        password: await bcrypt.hash(dto.adminPassword, 10),
        name: dto.adminName?.trim() || 'Administrador',
      };
    }

    // Valores por defecto del TIPO (BusinessTypeConfig.defaults): se aplican al
    // crear la empresa (horario, exigir caja, fidelización). Editables luego.
    const typeDefaults = await this.companyDefaultsForType(dto.type);

    // Empresa + su usuario administrador (SUPER_ADMIN) de forma atómica: si algo
    // falla, no queda una empresa sin acceso ni un usuario huérfano.
    const result = await this.prisma.$transaction(async (tx) => {
      const company = await tx.company.create({
        data: {
          name: dto.name,
          logo: dto.logo,
          phone: dto.phone,
          manager: dto.manager,
          type: dto.type,
          status: dto.status ?? Status.ACTIVO,
          plan: dto.plan ?? null,
          billingMode: dto.billingMode === 'paquete' ? 'paquete' : 'mensual',
          ...(dto.monthlyPrice != null && { monthlyPrice: Number(dto.monthlyPrice) }),
          ...(dto.paymentDay != null && { paymentDay: Number(dto.paymentDay) }),
          paidUntil: dto.paidUntil ? new Date(dto.paidUntil) : null,
          startDate: dto.startDate ? new Date(dto.startDate) : null,
          ...typeDefaults,
          ...(dto.domain !== undefined && { domain: dto.domain || null }),
          ...(dto.websiteEnabled !== undefined && {
            websiteEnabled: dto.websiteEnabled,
          }),
          // Facturación electrónica DIAN: opcional desde el alta. Si no viene,
          // queda en false (schema) y la empresa no ve nada relacionado.
          ...(dto.electronicInvoicingEnabled !== undefined && {
            electronicInvoicingEnabled: dto.electronicInvoicingEnabled,
          }),
          ...(dto.isTestCompany !== undefined && {
            isTestCompany: dto.isTestCompany,
          }),
        },
      });

      let admin: { id: number; email: string; name: string } | null = null;

      if (adminData) {
        admin = await tx.user.create({
          data: {
            email: adminData.email,
            password: adminData.password,
            name: adminData.name,
            role: Role.SUPER_ADMIN,
            status: Status.ACTIVO,
            companyId: company.id,
          },
          select: { id: true, email: true, name: true },
        });
      }

      return { company, admin };
    });

    return {
      success: true,
      message: adminData
        ? 'Empresa y administrador creados correctamente'
        : 'Empresa creada correctamente',
      data: result.company,
      admin: result.admin,
    };
  }

  // ACTUALIZAR EMPRESA
  async update(id: number, dto: UpdateCompanyDto, user: any) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }

    const found = await this.prisma.company.findUnique({
      where: { id },
    });

    if (!found) {
      throw new NotFoundException('Empresa no encontrada');
    }

    // El estado se valida IGUAL que en el endpoint dedicado setStatus
    // (PATCH :id/status): único camino de verdad. Solo ACTIVO/INACTIVO y nunca
    // se toca una empresa ELIMINADO (ni para revivirla ni para re-eliminarla).
    if (dto.status !== undefined) {
      if (dto.status !== Status.ACTIVO && dto.status !== Status.INACTIVO) {
        throw new ForbiddenException('Estado no válido');
      }
      if (found.status === Status.ELIMINADO) {
        throw new ForbiddenException(
          'No se puede cambiar el estado de una empresa eliminada.',
        );
      }
    }

    await this.assertBusinessType(dto.type);

    // Dominio de la tienda: se normaliza (sin protocolo, sin www, sin puerto)
    // y se comprueba que no lo esté usando otra empresa, porque es la clave
    // con la que la tienda sabe de quién es cada visita.
    let domain: string | null | undefined;

    if (dto.domain !== undefined) {
      domain = dto.domain
        ? dto.domain
            .trim()
            .replace(/^https?:\/\//, '')
            .split('/')[0]
            .split(':')[0]
            .replace(/^www\./, '')
            .toLowerCase()
        : null;

      if (domain) {
        const taken = await this.prisma.company.findFirst({
          where: { domain, NOT: { id } },
          select: { id: true, name: true },
        });

        if (taken) {
          throw new ConflictException(
            `El dominio ${domain} ya lo usa la empresa ${taken.name}.`,
          );
        }
      }
    }

    // Consignaciones: al activar por primera vez, generamos el token del webhook.
    const bankPatch: any = {};
    if (dto.bankNotifyEnabled !== undefined) {
      bankPatch.bankNotifyEnabled = dto.bankNotifyEnabled;
      if (dto.bankNotifyEnabled && !found.bankNotifyToken) {
        bankPatch.bankNotifyToken = randomBytes(24).toString('hex');
      }
    }

    const updated = await this.prisma.company.update({
      where: { id },
      data: {
        ...bankPatch,
        ...(dto.electronicInvoicingEnabled !== undefined && {
          electronicInvoicingEnabled: dto.electronicInvoicingEnabled,
        }),
        ...(dto.isTestCompany !== undefined && {
          isTestCompany: dto.isTestCompany,
        }),
        ...(dto.crmTheme !== undefined && { crmTheme: dto.crmTheme }),
        ...(dto.crmFont !== undefined && { crmFont: dto.crmFont }),
        ...(dto.cycleStartDay !== undefined && {
          cycleStartDay:
            Number(dto.cycleStartDay) >= 1 && Number(dto.cycleStartDay) <= 28
              ? Number(dto.cycleStartDay)
              : 1,
        }),
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.logo !== undefined && { logo: dto.logo }),
        ...(dto.phone !== undefined && { phone: dto.phone }),
        ...(dto.manager !== undefined && { manager: dto.manager }),
        ...(dto.type !== undefined && { type: dto.type }),
        ...(dto.status !== undefined && { status: dto.status }),
        ...(dto.plan !== undefined && { plan: dto.plan || null }),
        ...(dto.selfRegistered !== undefined && {
          selfRegistered: dto.selfRegistered,
        }),
        ...(dto.billingMode !== undefined && {
          billingMode: dto.billingMode === 'paquete' ? 'paquete' : 'mensual',
        }),
        ...(dto.paidUntil !== undefined && {
          paidUntil: dto.paidUntil ? new Date(dto.paidUntil) : null,
        }),
        ...(dto.startDate !== undefined && {
          startDate: dto.startDate ? new Date(dto.startDate) : null,
        }),
        ...(domain !== undefined && { domain }),
        ...(dto.websiteEnabled !== undefined && {
          websiteEnabled: dto.websiteEnabled,
        }),
        ...(dto.publicPageEnabled !== undefined && {
          publicPageEnabled: dto.publicPageEnabled,
        }),
        // Control manual de módulos + precio/descuento (superplatform). Se SANEA
        // igual que en el alta (solo claves conocidas + poda de huérfanos), para
        // que la edición de plataforma no deje un set incoherente. [] = volver a
        // automático por vertical.
        ...(dto.enabledModules !== undefined && {
          enabledModules: sanitizeEnabledModules(dto.enabledModules),
        }),
        ...(dto.monthlyPrice !== undefined && {
          monthlyPrice:
            dto.monthlyPrice === null ? null : Number(dto.monthlyPrice),
        }),
        ...(dto.paymentDay !== undefined && {
          paymentDay: dto.paymentDay === null ? null : Number(dto.paymentDay),
        }),
        ...(dto.discountedPrice !== undefined && {
          discountedPrice:
            dto.discountedPrice === null ? null : Number(dto.discountedPrice),
        }),
        ...(dto.discountUntil !== undefined && {
          discountUntil: dto.discountUntil ? new Date(dto.discountUntil) : null,
        }),
      },
    });

    return {
      success: true,
      message: 'Empresa actualizada correctamente',
      data: updated,
    };
  }

  // ACTIVAR / DESACTIVAR (suspensión por impago)
  async setStatus(id: number, status: Status, user: any) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }

    if (status !== Status.ACTIVO && status !== Status.INACTIVO) {
      throw new ForbiddenException('Estado no válido');
    }

    const found = await this.prisma.company.findUnique({ where: { id } });

    if (!found || found.status === Status.ELIMINADO) {
      throw new NotFoundException('Empresa no encontrada');
    }

    const updated = await this.prisma.company.update({
      where: { id },
      data: { status },
    });

    return {
      success: true,
      message:
        status === Status.ACTIVO ? 'Empresa activada' : 'Empresa desactivada',
      data: updated,
    };
  }

  // ELIMINAR (SOFT DELETE)
  // Clientes para la landing (público): todas las empresas registradas que no
  // estén eliminadas. Solo nombre + logo (sin datos sensibles).
  async publicClients() {
    const list = await this.prisma.company.findMany({
      where: { status: { not: Status.ELIMINADO } },
      select: { id: true, name: true, logo: true, type: true },
      orderBy: { createdAt: 'asc' },
    });
    const sentence = (s: string) => {
      const t = (s || '').trim().toLowerCase();
      return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
    };
    const data = list.map((c) => ({
      id: c.id,
      name: c.name,
      logo: c.logo,
      typeLabel: c.type
        ? BUSINESS_TYPE_LABELS[c.type] || sentence(c.type)
        : '',
    }));
    return { success: true, data };
  }

  async remove(id: number, user: any) {
    if (user.role !== Role.SUPER_PLATFORM_ADMIN) {
      throw new ForbiddenException('No tienes permisos');
    }

    const found = await this.prisma.company.findUnique({
      where: { id },
    });

    if (!found) {
      throw new NotFoundException('Empresa no encontrada');
    }

    await this.prisma.company.update({
      where: { id },
      data: {
        status: Status.ELIMINADO,
      },
    });

    return {
      success: true,
      message: 'Empresa eliminada correctamente',
    };
  }
}
