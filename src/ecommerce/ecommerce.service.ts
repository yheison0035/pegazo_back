import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { MailService } from '@/mail/mail.service';
import { WhatsappService } from '@/mail/whatsapp.service';
import { randomBytes } from 'crypto';
import { CreateEcommerceOrderDto } from './dto/create-ecommerce-order.dto';
import { PaymentMethod } from '@prisma/client';
import { WebsiteContext } from '@/modules/website/interfaces/website-context.interface';
import {
  quoteShipping,
  pickOption,
  isNoChargeMode,
} from './shipping.util';
import { RealtimeService } from '@/realtime/realtime.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { PushService } from '@/push/push.service';
import { IMAGE_ONLY_WHERE, firstImageUrl } from '@/common/media.util';
import { sanitizeEcommerceContent } from './ecommerce-content.util';
import { reviewsConfig, isComponentEnabled } from '@/common/store-components.util';
import { sanitizeCategorySeo } from '@/categories/category-seo.util';

const SORT_OPTIONS = [
  { label: 'Precio: menor a mayor', value: 'price_asc' },
  { label: 'Precio: mayor a menor', value: 'price_desc' },
  { label: 'A - Z', value: 'name_asc' },
  { label: 'Z - A', value: 'name_desc' },
];

// Quién recibe el aviso de un pedido nuevo (campana + push): dueño y admins.
const ORDER_NOTIFY_ROLES = ['SUPER_ADMIN', 'ADMIN'];

