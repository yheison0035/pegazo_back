import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { WebsiteContext } from '@/modules/website/interfaces/website-context.interface';
import { reviewsConfig } from '@/common/store-components.util';
import { CloudinaryService } from '@/cloudinary/cloudinary.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { CreateReviewDto } from './dto/create-review.dto';

// Quién recibe el aviso de nueva reseña (el dueño/administrador).
// La moderación vive dentro del módulo "Tienda online" (área del dueño), por eso
// el aviso va al SUPER_ADMIN (dueño), que es quien puede entrar a moderar.
const REVIEW_NOTIFY_ROLES = ['SUPER_ADMIN'];

const STATUS = {
  PENDING: 'PENDIENTE',
  APPROVED: 'APROBADA',
  REJECTED: 'RECHAZADA',
} as const;

// Solo URLs http(s), sin duplicados, máximo 5. Evita guardar basura aunque el
// cliente mande algo raro (las fotos reales vienen del endpoint de media).
function safeImageUrls(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const raw of input) {
    const url = String(raw || '').trim();
    if (!/^https?:\/\//i.test(url) || url.length > 600) continue;
    if (!out.includes(url)) out.push(url);
    if (out.length >= 5) break;
  }
  return out;
}

@Injectable()
export class StoreReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Sube fotos de evidencia a Cloudinary y devuelve sus URLs. Público, pero
   * gated por el componente; solo imágenes; máx. 5. Las fotos solo se verán
   * cuando la reseña que las use quede APROBADA.
   */
  async uploadMedia(website: WebsiteContext, files: Express.Multer.File[]) {
    if (!reviewsConfig(website.company).enabled) {
      throw new ForbiddenException('Las reseñas no están habilitadas.');
    }
    const list = (files || []).slice(0, 5);
    const urls: string[] = [];
    for (const f of list) {
      if (!String(f?.mimetype || '').startsWith('image/')) continue;
      const res = await this.cloudinary.uploadImage(
        f,
        `reviews/${website.companyId}`,
      );
      urls.push(res.url);
    }
    return { urls };
  }

  /** Tira agregada de fotos de compradores (reseñas APROBADAS con imágenes). */
  async photoStrip(inventoryId: number, limit = 12) {
    const rows = await this.prisma.storeReview.findMany({
      where: {
        inventoryId,
        status: STATUS.APPROVED,
        images: { isEmpty: false },
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: { id: true, images: true, authorName: true },
    });
    const photos: { url: string; reviewId: number; author: string }[] = [];
    for (const r of rows) {
      for (const url of r.images || []) {
        photos.push({ url, reviewId: r.id, author: r.authorName });
        if (photos.length >= limit) return photos;
      }
    }
    return photos;
  }

  // ============================ TIENDA (público) ============================

  /** Resumen de calificación de un producto (solo reseñas APROBADAS). */
  async summary(inventoryId: number) {
    const rows = await this.prisma.storeReview.groupBy({
      by: ['rating'],
      where: { inventoryId, status: STATUS.APPROVED },
      _count: { rating: true },
    });

    const breakdown: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let count = 0;
    let sum = 0;
    for (const r of rows) {
      const n = r._count.rating;
      breakdown[r.rating] = n;
      count += n;
      sum += r.rating * n;
    }

    return {
      average: count ? Math.round((sum / count) * 10) / 10 : 0,
      count,
      breakdown,
    };
  }

  /** Resuelve el id del producto por slug dentro de la tienda del dominio. */
  private async resolveInventoryId(slug: string, website: WebsiteContext) {
    const p = await this.prisma.inventory.findFirst({
      where: { slug, localId: website.localId, status: 'ACTIVO' },
      select: { id: true },
    });
    return p?.id ?? null;
  }

  async summaryBySlug(slug: string, website: WebsiteContext) {
    const id = await this.resolveInventoryId(slug, website);
    if (!id) return { average: 0, count: 0, breakdown: {} };
    return this.summary(id);
  }

  async listBySlug(
    slug: string,
    website: WebsiteContext,
    page = 1,
    pageSize = 10,
  ) {
    const id = await this.resolveInventoryId(slug, website);
    if (!id) return { items: [], total: 0, page, pageSize };
    return this.listPublic(id, page, pageSize);
  }

  async photoStripBySlug(slug: string, website: WebsiteContext) {
    const id = await this.resolveInventoryId(slug, website);
    if (!id) return [];
    return this.photoStrip(id);
  }

  /** Listado público (paginado) de reseñas APROBADAS de un producto. */
  async listPublic(inventoryId: number, page = 1, pageSize = 10) {
    const take = Math.min(Math.max(pageSize, 1), 50);
    const skip = (Math.max(page, 1) - 1) * take;

    const [items, total] = await Promise.all([
      this.prisma.storeReview.findMany({
        where: { inventoryId, status: STATUS.APPROVED },
        orderBy: [{ verifiedPurchase: 'desc' }, { createdAt: 'desc' }],
        skip,
        take,
        select: {
          id: true,
          authorName: true,
          rating: true,
          title: true,
          comment: true,
          images: true,
          verifiedPurchase: true,
          reply: true,
          repliedAt: true,
          createdAt: true,
        },
      }),
      this.prisma.storeReview.count({
        where: { inventoryId, status: STATUS.APPROVED },
      }),
    ]);

    return { items, total, page: Math.max(page, 1), pageSize: take };
  }

  /**
   * Crea una reseña desde la tienda. Valida el componente, las reglas (compra
   * requerida / invitados) y decide el estado inicial (moderación o auto-aprobar).
   */
  async createPublic(
    slug: string,
    website: WebsiteContext,
    customerId: number | null,
    dto: CreateReviewDto,
  ) {
    const cfg = reviewsConfig(website.company);
    if (!cfg.enabled) {
      throw new ForbiddenException('Las reseñas no están habilitadas.');
    }

    const product = await this.prisma.inventory.findFirst({
      where: { slug, localId: website.localId, status: 'ACTIVO' },
      select: { id: true, companyId: true, name: true },
    });
    if (!product) {
      throw new NotFoundException('Producto no encontrado.');
    }

    if (!customerId && !cfg.allowGuest) {
      throw new ForbiddenException(
        'Debes iniciar sesión para dejar una reseña.',
      );
    }

    // ¿El autor compró este producto? (pedido enlazado a su cuenta del CRM).
    let verifiedPurchase = false;
    if (customerId) {
      const purchase = await this.prisma.sale.findFirst({
        where: {
          customerId,
          items: { some: { variant: { inventoryId: product.id } } },
        },
        select: { id: true },
      });
      verifiedPurchase = !!purchase;
    }

    if (cfg.requirePurchase && !verifiedPurchase) {
      throw new ForbiddenException(
        'Solo pueden reseñar quienes compraron este producto.',
      );
    }

    const rating = Math.round(Number(dto.rating));
    if (!(rating >= 1 && rating <= 5)) {
      throw new BadRequestException('La calificación debe ser de 1 a 5.');
    }

    const status = cfg.autoApprove ? STATUS.APPROVED : STATUS.PENDING;

    const review = await this.prisma.storeReview.create({
      data: {
        companyId: product.companyId ?? website.companyId,
        inventoryId: product.id,
        customerId: customerId ?? null,
        authorName: dto.authorName.trim().slice(0, 80),
        authorEmail: dto.authorEmail?.trim().slice(0, 160) || null,
        rating,
        title: dto.title?.trim().slice(0, 120) || null,
        comment: dto.comment.trim().slice(0, 1500),
        images: safeImageUrls(dto.images),
        verifiedPurchase,
        status,
        approvedAt: status === STATUS.APPROVED ? new Date() : null,
      },
      select: { id: true, status: true },
    });

    // Aviso al dueño (campana del CRM). Nunca debe tumbar el guardado.
    void this.notifyNewReview(product.companyId ?? website.companyId, {
      productName: product.name,
      rating,
      authorName: dto.authorName.trim(),
      pending: review.status === STATUS.PENDING,
    });

    return {
      success: true,
      id: review.id,
      status: review.status,
      // La tienda muestra el mensaje adecuado según si quedó visible o en revisión.
      pending: review.status === STATUS.PENDING,
    };
  }

  private async notifyNewReview(
    companyId: number,
    info: {
      productName: string;
      rating: number;
      authorName: string;
      pending: boolean;
    },
  ) {
    try {
      if (!companyId) return;
      const stars = '★'.repeat(info.rating) + '☆'.repeat(5 - info.rating);
      const estado = info.pending
        ? 'Pendiente de aprobación.'
        : 'Publicada.';
      const body = `${stars} de ${info.authorName} en "${info.productName}". ${estado}`;
      await this.notifications
        ?.createForRoles(companyId, REVIEW_NOTIFY_ROLES, {
          type: 'NEW_REVIEW',
          title: '⭐ Nueva reseña',
          body,
          url: '/dashboard/website?tab=resenas',
          data: { productName: info.productName, rating: info.rating },
        })
        .catch(() => null);
    } catch {
      /* los avisos nunca deben tumbar la operación */
    }
  }

  // ============================== CRM (dueño) ==============================

  /** Conteo por estado (para el badge de "pendientes" en el CRM). */
  async summaryForCrm(user: any) {
    const rows = await this.prisma.storeReview.groupBy({
      by: ['status'],
      where: { companyId: user.companyId },
      _count: { status: true },
    });
    const out = { PENDIENTE: 0, APROBADA: 0, RECHAZADA: 0, total: 0 };
    for (const r of rows) {
      out[r.status] = r._count.status;
      out.total += r._count.status;
    }
    return out;
  }

  /** Listado paginado para moderar en el CRM. */
  async listForCrm(user: any, query: any) {
    const take = Math.min(Math.max(Number(query?.pageSize) || 20, 1), 100);
    const page = Math.max(Number(query?.page) || 1, 1);
    const skip = (page - 1) * take;

    const where: any = { companyId: user.companyId };
    if (query?.status && query.status !== 'TODAS') {
      where.status = query.status;
    }
    if (query?.inventoryId) {
      where.inventoryId = Number(query.inventoryId);
    }
    if (query?.search) {
      where.OR = [
        { authorName: { contains: query.search, mode: 'insensitive' } },
        { comment: { contains: query.search, mode: 'insensitive' } },
        { inventory: { name: { contains: query.search, mode: 'insensitive' } } },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.storeReview.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          inventory: { select: { id: true, name: true, slug: true } },
        },
      }),
      this.prisma.storeReview.count({ where }),
    ]);

    return { items, total, page, pageSize: take };
  }

  private async getOwned(user: any, id: number) {
    const review = await this.prisma.storeReview.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!review) throw new NotFoundException('Reseña no encontrada.');
    return review;
  }

  async setStatus(user: any, id: number, status: string) {
    await this.getOwned(user, id);
    const approving = status === STATUS.APPROVED;
    return this.prisma.storeReview.update({
      where: { id },
      data: {
        status,
        approvedAt: approving ? new Date() : null,
      },
    });
  }

  async reply(user: any, id: number, text?: string) {
    await this.getOwned(user, id);
    const clean = (text || '').trim().slice(0, 1500);
    return this.prisma.storeReview.update({
      where: { id },
      data: {
        reply: clean || null,
        repliedAt: clean ? new Date() : null,
      },
    });
  }

  async remove(user: any, id: number) {
    await this.getOwned(user, id);
    await this.prisma.storeReview.delete({ where: { id } });
    return { success: true };
  }
}