@Injectable()
export class EcommerceService {
  private readonly logger = new Logger(EcommerceService.name);
  // Los deps de avisos (realtime/notifications/push) son opcionales en los tests
  // (se instancia el servicio con menos args); en producción NestJS los inyecta.
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly realtime?: RealtimeService,
    private readonly notifications?: NotificationsService,
    private readonly push?: PushService,
    private readonly whatsapp?: WhatsappService,
  ) {}

  /**
   * Precio que ve el cliente en la TIENDA ONLINE.
   * - price   = precio de tienda online (onlinePrice). Si el dueño no lo definió,
   *             cae al precio de venta (salePrice) para no romper tiendas ya
   *             activas. El salePrice es el precio de la tienda FÍSICA.
   * - oldPrice = "precio anteriormente" (tachado), si es mayor al actual.
   * - discount = % de descuento sobre el precio actual.
   */
  private priceInfo(product: any) {
    const price =
      product.onlinePrice != null ? product.onlinePrice : product.salePrice;
    const oldPrice =
      product.oldPrice && product.oldPrice > price ? product.oldPrice : null;
    const discount = oldPrice
      ? Math.round(((oldPrice - price) / oldPrice) * 100)
      : 0;
    return { price, oldPrice, discount };
  }

  // Cantidad online definida (bucket virtual) o null si el producto usa el stock
  // real. Se acota a enteros >= 0.
  private onlineStockValue(product: any): number | null {
    return product?.onlineStock != null
      ? Math.max(0, Math.floor(Number(product.onlineStock) || 0))
      : null;
  }

  // Cantidad online de UNA variante (bucket por color) o null.
  private variantOnlineValue(x: any): number | null {
    return x?.onlineStock != null
      ? Math.max(0, Math.floor(Number(x.onlineStock) || 0))
      : null;
  }

  // ¿El producto tiene al menos un color con bucket propio (stock online por
  // color)? En ese modo la disponibilidad se maneja variante por variante.
  private hasVariantOnline(product: any): boolean {
    return (product?.variants || []).some((x: any) => x?.onlineStock != null);
  }

  // Stock REAL (físico) de una variante, acotado a >= 0.
  private realVariantStock(x: any): number {
    return Math.max(0, Number(x?.stock) || 0);
  }

  // Cantidad EFECTIVA de la tienda online para UNA variante (color), con esta
  // precedencia: bucket por color → bucket del producto → STOCK REAL. Así la
  // tienda queda SINCRONIZADA al inventario por defecto, y el bucket "cantidad
  // tienda online" (si se fija) actúa como override/tope explícito.
  private variantEffectiveStock(product: any, x: any): number {
    const vb = this.variantOnlineValue(x);
    if (vb != null) return vb;
    const pb = this.onlineStockValue(product);
    if (pb != null) return pb;
    return this.realVariantStock(x);
  }

  // ¿El producto usa el STOCK REAL (sin ningún bucket fijado)? Solo en ese modo
  // aplica el backorder ("seguir vendiendo sin stock").
  private usesRealStock(product: any): boolean {
    return (
      !this.hasVariantOnline(product) && this.onlineStockValue(product) == null
    );
  }

  // ¿"Seguir vendiendo sin stock" (backorder) activo? Solo si el producto controla
  // stock, tiene la opción activada y usa el stock real (un bucket fijado es tope).
  private backorderActive(product: any): boolean {
    return (
      product.trackStock !== false &&
      product.allowBackorder === true &&
      this.usesRealStock(product)
    );
  }

  // Stock total que VE la tienda online. Por defecto = stock real (sincronizado al
  // inventario); si hay bucket de PRODUCTO compartido (y ningún bucket por color),
  // ese número; los elaborados (trackStock=false) suman su stock. El backorder no
  // infla el total: solo cambia que se pueda comprar en 0 (ver backorderActive).
  private displayStock(product: any): number {
    if (product.trackStock === false) {
      return (product.variants || []).reduce(
        (s: number, x: any) => s + this.realVariantStock(x),
        0,
      );
    }
    const pb = this.onlineStockValue(product);
    if (pb != null && !this.hasVariantOnline(product)) return pb;
    return (product.variants || []).reduce(
      (s: number, x: any) => s + this.variantEffectiveStock(product, x),
      0,
    );
  }

  // Interruptor global "Cantidad tienda online" (Company.ecommerceUseOnlineStock).
  // Si está APAGADO, neutraliza el bucket online (del producto y de sus variantes)
  // en los objetos YA cargados, para que TODA la lógica de stock (displayStock,
  // colores, backorder…) use el STOCK REAL. Encendido (default) = sin cambios.
  // Muta y devuelve la misma lista por conveniencia.
  private applyStockMode(company: any, products: any[]): any[] {
    if (company?.ecommerceUseOnlineStock !== false) return products;
    for (const p of products || []) {
      if (!p) continue;
      p.onlineStock = null;
      for (const v of p.variants || []) if (v) v.onlineStock = null;
    }
    return products;
  }

  // ¿El nombre de color es un placeholder "sin color real"? El CRM guarda 'ÚNICO'
  // cuando el producto no maneja color. La tienda lo oculta del selector.
  private isPlaceholderColor(raw: any): boolean {
    const u = String(raw ?? '')
      .trim()
      .toUpperCase();
    return u === '' || u === 'ÚNICO' || u === 'UNICO';
  }

  // Normaliza el nombre de un color para mostrarlo: recorta espacios y, si viene
  // TODO EN MAYÚSCULAS (import inconsistente), lo pasa a Tipo Título para que no
  // aparezca duplicado con su versión en minúscula (AMARILLO vs Amarillo). Los
  // placeholders ('ÚNICO') se dejan igual (la tienda ya los oculta por su nombre).
  private cleanColorName(raw: any): string {
    const s = String(raw ?? '').trim();
    if (!s || this.isPlaceholderColor(s)) return s;
    if (s === s.toUpperCase()) {
      return s.toLowerCase().replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase());
    }
    return s;
  }

  // Colores/variantes que ve la tienda, YA CONSOLIDADOS: una sola entrada por
  // color+talla real. Se fusionan variantes duplicadas (mismo color ignorando
  // mayúsculas/espacios y misma talla) sumando su stock, para que no aparezcan
  // colores repetidos (p.ej. "Negro, Negro, Negro"). Cada color lleva su cantidad
  // EFECTIVA (ver variantEffectiveStock). Los elaborados (trackStock=false) usan
  // su stock real. Se conserva un variantId representativo (con stock si lo hay)
  // para añadir al carrito, y se mantienen las tallas como entradas distintas.
  private displayColors(product: any): any[] {
    const tracks = product.trackStock !== false;
    const variants = product.variants || [];
    const stockOf = (x: any) =>
      tracks ? this.variantEffectiveStock(product, x) : this.realVariantStock(x);

    const groups = new Map<string, any>();
    for (const x of variants) {
      const color = String(x.color ?? '').trim();
      const size = String(x.size ?? '').trim();
      const key = `${color.toLowerCase()}|${size.toLowerCase()}`;
      const s = stockOf(x);
      const g = groups.get(key);
      if (!g) {
        groups.set(key, {
          variantId: x.id,
          name: this.cleanColorName(color),
          size: size || null,
          stock: s,
          _hasStock: s > 0,
        });
      } else {
        g.stock += s;
        // Preferimos un variantId que tenga stock, para que el carrito use una
        // variante vendible al fusionar duplicados.
        if (!g._hasStock && s > 0) {
          g.variantId = x.id;
          g._hasStock = true;
        }
      }
    }

    return [...groups.values()].map(({ _hasStock, ...rest }) => rest);
  }

  // Descuento (en pesos) por pagar EN LÍNEA: % de la empresa aplicado al subtotal
  // de productos, acotado a [0,100] y redondeado a pesos. 0 si no es pago online
  // o si la empresa no tiene descuento configurado. Fuente de verdad del backend.
  onlinePaymentDiscount(
    isOnline: boolean,
    subtotal: number,
    percent: any,
  ): number {
    if (!isOnline) return 0;
    const pct = Math.max(0, Math.min(100, Number(percent) || 0));
    if (pct <= 0) return 0;
    return Math.round((Math.max(0, Number(subtotal) || 0) * pct) / 100);
  }

  /**
   * Convierte un nombre en el slug que usan las URLs de la tienda.
   * Debe dar el mismo resultado que el slug del sitemap y el del front.
   */
  private slugify(value: string) {
    return (value || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .replace(/\s+/g, '-');
  }

  // Imprime categorias
  async getCategoriesWithProducts(website: WebsiteContext) {
    const { localId } = website;

    const categories = await this.prisma.category.findMany({
      where: {
        localId,
        status: 'ACTIVO',
      },
      orderBy: { name: 'asc' },
      include: {
        inventories: {
          where: {
            localId: localId,
            status: 'ACTIVO',
            // Solo productos con al menos una foto real (excluye videos).
            images: { some: IMAGE_ONLY_WHERE },
          },
          include: {
            images: {
              orderBy: { position: 'asc' },
            },
            variants: { where: { isActive: true } },
            brand: true,
            features: { orderBy: { order: 'asc' } },
            specifications: { orderBy: { order: 'asc' } },
          },
        },
      },
    });

    this.applyStockMode(
      website.company,
      categories.flatMap((c) => c.inventories || []),
    );

    const data = categories.map((category) => ({
      id: category.id,
      name: category.name,
      description: category.description,
      products: category.inventories.map((product) => {
        const stock = this.displayStock(product);

        const { price, oldPrice, discount } = this.priceInfo(product);

        return {
          id: product.id,
          name: product.name,
          slug: product.slug,
          description: product.description,
          price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
          oldPrice,
          discount,
          stock,
          brand: product.brand?.name ?? null,
          // Principal para la card (nunca un video); images conserva los videos.
          image: firstImageUrl(product.images),
          images: product.images.map((img) => img.url),
        };
      }),
    }))
      // Solo categorías CON productos: si una categoría no tiene productos
      // activos, no se muestra en el menú de la tienda.
      .filter((category) => category.products.length > 0);

    return {
      success: true,
      data,
    };
  }

  // ---- Envíos: cotización por destino (transportadoras) ----

  /**
   * Opciones de envío para un destino y subtotal. Lo consume el checkout para
   * mostrar costo + tiempo de entrega al elegir la ciudad/departamento.
   */
  quoteShippingOptions(
    website: WebsiteContext,
    opts: { department?: string; subtotal?: number; carrierId?: string },
  ) {
    const storeShipping = (website.company as any)?.storeShipping || null;
    const subtotal = Math.max(0, Number(opts.subtotal) || 0);
    const options = quoteShipping(
      storeShipping,
      opts.department,
      subtotal,
      opts.carrierId,
    );
    return { success: true, data: options };
  }

  // ---- Favoritos del cliente de la tienda online ----

  /**
   * Lista de productos favoritos del cliente, en la MISMA forma que la card de
   * la tienda (para reusar el ProductCard del front). Solo devuelve productos
   * activos; si un favorito quedó inactivo/eliminado, no se muestra.
   */
  async getFavorites(customerId: number) {
    const favorites = await this.prisma.customerFavorite.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      include: {
        inventory: {
          include: {
            category: true,
            brand: true,
            images: { orderBy: { position: 'asc' } },
            variants: { where: { isActive: true } },
          },
        },
      },
    });

    // Respeta el interruptor global "Cantidad tienda online" de la empresa dueña
    // de estos productos (favoritos no trae WebsiteContext: lo saco por el local).
    const favLocalId = favorites.find((f) => f.inventory)?.inventory?.localId;
    if (favLocalId != null) {
      const local = await this.prisma.local.findUnique({
        where: { id: favLocalId },
        select: { company: { select: { ecommerceUseOnlineStock: true } } },
      });
      this.applyStockMode(
        local?.company,
        favorites.map((f) => f.inventory).filter(Boolean),
      );
    }

    const data = favorites
      .filter((f) => f.inventory && f.inventory.status === 'ACTIVO')
      .map((f) => {
        const product = f.inventory;
        const stock = this.displayStock(product);
        const colors = this.displayColors(product);
        const { price, oldPrice, discount } = this.priceInfo(product);

        return {
          id: product.id,
          name: product.name,
          slug: product.slug,
          description: product.description,
          price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
          oldPrice,
          discount,
          stock,
          colors,
          brand: product.brand?.name ?? null,
          category: product.category ? this.slugify(product.category.name) : null,
          image: firstImageUrl(product.images),
          images: product.images.map((img) => img.url),
        };
      });

    return { success: true, data };
  }

  /** IDs de los productos favoritos del cliente (para pintar el corazón). */
  async getFavoriteIds(customerId: number) {
    const rows = await this.prisma.customerFavorite.findMany({
      where: { customerId },
      select: { inventoryId: true },
    });
    return { success: true, data: rows.map((r) => r.inventoryId) };
  }

  /** Marca un producto como favorito (idempotente). */
  async addFavorite(
    website: WebsiteContext,
    customerId: number,
    inventoryId: number,
  ) {
    const product = await this.prisma.inventory.findFirst({
      where: { id: inventoryId, localId: website.localId },
      select: { id: true },
    });
    if (!product) throw new NotFoundException('Producto no encontrado.');

    await this.prisma.customerFavorite.upsert({
      where: { customerId_inventoryId: { customerId, inventoryId } },
      create: { customerId, inventoryId },
      update: {},
    });
    return { success: true };
  }

  /** Quita un producto de favoritos (idempotente). */
  async removeFavorite(customerId: number, inventoryId: number) {
    await this.prisma.customerFavorite.deleteMany({
      where: { customerId, inventoryId },
    });
    return { success: true };
  }

  // ---- Direcciones guardadas del cliente ----

  /** Lista de direcciones del cliente (la predeterminada primero). */
  async listAddresses(customerId: number) {
    const data = await this.prisma.customerAddress.findMany({
      where: { customerId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    return { success: true, data };
  }

  /** Crea una dirección. Si es la primera o se marca por defecto, se ajusta. */
  async createAddress(customerId: number, dto: any) {
    const count = await this.prisma.customerAddress.count({
      where: { customerId },
    });
    // La primera dirección siempre queda como predeterminada.
    const isDefault = count === 0 ? true : !!dto.isDefault;

    if (isDefault) {
      await this.prisma.customerAddress.updateMany({
        where: { customerId },
        data: { isDefault: false },
      });
    }

    const created = await this.prisma.customerAddress.create({
      data: {
        customerId,
        label: dto.label?.trim() || null,
        department: dto.department.trim(),
        city: dto.city.trim(),
        neighborhood: dto.neighborhood.trim(),
        address: dto.address.trim(),
        addressDetail: dto.addressDetail?.trim() || null,
        isDefault,
      },
    });
    return { success: true, data: created };
  }

  /** Actualiza una dirección del propio cliente. */
  async updateAddress(customerId: number, id: number, dto: any) {
    const existing = await this.prisma.customerAddress.findFirst({
      where: { id, customerId },
    });
    if (!existing) throw new NotFoundException('Dirección no encontrada.');

    if (dto.isDefault === true) {
      await this.prisma.customerAddress.updateMany({
        where: { customerId },
        data: { isDefault: false },
      });
    }

    const data: any = {};
    if (dto.label !== undefined) data.label = dto.label?.trim() || null;
    if (dto.department !== undefined) data.department = dto.department.trim();
    if (dto.city !== undefined) data.city = dto.city.trim();
    if (dto.neighborhood !== undefined)
      data.neighborhood = dto.neighborhood.trim();
    if (dto.address !== undefined) data.address = dto.address.trim();
    if (dto.addressDetail !== undefined)
      data.addressDetail = dto.addressDetail?.trim() || null;
    if (dto.isDefault !== undefined) data.isDefault = !!dto.isDefault;

    const updated = await this.prisma.customerAddress.update({
      where: { id },
      data,
    });
    return { success: true, data: updated };
  }

  /** Elimina una dirección del propio cliente. Si era la predeterminada,
   *  otra pasa a serlo. */
  async deleteAddress(customerId: number, id: number) {
    const existing = await this.prisma.customerAddress.findFirst({
      where: { id, customerId },
    });
    if (!existing) throw new NotFoundException('Dirección no encontrada.');

    await this.prisma.customerAddress.delete({ where: { id } });

    if (existing.isDefault) {
      const next = await this.prisma.customerAddress.findFirst({
        where: { customerId },
        orderBy: { createdAt: 'desc' },
      });
      if (next) {
        await this.prisma.customerAddress.update({
          where: { id: next.id },
          data: { isDefault: true },
        });
      }
    }
    return { success: true };
  }

  // Busqueda de productos
  async searchProducts(term: string, website: WebsiteContext) {
    const { localId } = website;

    const normalizedTerm = term
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

    const products = await this.prisma.$queryRaw<any[]>`
      SELECT DISTINCT i.*
      FROM "Inventory" i
      WHERE
        i."localId" = ${localId}
        AND i."status" = 'ACTIVO'
        AND translate(
              lower(i."name"),
              'áéíóúÁÉÍÓÚñÑ',
              'aeiouAEIOUnN'
            ) LIKE '%' || ${normalizedTerm} || '%'
      ORDER BY i."createdAt" DESC
      LIMIT 20
    `;

    const fullProducts = await this.prisma.inventory.findMany({
      where: {
        id: { in: products.map((p) => p.id) },
        // Solo productos con al menos una foto real (excluye videos).
        images: { some: IMAGE_ONLY_WHERE },
      },
      include: {
        category: true,
        brand: true,
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        features: { orderBy: { order: 'asc' } },
        specifications: { orderBy: { order: 'asc' } },
      },
    });

    this.applyStockMode(website.company, fullProducts);

    const data = fullProducts.map((product) => {
      const colors = this.displayColors(product);

      const { price, oldPrice, discount } = this.priceInfo(product);

      return {
        id: product.id,
        name: product.name,
        slug: product.slug,
        description: product.description,
        price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
        oldPrice,
        discount,
        colors,
        brand: product.brand?.name ?? null,
        image: firstImageUrl(product.images),
        images: product.images.map((img) => img.url),
        category: product.category
          ? product.category.name
              .toLowerCase()
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .replace(/\s+/g, '-')
          : null,
      };
    });

    return { success: true, data };
  }

  // Imprime novedades
  async getNewProducts(limit = 10, website: WebsiteContext) {
    const { localId } = website;

    const products = await this.prisma.inventory.findMany({
      where: {
        localId,
        status: 'ACTIVO',
        // Solo productos con al menos una foto real (excluye videos).
        images: { some: IMAGE_ONLY_WHERE },
      },
      orderBy: {
        createdAt: 'desc',
      },
      take: limit,
      include: {
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        brand: true,
        category: true,
      },
    });

    this.applyStockMode(website.company, products);

    return {
      success: true,
      data: products.map((product) => {
        const stock = this.displayStock(product);

        const colors = this.displayColors(product);

        const { price, oldPrice, discount } = this.priceInfo(product);

        return {
          id: product.id,
          name: product.name,
          slug: product.slug,
          price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
          oldPrice,
          discount,
          stock,
          colors,
          brand: product.brand?.name ?? null,
          category: product.category?.name ?? null,
          image: firstImageUrl(product.images),
          images: product.images.map((img) => img.url),
        };
      }),
    };
  }

  // Imprime ofertas
  async getOffers(limit = 10, website: WebsiteContext) {
    const { localId } = website;

    const products = await this.prisma.inventory.findMany({
      where: {
        localId,
        status: 'ACTIVO',
        oldPrice: { not: null },
        salePrice: { lt: this.prisma.inventory.fields.oldPrice },
        // Solo productos con al menos una foto real (excluye videos).
        images: { some: IMAGE_ONLY_WHERE },
      },
      orderBy: {
        oldPrice: 'desc',
      },
      take: limit,
      include: {
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        brand: true,
        category: true,
      },
    });

    this.applyStockMode(website.company, products);

    return {
      success: true,
      data: products.map((product) => {
        const { price, oldPrice, discount } = this.priceInfo(product);

        const stock = this.displayStock(product);
        const colors = this.displayColors(product);

        return {
          id: product.id,
          name: product.name,
          slug: product.slug,
          price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
          oldPrice,
          discount,
          stock,
          colors,
          brand: product.brand?.name ?? null,
          category: product.category?.name ?? null,
          image: firstImageUrl(product.images),
          images: product.images.map((img) => img.url),
        };
      }),
    };
  }

  // PRODUCTOS ESTRELLA: los que el dueño marcó como destacados
  // (ecommerceContent.featured = true) en la tienda online. Si ninguno está
  // marcado, devuelve [] y la sección simplemente no se muestra.
  async getFeatured(limit = 10, website: WebsiteContext) {
    const { localId } = website;

    const products = await this.prisma.inventory.findMany({
      where: {
        localId,
        status: 'ACTIVO',
        ecommerceContent: { path: ['featured'], equals: true },
        // Solo productos con al menos una foto real (excluye videos).
        images: { some: IMAGE_ONLY_WHERE },
      },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      include: {
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        brand: true,
        category: true,
      },
    });

    this.applyStockMode(website.company, products);

    return {
      success: true,
      data: products.map((product) => {
        const { price, oldPrice, discount } = this.priceInfo(product);

        const stock = this.displayStock(product);
        const colors = this.displayColors(product);
        const content = sanitizeEcommerceContent(product.ecommerceContent);

        return {
          id: product.id,
          name: product.name,
          slug: product.slug,
          price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
          oldPrice,
          discount,
          stock,
          colors,
          brand: product.brand?.name ?? null,
          category: product.category?.name ?? null,
          image: firstImageUrl(product.images),
          images: product.images.map((img) => img.url),
          // La tarjeta puede mostrar la garantía como gancho (opcional).
          warranty: content?.warranty ?? null,
        };
      }),
    };
  }

  // Imprime los MÁS VENDIDOS (por unidades vendidas). Si no hay ventas
  // suficientes, completa con los demás productos activos para que la sección
  // siempre tenga contenido.
  async getBestSellers(limit = 10, website: WebsiteContext) {
    const { localId } = website;

    const products = await this.prisma.inventory.findMany({
      where: {
        localId,
        status: 'ACTIVO',
        // Solo productos con al menos una foto real (excluye videos).
        images: { some: IMAGE_ONLY_WHERE },
      },
      include: {
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        brand: true,
        category: true,
      },
    });

    if (products.length === 0) return { success: true, data: [] };

    this.applyStockMode(website.company, products);

    // Unidades vendidas por variante (solo de este catálogo).
    const variantIds = products.flatMap((p) => p.variants.map((v) => v.id));
    const grouped = variantIds.length
      ? await this.prisma.saleItem.groupBy({
          by: ['inventoryVariantId'],
          _sum: { quantity: true },
          where: { inventoryVariantId: { in: variantIds } },
        })
      : [];

    const soldByVariant = new Map<number, number>();
    for (const g of grouped) {
      if (g.inventoryVariantId != null) {
        soldByVariant.set(g.inventoryVariantId, g._sum.quantity ?? 0);
      }
    }

    const withSold = products.map((product) => {
      const sold = product.variants.reduce(
        (s, v) => s + (soldByVariant.get(v.id) ?? 0),
        0,
      );
      return { product, sold };
    });

    // Más vendidos primero; a igualdad, lo más nuevo.
    withSold.sort((a, b) => {
      if (b.sold !== a.sold) return b.sold - a.sold;
      return (
        new Date(b.product.createdAt).getTime() -
        new Date(a.product.createdAt).getTime()
      );
    });

    return {
      success: true,
      data: withSold.slice(0, limit).map(({ product, sold }) => {
        const { price, oldPrice, discount } = this.priceInfo(product);

        const stock = this.displayStock(product);
        const colors = this.displayColors(product);

        return {
          id: product.id,
          name: product.name,
          slug: product.slug,
          price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
          oldPrice,
          discount,
          stock,
          sold: Math.round(sold),
          colors,
          brand: product.brand?.name ?? null,
          category: product.category?.name ?? null,
          image: firstImageUrl(product.images),
          images: product.images.map((img) => img.url),
        };
      }),
    };
  }

  // Imprime productos por (categorias-novedades-filtros) y filtros
  async getProductsCatalog(
    options: {
      categorySlug?: string;
      mode?: 'category' | 'new' | 'offers' | 'bestsellers';
      colors?: string;
      brands?: string;
      minPrice?: string;
      maxPrice?: string;
      sort?: string;
    },
    website: WebsiteContext,
  ) {
    const {
      categorySlug,
      mode = 'category',
      colors,
      brands,
      minPrice,
      maxPrice,
      sort,
    } = options;
    const { localId } = website;

    let orderBy: any = { createdAt: 'desc' };

    switch (sort) {
      case 'price_asc':
        orderBy = { salePrice: 'asc' };
        break;
      case 'price_desc':
        orderBy = { salePrice: 'desc' };
        break;
      case 'name_asc':
        orderBy = { name: 'asc' };
        break;
      case 'name_desc':
        orderBy = { name: 'desc' };
        break;
      case 'oldest':
        orderBy = { createdAt: 'asc' };
        break;
    }

    /** WHERE BASE */
    const where: any = {
      localId: localId,
      status: 'ACTIVO',
      salePrice: {
        gte: minPrice ? Number(minPrice) : undefined,
        lte: maxPrice ? Number(maxPrice) : undefined,
      },
      // Solo productos con al menos una foto real (excluye videos).
      images: { some: IMAGE_ONLY_WHERE },
    };

    /** CATEGORY */
    let categoryInfo: {
      name: string;
      description: string | null;
      seo?: any;
    } | null = null;

    if (mode === 'category' && categorySlug) {
      // El slug de la URL se compara contra el slug del nombre de la categoría.
      // (Antes se hacía `replace('-', ' ')`, que solo cambia el PRIMER guion y
      // dejaba sin productos a toda categoría de tres o más palabras.)
      const categories = await this.prisma.category.findMany({
        where: { localId, status: 'ACTIVO' },
        select: { id: true, name: true, description: true, seoContent: true },
      });

      const target = this.slugify(categorySlug);

      const category = categories.find(
        (item) => this.slugify(item.name) === target,
      );

      if (category) {
        categoryInfo = {
          name: category.name,
          description: category.description ?? null,
        };
        // Texto SEO solo si la plataforma habilitó el componente "categorySeo".
        if (isComponentEnabled(website.company, 'categorySeo')) {
          const seo = sanitizeCategorySeo(category.seoContent);
          if (seo) categoryInfo.seo = seo;
        }
      }

      if (!category) {
        return {
          success: true,
          total: 0,
          data: [],
          filters: {
            colors: [],
            brands: [],
            price: { min: 0, max: 0 },
            sort: SORT_OPTIONS,
          },
        };
      }

      where.categoryId = category.id;
    }

    /** NOVEDADES: los más recientes. Antes se filtraba por "creados en los
     * últimos 30 días", pero si la tienda no cargó productos hace poco la página
     * quedaba vacía. Ahora se muestran los más nuevos (orden por fecha) con un
     * tope, así siempre hay contenido y es consistente con la sección del home. */
    let take: number | undefined;
    if (mode === 'new') {
      take = 30;
      if (!sort) orderBy = { createdAt: 'desc' };
    }

    /** OFERTAS */
    if (mode === 'offers') {
      where.oldPrice = { not: null };
      where.salePrice = { lt: this.prisma.inventory.fields.oldPrice };
    }

    /** FILTROS */
    if (brands) {
      where.brand = {
        name: {
          in: brands.split(','),
          mode: 'insensitive',
        },
      };
    }

    if (colors) {
      where.variants = {
        some: {
          color: {
            in: colors.split(','),
            mode: 'insensitive',
          },
          stock: { gt: 0 },
        },
      };
    }

    let products = await this.prisma.inventory.findMany({
      where,
      include: {
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        brand: true,
        category: true,
      },
      orderBy,
      ...(take ? { take } : {}),
    });

    this.applyStockMode(website.company, products);

    /** MÁS VENDIDOS PRIMERO.
     * - mode 'bestsellers': la sección/página de más vendidos (tope 30).
     * - catálogo de categoría SIN orden elegido: por defecto los más vendidos
     *   van de primero (lo pidió el dueño). Si el cliente elige un orden
     *   (precio, A-Z…), se respeta ese y no se reordena.
     * Las unidades vendidas salen de SaleItem, que incluye ventas de la tienda
     * FÍSICA (POS) y ONLINE por igual. */
    const bestSellersDefault = !sort && mode === 'category';
    if (mode === 'bestsellers' || bestSellersDefault) {
      const variantIds = products.flatMap((p) => p.variants.map((v) => v.id));
      const grouped = variantIds.length
        ? await this.prisma.saleItem.groupBy({
            by: ['inventoryVariantId'],
            _sum: { quantity: true },
            where: { inventoryVariantId: { in: variantIds } },
          })
        : [];

      const soldByVariant = new Map<number, number>();
      for (const g of grouped) {
        if (g.inventoryVariantId != null) {
          soldByVariant.set(g.inventoryVariantId, g._sum.quantity ?? 0);
        }
      }
      const soldOf = (p: (typeof products)[number]) =>
        p.variants.reduce((s, v) => s + (soldByVariant.get(v.id) ?? 0), 0);

      products = products
        .map((p) => ({ p, sold: soldOf(p) }))
        .sort(
          (a, b) =>
            b.sold - a.sold ||
            new Date(b.p.createdAt).getTime() -
              new Date(a.p.createdAt).getTime(),
        )
        .map((x) => x.p);

      // Solo la página de "más vendidos" limita a 30; el catálogo muestra todo.
      if (mode === 'bestsellers') products = products.slice(0, 30);
    }

    /** ====== FILTROS DINÁMICOS ====== */
    const colorMap = new Map<string, number>();
    const brandMap = new Map<string, number>();
    let minPriceFound = Infinity;
    let maxPriceFound = 0;

    const data = products.map((product) => {
      product.variants.forEach((v) => {
        if (v.stock > 0) {
          colorMap.set(v.color, (colorMap.get(v.color) || 0) + v.stock);
        }
      });

      if (product.brand?.name) {
        brandMap.set(
          product.brand.name,
          (brandMap.get(product.brand.name) || 0) + 1,
        );
      }

      const { price, oldPrice, discount } = this.priceInfo(product);

      minPriceFound = Math.min(minPriceFound, price);
      maxPriceFound = Math.max(maxPriceFound, price);

      const colors = this.displayColors(product);

      const stock = this.displayStock(product);

      return {
        id: product.id,
        name: product.name,
        slug: product.slug,
        price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
        oldPrice,
        discount,
        stock,
        colors,
        brand: product.brand?.name ?? null,
        category: product.category?.name ?? null,
        image: firstImageUrl(product.images),
        images: product.images.map((img) => img.url),
      };
    });

    const filters = {
      colors: Array.from(colorMap.entries()).map(([name, count]) => ({
        label: name.charAt(0).toUpperCase() + name.slice(1),
        value: name.toLowerCase(),
        count,
      })),
      brands: Array.from(brandMap.entries()).map(([name, count]) => ({
        label: name,
        value: name.toLowerCase(),
        count,
      })),
      price: {
        min: isFinite(minPriceFound) ? minPriceFound : 0,
        max: maxPriceFound,
      },
      sort: SORT_OPTIONS,
    };

    return {
      success: true,
      total: data.length,
      data,
      filters,
      category: categoryInfo,
    };
  }

  // Imprime producto por slug
  async getProductBySlug(slug: string, website: WebsiteContext) {
    const { localId } = website;

    const product = await this.prisma.inventory.findFirst({
      where: {
        slug,
        localId: localId,
        status: 'ACTIVO',
        // Sin fotos no se muestra en la tienda: la ficha tambien queda oculta.
        images: { some: IMAGE_ONLY_WHERE },
      },
      include: {
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        // Marca y categoría enriquecen el SEO (keywords + datos estructurados).
        brand: true,
        category: true,
        // En la tienda solo se muestran las características/especificaciones
        // marcadas como visibles (se pueden ocultar sin borrarlas).
        features: { where: { visible: true }, orderBy: { order: 'asc' } },
        specifications: { where: { visible: true }, orderBy: { order: 'asc' } },
      },
    });

    if (!product) {
      return { success: false, data: null };
    }

    this.applyStockMode(website.company, [product]);

    // Misma resolución por color que el listado (bucket por color → bucket del
    // producto → stock real), para que la ficha y las tarjetas coincidan.
    const colors = this.displayColors(product);

    const { price, oldPrice, discount } = this.priceInfo(product);

    // Calificación agregada (solo si el componente de reseñas está encendido).
    // Va en la misma respuesta para que la ficha pinte las estrellas y emita el
    // AggregateRating en el HTML inicial, sin una petición extra.
    let rating: { average: number; count: number } | null = null;
    if (reviewsConfig(website.company).enabled) {
      const agg = await this.prisma.storeReview.aggregate({
        where: { inventoryId: product.id, status: 'APROBADA' },
        _avg: { rating: true },
        _count: { rating: true },
      });
      const count = agg._count.rating || 0;
      if (count > 0) {
        rating = {
          average: Math.round((agg._avg.rating || 0) * 10) / 10,
          count,
        };
      }
    }

    // Contenido enriquecido saneado. Las FAQ solo viajan si el componente "faq"
    // está encendido para el negocio (si no, se quitan: ni se pintan ni van al
    // schema).
    const content = sanitizeEcommerceContent(product.ecommerceContent);
    if (content?.faq && !isComponentEnabled(website.company, 'faq')) {
      delete content.faq;
    }

    return {
      success: true,
      data: {
        id: product.id,
        name: product.name,
        slug: product.slug,
        rating,
        description: product.description,
        price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
        oldPrice,
        discount,
        // Principal (SEO/OpenGraph): la primera foto; images conserva los videos.
        image: firstImageUrl(product.images),
        images: product.images.map((i) => i.url),
        colors,
        // Datos para SEO (datos estructurados de producto y palabras clave).
        brand: product.brand?.name ?? null,
        category: product.category?.name ?? null,
        gtin: product.barcode ?? null,
        features: product.features,
        specifications: product.specifications,
        // Contenido enriquecido de la tienda (producto estrella, garantía,
        // viñetas, "cómo se usa" y FAQ). Saneado; null si no hay nada.
        content,
      },
    };
  }

  // Productos relacionados
  async getRelatedProducts(slug: string, limit = 8, website: WebsiteContext) {
    const { localId } = website;

    // 1. Producto base
    const baseProduct = await this.prisma.inventory.findFirst({
      where: {
        slug,
        localId: localId,
        status: 'ACTIVO',
      },
      select: {
        id: true,
        categoryId: true,
        brandId: true,
      },
    });

    if (!baseProduct) {
      return { success: false, data: [] };
    }

    const orConditions: any[] = [];

    if (baseProduct.categoryId) {
      orConditions.push({ categoryId: baseProduct.categoryId });
    }

    if (baseProduct.brandId) {
      orConditions.push({ brandId: baseProduct.brandId });
    }

    if (orConditions.length === 0) {
      return { success: true, data: [] };
    }

    // 3. Query relacionados
    const products = await this.prisma.inventory.findMany({
      where: {
        localId: localId,
        status: 'ACTIVO',
        id: { not: baseProduct.id },
        OR: orConditions,
        // Solo productos con al menos una foto real (excluye videos).
        images: { some: IMAGE_ONLY_WHERE },
      },
      include: {
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        brand: true,
        category: true,
      },
      take: limit,
      orderBy: {
        createdAt: 'desc',
      },
    });

    this.applyStockMode(website.company, products);

    // 4. Formatear respuesta
    const data = products.map((product) => {
      const stock = this.displayStock(product);

      const colors = this.displayColors(product);

      const { price, oldPrice, discount } = this.priceInfo(product);

      return {
        id: product.id,
        name: product.name,
        slug: product.slug,
        price,
          unit: product.unit ?? 'UNIDAD',
          trackStock: product.trackStock,
          backorder: this.backorderActive(product),
        oldPrice,
        discount,
        stock,
        colors,
        brand: product.brand?.name ?? null,
        category: product.category?.name ?? null,
        image: firstImageUrl(product.images),
        images: product.images.map((img) => img.url),
      };
    });

    return {
      success: true,
      data,
    };
  }

  async getProductsForSitemap(website: WebsiteContext) {
    const { localId } = website;

    const products = await this.prisma.inventory.findMany({
      where: {
        status: 'ACTIVO',
        localId: localId,
        // Solo productos con al menos una foto real (excluye videos).
        images: { some: IMAGE_ONLY_WHERE },
      },
      orderBy: {
        updatedAt: 'desc',
      },
      select: {
        slug: true,
        updatedAt: true,
        category: {
          select: { name: true },
        },
        // Imagen principal para el sitemap de im\u00e1genes (tr\u00e1fico de Google Im\u00e1genes).
        images: {
          where: IMAGE_ONLY_WHERE,
          select: { url: true },
          orderBy: { position: 'asc' },
          take: 1,
        },
      },
    });

    return products.map((p) => ({
      slug: p.slug,
      category: p.category?.name
        ?.toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, '-'),
      updatedAt: p.updatedAt,
      image: firstImageUrl(p.images),
    }));
  }

  // Productos para el FEED de Google Merchant (Shopping gratis y Ads). Trae todos
  // los atributos que exige Google: id, título, descripción, imagen, precio,
  // disponibilidad, marca y GTIN. Multi-tenant: solo los del local del dominio.
  async getProductsForFeed(website: WebsiteContext) {
    const { localId } = website;

    // Componente comercializable: si la plataforma no lo habilitó para este
    // negocio, el feed no existe (la tienda devuelve 404).
    if (!isComponentEnabled(website.company, 'googleFeed')) {
      return { enabled: false, items: [] as any[] };
    }

    const products = await this.prisma.inventory.findMany({
      where: {
        status: 'ACTIVO',
        localId,
        // Solo productos con al menos una foto real (excluye videos).
        images: { some: IMAGE_ONLY_WHERE },
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        images: {
          where: IMAGE_ONLY_WHERE,
          select: { url: true },
          orderBy: { position: 'asc' },
          take: 10,
        },
        variants: { where: { isActive: true } },
        brand: { select: { name: true } },
        category: { select: { name: true } },
      },
    });

    this.applyStockMode(website.company, products);

    const items = products
      .filter((p) => p.slug && p.category?.name)
      .map((p) => {
        const { price, oldPrice } = this.priceInfo(p);
        const stock = this.displayStock(p);
        const inStock =
          p.trackStock === false || stock > 0 || this.backorderActive(p);
        const imageUrls = (p.images || [])
          .map((img) => img.url)
          .filter(Boolean);
        return {
          id: p.id,
          name: p.name,
          description: p.description ?? '',
          slug: p.slug,
          category: this.slugify(p.category!.name),
          categoryName: p.category!.name,
          // price = precio regular; salePrice = precio con descuento (si aplica).
          price: oldPrice && oldPrice > price ? oldPrice : price,
          salePrice: oldPrice && oldPrice > price ? price : null,
          availability: inStock ? 'in_stock' : 'out_of_stock',
          brand: p.brand?.name ?? null,
          gtin: p.barcode ?? null,
          image: imageUrls[0] || firstImageUrl(p.images),
          // Imágenes extra para g:additional_image_link (Google admite hasta 10).
          additionalImages: imageUrls.slice(1, 10),
        };
      });

    return { enabled: true, items };
  }

  /* CHECKOUT ECOMMERCE */

  /**
   * Prefijo del código de pedido a partir del nombre de la empresa
   * (cada tienda es de un negocio distinto, no puede ir fijo).
   */
  private buildOrderPrefix(companyName?: string | null) {
    const letters = (companyName || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z]/g, '');

    return letters.slice(0, 3) || 'WEB';
  }

  // Consulta pública del estado de un pedido para el CLIENTE. Seguro: exige DOS
  // datos que coincidan en el MISMO pedido — número de pedido o guía + la cédula
  // — y está escopado a la empresa del dominio. No expone pedidos con pago en
  // línea sin confirmar. No revela qué dato falló (mensaje genérico).
  async trackOrder(website: WebsiteContext, ref?: string, document?: string) {
    const r = (ref || '').trim();
    const doc = (document || '').replace(/\D/g, '').trim();

    if (!r || !doc) {
      throw new BadRequestException(
        'Ingresa el número de pedido (o guía) y tu número de cédula.',
      );
    }

    const sale = await this.prisma.sale.findFirst({
      where: {
        source: 'ECOMMERCE',
        local: { is: { companyId: website.companyId } },
        // Nunca mostrar pedidos con pago en línea sin confirmar.
        paymentStatus: { not: 'EN_VALIDACION' as any },
        ecommerceCustomer: { is: { documentNumber: doc } },
        OR: [{ code: r }, { shipment: { is: { trackingNumber: r } } }],
      },
      include: {
        items: {
          include: {
            variant: {
              include: {
                inventory: {
                  include: {
                    images: {
                      where: IMAGE_ONLY_WHERE,
                      orderBy: { position: 'asc' },
                      take: 1,
                      select: { url: true },
                    },
                  },
                },
              },
            },
          },
        },
        shipment: true,
        ecommerceCustomer: {
          select: {
            firstName: true,
            lastName: true,
            address: true,
            neighborhood: true,
            city: true,
            department: true,
          },
        },
      },
    });

    if (!sale) {
      throw new NotFoundException(
        'No encontramos un pedido con esos datos. Verifica el número de pedido/guía y tu cédula.',
      );
    }

    // Desglose de valores para el cliente: subtotal + envío = total.
    const subtotal =
      sale.subtotal != null ? Number(sale.subtotal) : null;
    const total = Number(sale.totalAmount) || 0;
    // Descuento aplicado (p. ej. −5% por pago en línea). total = subtotal +
    // envío − descuento, así que el envío = total − subtotal + descuento.
    const discountTotal = Number(sale.discountTotal) || 0;
    const shippingCost =
      subtotal != null ? Math.max(total - subtotal + discountTotal, 0) : null;

    // Método y estado de pago en texto claro.
    const paymentMethodLabel =
      sale.paymentMethod === 'EFECTIVO'
        ? 'Contra entrega'
        : sale.paymentMethod === 'TRANSFERENCIA'
          ? 'Pago en línea'
          : sale.paymentMethod;
    const paid = sale.paymentStatus === 'PAGADA';
    const paymentStatusLabel = paid
      ? 'Pagado'
      : sale.paymentMethod === 'EFECTIVO'
        ? 'Pagas al recibir'
        : 'Pendiente de pago';
    // Cuánto debe pagar: contra entrega no pagado → el total al recibir; si ya
    // pagó en línea → 0.
    const amountToPay =
      sale.paymentMethod === 'EFECTIVO' && !paid ? total : 0;

    // Tipo de entrega y tiempo estimado (se guardaron en las notas del pedido
    // como "Entrega: X" y "Tiempo estimado: Y").
    let deliveryType: string | null = null;
    const m = /Entrega:\s*([^·]+)/.exec(sale.notes || '');
    if (m) deliveryType = m[1].trim();
    const tm = /Tiempo estimado:\s*([^·]+)/.exec(sale.notes || '');
    const estimatedTime = tm ? tm[1].trim() : null;

    return {
      success: true,
      data: {
        code: sale.code,
        customerName: `${sale.ecommerceCustomer?.firstName || ''} ${
          sale.ecommerceCustomer?.lastName || ''
        }`.trim(),
        saleStatus: sale.saleStatus,
        shippingStatus: sale.shippingStatus,
        // Estado de confirmación: la tienda muestra "Pendiente de confirmación"
        // mientras el cliente no confirme (antes aparecía "empacando" de una).
        confirmStatus: sale.confirmStatus,
        paymentStatus: sale.paymentStatus,
        paymentMethod: sale.paymentMethod,
        paymentMethodLabel,
        paymentStatusLabel,
        paid,
        deliveryType,
        // Tiempo estimado (texto, p. ej. "2-4 días hábiles") + ciudad, para que
        // la tienda calcule la fecha estimada de entrega.
        estimatedTime,
        city: sale.ecommerceCustomer?.city || null,
        subtotal,
        shippingCost,
        discountTotal,
        total,
        amountToPay,
        createdAt: sale.saleDate,
        address: [
          sale.ecommerceCustomer?.address,
          sale.ecommerceCustomer?.neighborhood,
          sale.ecommerceCustomer?.city,
          sale.ecommerceCustomer?.department,
        ]
          .filter(Boolean)
          .join(', '),
        carrier: sale.shipment?.carrier || null,
        trackingNumber: sale.shipment?.trackingNumber || null,
        shippedAt: sale.shipment?.shippedAt || null,
        deliveredAt: sale.shipment?.deliveredAt || null,
        items: sale.items.map((i) => ({
          name: i.variant?.inventory?.name || 'Producto',
          quantity: i.quantity,
          price: Number(i.price) || 0,
          color: i.variant?.color || null,
          image: firstImageUrl(i.variant?.inventory?.images) || null,
        })),
      },
    };
  }

  async createOrder(
    dto: CreateEcommerceOrderDto,
    website: WebsiteContext,
    loggedCustomerId: number | null = null,
  ) {
    const { localId } = website;
    const isOnlinePayment = dto.paymentMethod === 'TRANSFERENCIA';

    const result = await this.prisma.$transaction(async (tx) => {
      /**  CLIENTE ECOMMERCE (perfil de envío/facturación) */
      let ecommerceCustomer = await tx.ecommerceCustomer.findUnique({
        where: { email: dto.customer.email },
      });

      if (!ecommerceCustomer) {
        ecommerceCustomer = await tx.ecommerceCustomer.create({
          data: {
            email: dto.customer.email,
            firstName: dto.customer.firstName,
            lastName: dto.customer.lastName,
            phone: dto.customer.phone,
            documentNumber: dto.customer.documentNumber,
            // En recoger en tienda / mesa no hay dirección: se guarda vacío.
            department: dto.customer.department ?? '',
            city: dto.customer.city ?? '',
            address: dto.customer.address ?? '',
            addressDetail: dto.customer.addressDetail,
            neighborhood: dto.customer.neighborhood,
            billingSameAsShipping: dto.customer.billingSameAsShipping ?? true,
            billingFirstName: dto.customer.billingFirstName,
            billingLastName: dto.customer.billingLastName,
            billingPhone: dto.customer.billingPhone,
            billingAddress: dto.customer.billingAddress,
            isHardToAccess: dto.customer.isHardToAccess ?? false,
            localId: localId,
            customerId: loggedCustomerId ?? undefined,
          },
        });
      } else if (loggedCustomerId && !ecommerceCustomer.customerId) {
        // Enlaza el perfil de tienda al cliente del CRM cuando inicia sesión.
        ecommerceCustomer = await tx.ecommerceCustomer.update({
          where: { id: ecommerceCustomer.id },
          data: { customerId: loggedCustomerId },
        });
      }

      /** =========================
     * VALIDAR ITEMS + STOCK
     ========================== */
      // Pago en línea (Wompi): NO se descuenta stock aquí; solo se valida
      // disponibilidad. El stock se descuenta cuando el webhook confirma el pago
      // (APPROVED). Así, si el cliente no paga, no se pierde inventario ni el
      // pedido aparece en el CRM. Contra entrega (EFECTIVO) sí descuenta ya.
      const isOnline = dto.paymentMethod === 'TRANSFERENCIA';
      // Interruptor global "Cantidad tienda online": si está APAGADO, el checkout
      // ignora el bucket online y valida/descuenta contra el STOCK REAL.
      const useBucket = website.company?.ecommerceUseOnlineStock !== false;
      let total = 0;
      const itemsData: any[] = [];

      for (const item of dto.items) {
        const variant = await tx.inventoryVariant.findFirst({
          where: {
            id: item.inventoryVariantId,
            inventory: {
              localId: website.localId,
              status: 'ACTIVO',
            },
          },
          include: {
            inventory: true,
          },
        });

        // Son errores del comprador (producto retirado o sin stock), no fallos
        // del servidor: se devuelven como 400 para que la tienda los muestre.
        if (!variant) {
          throw new BadRequestException(
            'Uno de los productos ya no está disponible. Actualiza tu carrito.',
          );
        }

        // Los "elaborados" (platos de un menú) no controlan stock: se pueden
        // pedir siempre y no se validan ni descuentan existencias.
        const tracksStock = variant.inventory.trackStock !== false;
        // Precedencia de la cantidad de la tienda: bucket por color → bucket del
        // producto → STOCK REAL (sincronizado al inventario). Un bucket fijado es
        // un tope explícito; sin bucket se usa y se descuenta el stock real.
        const variantOnline: number | null =
          useBucket && variant.onlineStock != null
            ? Math.max(0, Math.floor(Number(variant.onlineStock)))
            : null;
        const productOnline: number | null =
          useBucket && variant.inventory.onlineStock != null
            ? variant.inventory.onlineStock
            : null;
        const realStock = Math.max(0, Number(variant.stock) || 0);
        const effective: number =
          variantOnline != null
            ? variantOnline
            : productOnline != null
              ? productOnline
              : realStock;
        // "Seguir vendiendo sin stock" (backorder): solo cuando se usa el stock
        // real (sin bucket) y el producto lo tiene activado. Permite comprar aunque
        // el stock real esté en 0 (el proveedor lo surte); el stock puede quedar
        // negativo = lo que falta por surtir.
        const canBackorder =
          tracksStock &&
          variant.inventory.allowBackorder === true &&
          variantOnline == null &&
          productOnline == null;

        if (tracksStock && !canBackorder && effective < item.quantity) {
          throw new BadRequestException(
            `Stock insuficiente para ${variant.inventory.name} (${variant.color}). Quedan ${effective}.`,
          );
        }

        // La tienda online cobra el PRECIO ONLINE (onlinePrice); si no está
        // definido, cae al salePrice. El salePrice es el de la tienda física.
        const price =
          variant.inventory.onlinePrice != null
            ? variant.inventory.onlinePrice
            : variant.inventory.salePrice;
        const subtotal = price * item.quantity;
        total += subtotal;

        // Descontar de forma ATÓMICA (solo si controla inventario y NO es pago en
        // línea): con bucket (por color o de producto) se descuenta ESE bucket con
        // tope; sin bucket, el STOCK REAL de la variante. Con backorder el stock
        // real se descuenta SIN tope (puede quedar negativo). En pago en línea el
        // descuento ocurre al confirmar el pago (webhook).
        if (tracksStock && !isOnline) {
          if (variantOnline != null) {
            // Bucket por color (tope): descuenta la cantidad online de la variante.
            const dec = await tx.inventoryVariant.updateMany({
              where: { id: variant.id, onlineStock: { gte: item.quantity } },
              data: { onlineStock: { decrement: item.quantity } },
            });
            if (dec.count === 0) {
              throw new BadRequestException(
                `Stock insuficiente para ${variant.inventory.name} (${variant.color}). Se agotó mientras comprabas.`,
              );
            }
          } else if (productOnline != null) {
            // Bucket del producto (número único compartido, con tope).
            const dec = await tx.inventory.updateMany({
              where: {
                id: variant.inventoryId,
                onlineStock: { gte: item.quantity },
              },
              data: { onlineStock: { decrement: item.quantity } },
            });
            if (dec.count === 0) {
              throw new BadRequestException(
                `Stock insuficiente para ${variant.inventory.name}. Se agotó mientras comprabas.`,
              );
            }
          } else if (canBackorder) {
            // Backorder: descuenta el stock real SIN tope (puede quedar negativo =
            // lo que falta surtir). Nunca bloquea la venta.
            await tx.inventoryVariant.update({
              where: { id: variant.id },
              data: { stock: { decrement: item.quantity } },
            });
          } else {
            // Stock real con tope atómico (sin sobreventa).
            const decremented = await tx.inventoryVariant.updateMany({
              where: { id: variant.id, stock: { gte: item.quantity } },
              data: { stock: { decrement: item.quantity } },
            });
            if (decremented.count === 0) {
              throw new BadRequestException(
                `Stock insuficiente para ${variant.inventory.name} (${variant.color}). Se agotó mientras comprabas.`,
              );
            }
          }
        }

        itemsData.push({
          inventoryVariantId: variant.id,
          quantity: item.quantity,
          price,
          subtotal,
        });
      }

      // Subtotal (solo productos) antes de sumar el envío: se guarda para poder
      // mostrarle al cliente el desglose (subtotal + envío = total) al consultar.
      const itemsSubtotal = total;

      // Envío. Si la tienda tiene TRANSPORTADORAS configuradas, el BACKEND
      // recalcula el costo según destino + transportadora (fuente de verdad, no
      // se confía en el front). Si NO tiene transportadoras (tiendas ya activas),
      // se conserva el comportamiento actual (el costo lo calcula el front).
      const storeShipping = (website.company as any)?.storeShipping || null;
      const hasCarriers =
        Array.isArray(storeShipping?.carriers) &&
        storeShipping.carriers.some((c: any) => c && c.enabled !== false);
      // "El precio ya incluye el envío": el dueño oculta los tipos de envío en el
      // checkout y NO se cobra envío (el costo ya está dentro del precio). Fuente
      // de verdad del backend: aunque el front mande un shippingCost, se ignora.
      const shippingIncluded = storeShipping?.shippingIncluded === true;
      let shippingCost = 0;
      let chosenCarrierName: string | null = null;
      let chosenDays: string | null = null;
      if (!isNoChargeMode(dto.deliveryMethod) && !shippingIncluded) {
        // Las transportadoras aplican SOLO al envío nacional. El domicilio local
        // usa la tarifa plana del dueño (se confía en el front, es un valor bajo
        // que el dueño define).
        if (dto.deliveryMethod === 'shipping' && hasCarriers) {
          const options = quoteShipping(
            storeShipping,
            dto.customer.department,
            itemsSubtotal,
            dto.carrierId,
          );
          const chosen = pickOption(options, dto.carrierId);
          if (chosen) {
            shippingCost = chosen.cost;
            chosenCarrierName = chosen.name;
            chosenDays = chosen.days;
          }
        } else {
          shippingCost = Math.max(0, Number(dto.shippingCost) || 0);
        }
      }
      total += shippingCost;

      // Descuento por pagar EN LÍNEA (Wompi): % configurado por la empresa,
      // aplicado sobre el subtotal de productos. Se calcula aquí (no se confía en
      // el front) para que el monto cobrado y el total del pedido cuadren.
      const discountTotal = this.onlinePaymentDiscount(
        isOnline,
        itemsSubtotal,
        (website.company as any)?.onlinePaymentDiscountPercent,
      );
      total = Math.max(0, total - discountTotal);

      /** ACTORES DEL CHECKOUT (se crean/resuelven si la empresa no los tenía) */
      // Si el cliente inició sesión, el pedido queda a SU nombre. Si NO inició
      // sesión pero el correo coincide con un cliente registrado de la empresa,
      // también queda a su nombre (no como "Consumidor Final"). En último caso,
      // cae en "Consumidor Final".
      let crmCustomerId = loggedCustomerId;
      if (!crmCustomerId && dto.customer?.email) {
        const match = await tx.customer.findFirst({
          where: {
            companyId: website.companyId,
            email: { equals: dto.customer.email.trim(), mode: 'insensitive' },
          },
          select: { id: true },
        });
        if (match) crmCustomerId = match.id;
      }
      crmCustomerId = crmCustomerId || website.customerId;
      if (!crmCustomerId) {
        const cf = await tx.customer.upsert({
          where: {
            document_companyId: {
              document: '222222222222',
              companyId: website.companyId,
            },
          },
          update: {},
          create: {
            document: '222222222222',
            name: 'CONSUMIDOR FINAL',
            companyId: website.companyId,
          },
          select: { id: true },
        });
        crmCustomerId = cf.id;
      }

      let systemUserId = website.systemUserId;
      if (!systemUserId) {
        const su =
          (await tx.user.findFirst({
            where: {
              companyId: website.companyId,
              status: 'ACTIVO',
              role: 'SUPER_ADMIN',
            },
            select: { id: true },
          })) ||
          (await tx.user.findFirst({
            where: { companyId: website.companyId, status: 'ACTIVO' },
            select: { id: true },
          }));
        if (!su) {
          throw new BadRequestException(
            'La tienda no está lista para recibir pedidos. Contacta al administrador.',
          );
        }
        systemUserId = su.id;
      }

      // Nota del pedido con el modo de entrega + notas del cliente (visible en
      // el detalle de Pedidos del CRM).
      const METHOD_LABEL: Record<string, string> = {
        shipping: 'Envío a domicilio',
        local_delivery: 'Domicilio local',
        pickup: 'Recoger en tienda',
        dine_in: 'Consumo en el lugar',
      };
      const noteParts: string[] = [];
      const methodLabel = dto.deliveryMethod
        ? METHOD_LABEL[dto.deliveryMethod]
        : null;
      if (methodLabel) noteParts.push(`Entrega: ${methodLabel}`);
      if (chosenCarrierName) noteParts.push(`Transportadora: ${chosenCarrierName}`);
      if (chosenDays) noteParts.push(`Tiempo estimado: ${chosenDays}`);
      if (dto.notes?.trim()) noteParts.push(dto.notes.trim());
      const saleNotes = noteParts.length ? noteParts.join(' · ') : null;

      /** CREAR VENTA (SALE) */
      const sale = await tx.sale.create({
        data: {
          code: `${this.buildOrderPrefix(website.company?.name)}-${Date.now()}`,
          totalAmount: total,
          subtotal: itemsSubtotal,
          discountTotal,
          notes: saleNotes,

          paymentMethod: dto.paymentMethod,
          // Online: queda EN_VALIDACION y en estado PENDIENTE (oculto del CRM)
          // hasta que el webhook confirme el pago. Contra entrega: PENDIENTE de
          // cobro pero visible como pedido NUEVO para gestionarlo.
          paymentStatus: isOnline ? 'EN_VALIDACION' : 'PENDIENTE',
          saleStatus: isOnline ? 'PENDIENTE' : 'NUEVA',
          source: 'ECOMMERCE',

          customerId: crmCustomerId,
          ecommerceCustomerId: ecommerceCustomer.id,

          localId: localId,
          userId: systemUserId,

          wompiTransactionId: dto.wompiTransactionId ?? null,
          wompiReference: dto.wompiReference ?? null,
          wompiPayload: dto.wompiPayload ?? null,

          items: {
            create: itemsData,
          },
        },
      });

      /** CREAR ENVÍO (con la transportadora elegida por el cliente, si aplica) */
      await tx.shipment.create({
        data: {
          saleId: sale.id,
          status: 'PENDIENTE',
          ...(chosenCarrierName && { carrier: chosenCarrierName }),
        },
      });

      return {
        success: true,
        orderCode: sale.code,
        saleId: sale.id,
        paymentMethod: dto.paymentMethod,
        // Montos calculados por el backend (fuente de verdad). El front cobra en
        // Wompi EXACTAMENTE este `total` para que no haya descuadre con el pedido.
        subtotal: itemsSubtotal,
        shippingCost,
        discountTotal,
        total,
      };
    });

    // Contra entrega (EFECTIVO): el pedido ya está confirmado y visible, así que
    // le enviamos al cliente el correo de confirmación de una vez. (En pago en
    // línea el correo lo manda el webhook cuando el pago queda APROBADO.)
    if (!isOnlinePayment && result?.saleId) {
      this.sendCustomerConfirmation(result.saleId, website.companyId).catch(() => {
        /* el fallo de correo no debe afectar la creación del pedido */
      });
      // Contra entrega = pedido confirmado al instante: refresca el CRM en vivo
      // y avisa al negocio (campana + push). (En pago en línea el aviso lo manda
      // el webhook de Wompi cuando el pago queda APROBADO, no antes.)
      this.realtime?.emit(website.companyId, 'orders', 'create');
      void this.notifyNewOrder(website.companyId, {
        orderCode: result.orderCode,
        total: result.total,
        customerName: `${dto.customer?.firstName ?? ''} ${
          dto.customer?.lastName ?? ''
        }`.trim(),
        online: false,
        saleId: result.saleId,
      });
    }

    return result;
  }

  // Formatea un monto en pesos para los avisos ("$120.000").
  private formatCop(amount: number): string {
    return `$${Math.round(Number(amount) || 0).toLocaleString('es-CO')}`;
  }

  // Avisa al negocio (campana in-app + push al dispositivo) que entró un pedido
  // nuevo. Nunca lanza: un fallo de aviso no debe afectar la venta.
  // Resumen corto de productos para los avisos ("2x Taladro · 1x Pulidora"),
  // acotado para no desbordar la notificación/push.
  private itemsSummary(
    items: { name?: string; quantity?: number }[] | undefined,
  ): string {
    if (!items || !items.length) return '';
    const parts = items.map(
      (i) => `${i.quantity || 1}x ${i.name || 'Producto'}`,
    );
    let s = parts.join(' · ');
    if (s.length > 120) s = s.slice(0, 117).trimEnd() + '…';
    return s;
  }

  private async notifyNewOrder(
    companyId: number,
    info: {
      orderCode: string;
      total: number;
      customerName?: string;
      online: boolean;
      saleId?: number;
    },
  ) {
    try {
      if (!companyId) return;
      const amount = this.formatCop(info.total);
      const who = info.customerName?.trim()
        ? ` de ${info.customerName.trim()}`
        : '';
      const channel = info.online ? 'pago en línea' : 'contra entrega';

      // Productos del pedido (para que el aviso diga QUÉ compraron).
      let productsLine = '';
      if (info.saleId) {
        const its = await this.prisma.saleItem.findMany({
          where: { saleId: info.saleId },
          select: {
            quantity: true,
            variant: { select: { inventory: { select: { name: true } } } },
          },
        });
        const summary = this.itemsSummary(
          its.map((it: any) => ({
            name: it.variant?.inventory?.name,
            quantity: it.quantity,
          })),
        );
        if (summary) productsLine = `\n🛍 ${summary}`;
      }

      const body = `Pedido ${info.orderCode}${who} por ${amount} (${channel}).${productsLine}`;
      await this.notifications
        ?.createForRoles(companyId, ORDER_NOTIFY_ROLES, {
          type: 'NEW_ORDER',
          title: '🛒 Nuevo pedido',
          body,
          url: '/dashboard/orders',
          data: {
            orderCode: info.orderCode,
            source: 'ECOMMERCE',
            online: info.online,
          },
        })
        .catch(() => null);
      await this.push
        ?.sendToCompanyRoles(companyId, ORDER_NOTIFY_ROLES, {
          title: '🛒 Nuevo pedido',
          body,
          url: '/dashboard/orders',
          tag: 'orders-new',
        })
        .catch(() => null);
    } catch {
      /* los avisos nunca deben tumbar la operación */
    }
  }

  // Correo de confirmación para pedidos CONTRA ENTREGA (pago al recibir).
  // Confirmación del pedido por el CLIENTE (contra entrega): fija el estado
  // PENDIENTE_CONFIRMAR + un token, y le envía al cliente el detalle por CORREO
  // (con fotos + botón "Confirmar pedido") y por WHATSAPP (si la empresa tiene su
  // WhatsApp Business configurado). El enlace de confirmación lleva al cliente a
  // confirmar sin tener que responder el WhatsApp. Reutilizable por el cron de
  // reenvío. Nunca lanza.
  async sendCustomerConfirmation(saleId: number, companyId: number) {
    const sale: any = await this.prisma.sale.findUnique({
      where: { id: saleId },
      select: {
        code: true,
        subtotal: true,
        totalAmount: true,
        notes: true,
        paymentStatus: true,
        confirmToken: true,
        confirmStatus: true,
        shipment: { select: { carrier: true } },
        ecommerceCustomer: {
          select: {
            email: true,
            phone: true,
            firstName: true,
            lastName: true,
            address: true,
            neighborhood: true,
            city: true,
            department: true,
          },
        },
        items: {
          select: {
            quantity: true,
            price: true,
            variant: {
              select: {
                color: true,
                inventory: {
                  select: {
                    name: true,
                    images: {
                      where: IMAGE_ONLY_WHERE,
                      orderBy: { position: 'asc' },
                      take: 1,
                      select: { url: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!sale) return;

    const company: any = await this.prisma.company.findUnique({
      where: { id: companyId },
      omit: { mailPassword: false, whatsappToken: false },
    });
    if (!company) return;

    // Asegura un token para el enlace de confirmación y marca PENDIENTE (si aún
    // no estaba definido). No pisa un pedido ya CONFIRMADO.
    // Pago en línea Y contra entrega pasan por la MISMA página de revisión: el
    // cliente verifica sus datos (dirección, productos, totales) y confirma. Queda
    // PENDIENTE_CONFIRMAR hasta que toque el enlace. (El pago en línea solo cambia
    // el texto del mensaje, no el flujo: "pago aprobado, revisa y confirma".)
    const isPaidOnline = sale.paymentStatus === 'PAGADA';
    let token = sale.confirmToken;
    if (!token) {
      token = randomBytes(16).toString('hex');
      await this.prisma.sale.update({
        where: { id: saleId },
        data: {
          confirmToken: token,
          confirmStatus: sale.confirmStatus ?? 'PENDIENTE_CONFIRMAR',
        },
      });
    }
    const confirmUrl = company.domain
      ? `https://${company.domain}/pedido/confirmar?t=${token}`
      : null;

    const smtp = company.mailHost
      ? {
          host: company.mailHost,
          port: company.mailPort,
          user: company.mailUser,
          pass: company.mailPassword,
          fromEmail: company.mailFromEmail,
          fromName: company.mailFromName || company.name,
        }
      : undefined;

    const subtotal = sale.subtotal != null ? Number(sale.subtotal) : null;
    const total = Number(sale.totalAmount) || 0;
    const shippingCost = subtotal != null ? Math.max(total - subtotal, 0) : null;
    const ec = sale.ecommerceCustomer;
    const address = [ec?.address, ec?.neighborhood, ec?.city, ec?.department]
      .filter(Boolean)
      .join(', ');
    const deliveryMatch = /Entrega:\s*([^·]+)/.exec(sale.notes || '');
    const timeMatch = /Tiempo estimado:\s*([^·]+)/.exec(sale.notes || '');
    const customerName = `${ec?.firstName || ''} ${ec?.lastName || ''}`.trim();
    // Nombre público de la tienda (va en el WhatsApp porque el número puede ser
    // el central de Pegazo y el cliente debe saber de qué tienda es su pedido).
    const storeName = company.mailFromName || company.name || 'tu tienda';
    // isPaidOnline (pago en línea ya aprobado vs contra entrega) se calculó arriba.
    const items = (sale.items || []).map((it: any) => ({
      name: it.variant?.inventory?.name || 'Producto',
      quantity: it.quantity,
      price: Number(it.price) || 0,
      image: it.variant?.inventory?.images?.[0]?.url || null,
    }));
    // Foto de cabecera para el WhatsApp: la del primer producto (las plantillas
    // de Meta solo admiten UNA imagen en la cabecera).
    // Cabecera de la plantilla (imagen): foto del primer producto con imagen; si
    // ninguno tiene, el logo de la tienda como respaldo para que la plantilla con
    // cabecera de imagen nunca falle por falta de parámetro. Null solo si tampoco
    // hay logo (entonces la plantilla no debe declarar cabecera de imagen).
    const headerImage =
      items.find((i: any) => i.image)?.image || company?.logo || null;

    // ---- CORREO (siempre que haya email) ----
    if (ec?.email) {
      await this.mail
        .sendOrderConfirmation({
          to: ec.email,
          companyName: company.mailFromName || company.name || 'Tienda',
          smtp,
          brandColor: company.primaryColor,
          logo: company.logo || null,
          trackUrl: company.domain
            ? `https://${company.domain}/?pedido=${encodeURIComponent(sale.code)}`
            : null,
          confirmUrl,
          replyTo: company.email || company.mailFromEmail || null,
          supportEmail: company.email || company.mailFromEmail || null,
          supportPhone: company.phone || null,
          order: {
            code: sale.code,
            items,
            subtotal,
            shippingCost,
            total,
            address: address || null,
            customerName,
            // Pago en línea ya pagado vs contra entrega (paga al recibir).
            paymentLabel: isPaidOnline ? 'Pago en línea' : 'Contra entrega',
            deliveryLabel: deliveryMatch ? deliveryMatch[1].trim() : null,
            carrier: sale.shipment?.carrier || null,
            estimatedTime: timeMatch ? timeMatch[1].trim() : null,
            // Solo contra entrega muestra "pagas al recibir".
            amountToPay: isPaidOnline ? null : total,
          },
        })
        .catch(() => undefined);
    }

    // ---- WHATSAPP ----
    // Usa el WhatsApp propio de la empresa si lo tiene; si no, el central de
    // Pegazo (env). Así la confirmación se envía aunque el cliente no monte nada.
    const wa = this.resolveWhatsapp(company);
    // Pago en línea YA pagado: si hay plantilla de "pago aprobado", se usa esa
    // (con botón de rastreo) en vez de la de "confirmar pedido". Si no está
    // configurada, cae al flujo normal de confirmación.
    const usePaidTemplate = isPaidOnline && !!wa?.paidTemplate;
    const waTemplate = usePaidTemplate ? wa!.paidTemplate : wa?.orderTemplate;
    // Diagnóstico: por qué NO se envía el WhatsApp (los saltos silenciosos eran
    // imposibles de depurar en producción).
    if (!this.whatsapp) {
      this.logger.warn(`[WA pedido ${sale.code}] servicio WhatsApp no disponible`);
    } else if (!wa) {
      this.logger.warn(
        `[WA pedido ${sale.code}] sin config de WhatsApp (ni empresa ni envs WA_PEGAZO_*)`,
      );
    } else if (!waTemplate) {
      this.logger.warn(
        `[WA pedido ${sale.code}] fuente=${wa.source} sin plantilla (orderTemplate/paidTemplate vacíos)`,
      );
    } else if (!ec?.phone) {
      this.logger.warn(
        `[WA pedido ${sale.code}] el pedido no tiene teléfono del cliente`,
      );
    }
    if (this.whatsapp && wa && waTemplate && ec?.phone) {
      const itemsSummary = items
        .map((i: any) => `${i.quantity}x ${i.name}`)
        .join(', ')
        .slice(0, 400);
      // Resumen "tipo recibo": subtotal, envío, total, pago y dirección. Todos
      // en una sola línea (los parámetros de plantilla no admiten saltos de línea).
      const subtotalStr = this.formatCop(subtotal != null ? subtotal : total);
      const shippingStr =
        shippingCost == null
          ? 'Por confirmar'
          : shippingCost > 0
            ? this.formatCop(shippingCost)
            : 'Gratis';
      const payStr = isPaidOnline
        ? 'Pagado en línea'
        : 'Contra entrega (pagas al recibir)';
      const addressStr = address || 'Por confirmar';
      this.logger.log(
        `[WA pedido ${sale.code}] enviando fuente=${wa.source} plantilla=${waTemplate} lang=${wa.lang} a=${ec.phone}`,
      );
      const waOk = await this.whatsapp.sendOrderTemplate({
        token: wa.token,
        phoneId: wa.phoneId,
        template: waTemplate,
        lang: wa.lang,
        to: ec.phone,
        // Parámetros del cuerpo (en orden): tienda, nombre, código, productos,
        // subtotal, envío, total, pago, dirección. La tienda va primero porque el
        // número puede ser el central de Pegazo.
        bodyParams: [
          storeName,
          customerName || 'Hola',
          sale.code,
          itemsSummary || 'tu pedido',
          subtotalStr,
          shippingStr,
          this.formatCop(total),
          payStr,
          addressStr,
        ],
        headerImageUrl: headerImage,
        // Botón URL dinámico = el TOKEN (ambas plantillas llevan a la página de
        // revisión: base https://<dominio>/pedido/confirmar?t=). La plantilla de
        // "pago aprobado" solo cambia el texto; el flujo de revisión es el mismo.
        buttonUrlSuffix: token,
      });
      this.logger.log(
        `[WA pedido ${sale.code}] resultado=${waOk ? 'ENVIADO' : 'RECHAZADO (ver error arriba)'}`,
      );
    }
  }

  // Resuelve qué WhatsApp Business usar para enviar: el PROPIO de la empresa si
  // está completo (su número/marca, prioridad), o el CENTRAL de Pegazo (env) como
  // respaldo para todas las tiendas. Devuelve null si no hay ninguno configurado.
  private resolveWhatsapp(company: any): {
    source: 'company' | 'pegazo';
    token: string;
    phoneId: string;
    orderTemplate: string | null;
    // Plantilla para pedidos YA PAGADOS en línea ("pago aprobado", con botón de
    // rastreo en vez de "confirmar"). Null = usar el flujo de confirmación normal.
    paidTemplate: string | null;
    confirmedTemplate: string | null;
    lang: string;
  } | null {
    if (
      company?.whatsappToken &&
      company?.whatsappPhoneId &&
      company?.whatsappOrderTemplate
    ) {
      return {
        source: 'company',
        token: company.whatsappToken,
        phoneId: company.whatsappPhoneId,
        orderTemplate: company.whatsappOrderTemplate,
        paidTemplate: company.whatsappPaidTemplate || null,
        confirmedTemplate: company.whatsappConfirmedTemplate || null,
        lang: company.whatsappLang || 'es',
      };
    }
    const token = process.env.WA_PEGAZO_TOKEN;
    const phoneId = process.env.WA_PEGAZO_PHONE_ID;
    const orderTemplate = process.env.WA_PEGAZO_ORDER_TEMPLATE;
    if (token && phoneId && orderTemplate) {
      return {
        source: 'pegazo',
        token,
        phoneId,
        orderTemplate,
        paidTemplate: process.env.WA_PEGAZO_PAID_TEMPLATE || null,
        confirmedTemplate: process.env.WA_PEGAZO_CONFIRMED_TEMPLATE || null,
        lang: process.env.WA_PEGAZO_LANG || 'es',
      };
    }
    return null;
  }

  // Acuse de confirmación: cuando el cliente CONFIRMA (por correo o WhatsApp),
  // se le avisa por AMBOS canales que el pedido ya quedó confirmado, para que no
  // lo confirme de nuevo por el otro canal. El correo sale siempre; el WhatsApp
  // solo si la empresa configuró una plantilla de "confirmado".
  async sendConfirmationAck(saleId: number, companyId: number) {
    const sale: any = await this.prisma.sale.findUnique({
      where: { id: saleId },
      select: {
        code: true,
        ecommerceCustomer: {
          select: { email: true, phone: true, firstName: true, lastName: true },
        },
      },
    });
    if (!sale) return;

    const company: any = await this.prisma.company.findUnique({
      where: { id: companyId },
      omit: { mailPassword: false, whatsappToken: false },
    });
    if (!company) return;

    const ec = sale.ecommerceCustomer;
    const customerName = `${ec?.firstName || ''} ${ec?.lastName || ''}`.trim();
    const storeName = company.mailFromName || company.name || 'tu tienda';
    const trackUrl = company.domain
      ? `https://${company.domain}/?pedido=${encodeURIComponent(sale.code)}`
      : null;

    const smtp = company.mailHost
      ? {
          host: company.mailHost,
          port: company.mailPort,
          user: company.mailUser,
          pass: company.mailPassword,
          fromEmail: company.mailFromEmail,
          fromName: company.mailFromName || company.name,
        }
      : undefined;

    // ---- CORREO (acuse) ----
    if (ec?.email) {
      await this.mail
        .sendOrderConfirmedAck({
          to: ec.email,
          companyName: company.mailFromName || company.name || 'Tienda',
          smtp,
          brandColor: company.primaryColor,
          logo: company.logo || null,
          customerName: customerName || null,
          orderCode: sale.code,
          trackUrl,
          replyTo: company.email || company.mailFromEmail || null,
          supportEmail: company.email || company.mailFromEmail || null,
          supportPhone: company.phone || null,
        })
        .catch(() => undefined);
    }

    // ---- WHATSAPP (acuse) ----
    // Mismo criterio: WhatsApp propio de la empresa o, si no, el central de
    // Pegazo. Solo si hay plantilla de acuse configurada en la fuente que aplique.
    const wa = this.resolveWhatsapp(company);
    if (this.whatsapp && wa && wa.confirmedTemplate && ec?.phone) {
      await this.whatsapp.sendOrderTemplate({
        token: wa.token,
        phoneId: wa.phoneId,
        template: wa.confirmedTemplate,
        lang: wa.lang,
        to: ec.phone,
        // Parámetros del cuerpo: tienda, nombre y código del pedido.
        bodyParams: [storeName, customerName || 'Hola', sale.code],
        // Botón "Seguir mi pedido": deep-link al rastreador de la tienda
        // (https://<dominio>/?pedido=<code>) que abre el modal con el código
        // puesto. El sufijo dinámico del botón = el código del pedido.
        buttonUrlSuffix: sale.code,
      });
    }
  }

  // Resumen del pedido para la página de confirmación (el cliente revisa sus
  // datos antes de confirmar). Se identifica SOLO por el token. No expone datos
  // sensibles de la empresa ni del cliente más allá de lo que él mismo envió.
  async getOrderSummaryByToken(token: string) {
    const t = String(token || '').trim();
    if (!t) throw new BadRequestException('Falta el código de confirmación.');

    const sale: any = await this.prisma.sale.findUnique({
      where: { confirmToken: t },
      select: {
        code: true,
        subtotal: true,
        totalAmount: true,
        notes: true,
        paymentStatus: true,
        confirmStatus: true,
        shipment: { select: { carrier: true } },
        ecommerceCustomer: {
          select: {
            firstName: true,
            lastName: true,
            phone: true,
            address: true,
            neighborhood: true,
            city: true,
            department: true,
          },
        },
        local: {
          select: {
            company: {
              select: {
                name: true,
                logo: true,
                primaryColor: true,
                domain: true,
              },
            },
          },
        },
        items: {
          select: {
            quantity: true,
            price: true,
            variant: {
              select: {
                color: true,
                inventory: {
                  select: {
                    name: true,
                    images: {
                      where: IMAGE_ONLY_WHERE,
                      orderBy: { position: 'asc' },
                      take: 1,
                      select: { url: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!sale) throw new NotFoundException('No encontramos ese pedido.');

    const ec = sale.ecommerceCustomer;
    const company = sale.local?.company || {};
    const subtotal = sale.subtotal != null ? Number(sale.subtotal) : null;
    const total = Number(sale.totalAmount) || 0;
    const shippingCost =
      subtotal != null ? Math.max(total - subtotal, 0) : null;
    const isPaidOnline = sale.paymentStatus === 'PAGADA';
    const address = [ec?.address, ec?.neighborhood, ec?.city, ec?.department]
      .filter(Boolean)
      .join(', ');
    const deliveryMatch = /Entrega:\s*([^·]+)/.exec(sale.notes || '');
    const timeMatch = /Tiempo estimado:\s*([^·]+)/.exec(sale.notes || '');

    return {
      code: sale.code,
      confirmStatus: sale.confirmStatus,
      alreadyConfirmed: sale.confirmStatus === 'CONFIRMADO',
      store: {
        name: company.name || 'Tienda',
        logo: company.logo || null,
        color: company.primaryColor || null,
        // URL pública de la tienda, para que "Volver a la tienda" lleve al
        // dominio real (no al dominio central de Pegazo donde abre el enlace).
        url: company.domain ? `https://${company.domain}` : null,
      },
      customer: {
        name: `${ec?.firstName || ''} ${ec?.lastName || ''}`.trim() || null,
        phone: ec?.phone || null,
        address: address || null,
      },
      payment: {
        isPaidOnline,
        label: isPaidOnline ? 'Pago en línea' : 'Contra entrega',
        amountToPay: isPaidOnline ? null : total,
      },
      delivery: {
        label: deliveryMatch ? deliveryMatch[1].trim() : null,
        carrier: sale.shipment?.carrier || null,
        estimatedTime: timeMatch ? timeMatch[1].trim() : null,
      },
      items: (sale.items || []).map((it: any) => ({
        name: it.variant?.inventory?.name || 'Producto',
        color: it.variant?.color || null,
        quantity: it.quantity,
        price: Number(it.price) || 0,
        image: it.variant?.inventory?.images?.[0]?.url || null,
      })),
      subtotal,
      shippingCost,
      total,
    };
  }

  // El CLIENTE confirma su pedido tocando el enlace (WhatsApp/correo). Marca el
  // pedido CONFIRMADO y lo habilita para envío (confirmedAt). Público (el token
  // es único y secreto). Idempotente.
  async confirmOrderByToken(token: string) {
    const t = String(token || '').trim();
    if (!t) throw new BadRequestException('Falta el código de confirmación.');

    const sale = await this.prisma.sale.findUnique({
      where: { confirmToken: t },
      select: {
        id: true,
        code: true,
        confirmStatus: true,
        local: { select: { companyId: true } },
      },
    });
    if (!sale) throw new NotFoundException('No encontramos ese pedido.');

    const already = sale.confirmStatus === 'CONFIRMADO';
    if (!already) {
      const now = new Date();
      await this.prisma.sale.update({
        where: { id: sale.id },
        data: {
          confirmStatus: 'CONFIRMADO',
          confirmedByCustomerAt: now,
          confirmedAt: now,
        },
      });
      this.realtime?.emit(sale.local.companyId, 'orders', 'update');
      // Acuse por correo + WhatsApp: "ya quedó confirmado" (solo la primera vez,
      // para no duplicar el pedido por el otro canal). No bloquea la respuesta.
      this.sendConfirmationAck(sale.id, sale.local.companyId).catch(() => {
        /* el acuse no debe tumbar la confirmación */
      });
    }

    return { success: true, code: sale.code, alreadyConfirmed: already };
  }

  // Reenvía la confirmación a los pedidos de contra entrega que el cliente aún no
  // confirmó, pasado un tiempo. Lo llama el cron (OrderConfirmReminderService).
  async resendPendingConfirmations(opts?: {
    minAgeMinutes?: number;
    minGapMinutes?: number;
    maxReminders?: number;
  }) {
    const minAge = opts?.minAgeMinutes ?? 15;
    const minGap = opts?.minGapMinutes ?? 30;
    const maxReminders = opts?.maxReminders ?? 2;

    const now = Date.now();
    const olderThan = new Date(now - minAge * 60_000);
    const gapBefore = new Date(now - minGap * 60_000);

    const pending = await this.prisma.sale.findMany({
      where: {
        source: 'ECOMMERCE',
        confirmStatus: 'PENDIENTE_CONFIRMAR',
        createdAt: { lte: olderThan },
        confirmRemindersSent: { lt: maxReminders },
        OR: [
          { lastConfirmReminderAt: null },
          { lastConfirmReminderAt: { lte: gapBefore } },
        ],
      },
      select: { id: true, local: { select: { companyId: true } } },
      take: 50,
    });

    for (const s of pending) {
      try {
        await this.sendCustomerConfirmation(s.id, s.local.companyId);
        await this.prisma.sale.update({
          where: { id: s.id },
          data: {
            confirmRemindersSent: { increment: 1 },
            lastConfirmReminderAt: new Date(),
          },
        });
      } catch {
        /* un fallo de reenvío no debe frenar los demás */
      }
    }
    return pending.length;
  }
}
