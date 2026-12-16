import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { buildSaleInvoicePdf } from './invoice-pdf.util';
import { CreateSaleDto, CreateSaleItemDto } from './dto/create-sale.dto';
import { UpdateSaleDto } from './dto/update-sale.dto';
import {
  getAccessibleLocalIds,
  assertLocalAccess,
  resolveScopedLocalId,
} from '@/common/access-locals.util';
import {
  PaymentMethod,
  PaymentStatus,
  Status,
  ShippingStatus,
  Prisma,
  AppointmentStatus,
  InstallmentFrequency,
} from '@prisma/client';
import { buildCreditPlan, summarizeCredit } from './credit-plan.util';
import {
  getReceivedEntries,
  sumReceived,
  byMethod as receivedByMethodMap,
} from '@/common/money-received.util';
import { StockService } from '@/inventory/stock.service';
import { PlanLimitsService } from '@/common/plan-limits.service';
import { assertPeriodOpen } from '@/common/period-close.util';
import {
  formatLocalDate,
  getDayRange,
  getRangeDates,
} from '@/common/date-range.util';
import { applyLocalFilter } from '@/common/local-filter.util';
import {
  isFinancingMethod,
  estimateDisbursementDate,
} from '@/common/financing.util';
import { resolveBranding } from '@/common/branding.util';
import { AuditService } from '@/audit/audit.service';
import {
  replayCustomerStamps,
  applyLoyaltyVisit,
  loyaltyStatus,
} from '@/common/loyalty.util';
import { RecipesService } from '@/recipes/recipes.service';
import { MailService } from '@/mail/mail.service';
import { CreditRemindersService } from './credit-reminders.service';

@Injectable()
export class SalesService {
  private readonly logger = new Logger(SalesService.name);

  constructor(
    private prisma: PrismaService,
    private stockService: StockService,
    private audit: AuditService,
    private planLimits: PlanLimitsService,
    private recipes: RecipesService,
    private mail: MailService,
    private creditReminders: CreditRemindersService,
  ) {}

  // Recalcula los sellos de fidelización de UN cliente desde todas sus ventas
  // válidas (única fuente de verdad). Se llama al crear/anular/editar una venta,
  // así el sello queda idéntico al que da "Sincronizar", anular reversa la
  // visita, y todos los módulos ven lo mismo. El Consumidor Final no acumula.
  private async recomputeLoyaltyForCustomer(
    db: Prisma.TransactionClient | PrismaService,
    companyId: number,
    customerId: number | null | undefined,
  ) {
    if (!customerId) return;

    const company = await db.company.findUnique({
      where: { id: companyId },
      select: {
        loyaltyEnabled: true,
        loyaltyTier1Visits: true,
        loyaltyTier1Percent: true,
        loyaltyTier2Visits: true,
        loyaltyTier2Percent: true,
        loyaltyMaxDays: true,
      },
    });
    if (!company?.loyaltyEnabled) return;

    const customer = await db.customer.findFirst({
      where: { id: customerId, companyId },
      select: { id: true, document: true, loyaltyManualComplete: true },
    });
    if (!customer || customer.document === '222222222222') return;

    const sales = await db.sale.findMany({
      where: {
        customerId,
        saleStatus: { notIn: ['CANCELADA', 'RECHAZADA', 'DEVUELTA'] as any },
        local: { is: { companyId } },
      },
      select: { saleDate: true },
      orderBy: { saleDate: 'asc' },
    });

    const replay = replayCustomerStamps(company as any, sales);
    // Si el dueño lo graduó a mano, se respeta: tarjeta completa, no acumula más.
    const stamps = customer.loyaltyManualComplete
      ? company.loyaltyTier2Visits
      : replay.stamps;
    const completed = customer.loyaltyManualComplete || replay.completed;
    await db.customer.update({
      where: { id: customerId },
      data: {
        loyaltyStamps: stamps,
        loyaltyLastVisit: replay.last,
        loyaltyCompleted: completed,
      },
    });
  }

  // % de descuento de fidelización que le toca a ESTA venta según los sellos
  // actuales del cliente (0 si no aplica). Se usa para garantizar el descuento
  // en los servicios aunque el POS no lo mande.
  private async loyaltyDiscountForSale(
    companyId: number,
    dto: any,
  ): Promise<number> {
    if (!dto.customerId) return 0;
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: {
        loyaltyEnabled: true,
        loyaltyTier1Visits: true,
        loyaltyTier1Percent: true,
        loyaltyTier2Visits: true,
        loyaltyTier2Percent: true,
        loyaltyMaxDays: true,
      },
    });
    if (!company?.loyaltyEnabled) return 0;
    const customer = await this.prisma.customer.findFirst({
      where: { id: Number(dto.customerId), companyId },
      select: {
        document: true,
        loyaltyStamps: true,
        loyaltyLastVisit: true,
        loyaltyCompleted: true,
        loyaltyManualComplete: true,
      },
    });
    if (!customer || customer.document === '222222222222') return 0;
    const when = dto.saleDate ? new Date(dto.saleDate) : new Date();
    const { discount } = applyLoyaltyVisit(company as any, customer, when);
    return discount || 0;
  }

  // Fiado / crédito solo desde el plan Impulso. Se valida al crear/editar venta.
  private async assertFiadoAllowed(dto: any, user: any) {
    const usaFiado =
      dto?.paymentStatus === 'FIADO' || dto?.paymentMethod === 'CREDITO';
    if (usaFiado) {
      await this.planLimits.assertModule(user.companyId, 'fiado');
    }
  }

  // Descompone un total de línea en base gravable + IVA.
  //  - includeIva=true  : el precio YA incluye IVA → se le extrae.
  //  - includeIva=false : el IVA se suma sobre el precio.
  private taxParts(gross: number, ratePct: number, includeIva: boolean) {
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const rate = ratePct > 0 ? ratePct : 0;
    if (rate === 0) return { base: r2(gross), tax: 0 };
    if (includeIva) {
      const base = r2(gross / (1 + rate / 100));
      return { base, tax: r2(gross - base) };
    }
    return { base: r2(gross), tax: r2((gross * rate) / 100) };
  }

  // Tasa de IVA que aplica a un ítem según la config fiscal de la empresa.
  private itemTaxRate(
    productRate: any,
    fiscal: { responsableIVA: boolean; defaultTaxRate: any },
  ): number {
    if (!fiscal?.responsableIVA) return 0;
    const pr = Number(productRate) || 0;
    return pr > 0 ? pr : Number(fiscal.defaultTaxRate) || 0;
  }

  private calculateSubtotal(price: number, quantity: number, discount = 0) {
    if (discount < 0) {
      throw new BadRequestException('El descuento no puede ser negativo');
    }

    const subtotal = price * quantity;

    if (discount > subtotal) {
      throw new BadRequestException(
        'El descuento no puede ser mayor al subtotal',
      );
    }

    return subtotal - discount;
  }

  private validateItem(item: CreateSaleItemDto) {
    if (
      (!item.inventoryVariantId && !item.serviceId) ||
      (item.inventoryVariantId && item.serviceId)
    ) {
      throw new BadRequestException(
        'Cada item debe ser producto o servicio, no ambos ni ninguno',
      );
    }
  }

  async findAllPaginated(user: any, query: any) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    const localIds = await getAccessibleLocalIds(this.prisma, user);

    const where: any = {};

    if (user.role !== 'SUPER_PLATFORM_ADMIN') {
      where.local = {
        is: {
          companyId: user.companyId,
        },
      };
    }

    applyLocalFilter(where, user, localIds, 'sale');

    if (query.code) {
      where.code = {
        contains: query.code,
        mode: 'insensitive',
      };
    }

    if (query.customer) {
      where.customer = {
        is: {
          OR: [
            { name: { contains: query.customer, mode: 'insensitive' } },
            { phone: { contains: query.customer, mode: 'insensitive' } },
          ],
        },
      };
    }

    if (query.userId) {
      const numericUserId = Number(query.userId);

      if (!isNaN(numericUserId)) {
        where.userId = numericUserId;
      } else {
        where.user = {
          is: {
            name: {
              contains: query.userId,
              mode: 'insensitive',
            },
          },
        };
      }
    }

    if (query.localId) {
      const v = String(query.localId).trim();
      if (/^\d+$/.test(v)) {
        where.localId = Number(v);
      } else {
        where.local = where.local || {};
        where.local.is = {
          ...(where.local.is || {}),
          name: { contains: v, mode: 'insensitive' },
        };
      }
    }

    if (query.paymentMethod) {
      where.paymentMethod = query.paymentMethod;
    }

    // Separar facturación normal vs electrónica en "Ventas realizadas".
    if (query.invoiceType === 'NORMAL' || query.invoiceType === 'ELECTRONICA') {
      where.invoiceType = query.invoiceType;
    }

    if (query.paymentStatus) {
      where.paymentStatus = query.paymentStatus;
    } else {
      // Ocultar pedidos de la tienda online con pago NO confirmado
      // (EN_VALIDACION): no son ventas reales hasta que el pago se confirme.
      // Y ocultar los PLAN_SEPARE (apartados activos): no son ventas realizadas
      // hasta que se entregan (ahí pasan a PAGADA y aparecen aquí). Para LISTAR
      // los apartados se consulta con ?paymentStatus=PLAN_SEPARE.
      // El FIADO (crédito) SÍ es una venta realizada: el producto se entrega y
      // sale de stock al venderse; solo que su pago queda pendiente. Por eso
      // aparece aquí (con estado Crédito) y además en Cartera hasta que se salda.
      where.NOT = [
        ...(where.NOT || []),
        { source: 'ECOMMERCE', paymentStatus: 'EN_VALIDACION' },
        { paymentStatus: 'PLAN_SEPARE' },
      ];
    }

    if (query.totalAmount) {
      const amount = Number(query.totalAmount);

      if (!isNaN(amount)) {
        where.totalAmount = amount;
      }
    }

    if (query.saleDate) {
      const raw = String(query.saleDate).trim();
      let y: number | undefined;
      let m: number | undefined;
      let d: number | undefined;

      if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
        [y, m, d] = raw.slice(0, 10).split('-').map(Number);
      } else if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(raw)) {
        [d, m, y] = raw.split('/').map(Number);
      }

      if (y && m && d) {
        // Rango del día en zona Colombia (UTC-5), expresado en UTC.
        const start = new Date(Date.UTC(y, m - 1, d, 5, 0, 0));
        const end = new Date(Date.UTC(y, m - 1, d + 1, 5, 0, 0));
        where.saleDate = { gte: start, lt: end };
      }
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.sale.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ saleDate: 'desc' }, { createdAt: 'desc' }],
        include: {
          items: {
            include: {
              variant: {
                include: {
                  inventory: true,
                },
              },
              service: true,
            },
          },
          customer: true,
          user: true,
          local: true,
        },
      }),

      this.prisma.sale.count({ where }),
    ]);

    const auditMap = await this.audit.latestFor(
      'sale',
      items.map((s) => s.id),
      user.companyId,
    );

    // Estado de fidelización del cliente de cada venta (para el WhatsApp
    // adaptado en Ventas realizadas).
    const loyaltyCfg = await this.prisma.company.findUnique({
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
    const nowL = new Date();

    return {
      success: true,
      data: items.map((s) => ({
        ...s,
        lastAudit: auditMap[s.id] || null,
        customer: s.customer
          ? { ...s.customer, loyalty: loyaltyStatus(loyaltyCfg as any, s.customer, nowL) }
          : s.customer,
      })),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // Clientes por reactivar: su última visita fue hace `minDays` días o más (por
  // defecto 20; un hombre rara vez tarda tanto en volver a motilarse). Si volvió
  // antes de ese umbral, no aparece. Marca `contacted` si ya se le escribió en
  // los últimos 7 días. Ordenados del que lleva más tiempo sin volver primero.
  async getInactiveCustomers(user: any, minDays = 20, maxDays?: number) {
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const now = Date.now();
    const cutoff = new Date(now - minDays * 86400000); // última visita <= aquí
    const oldest = maxDays ? new Date(now - maxDays * 86400000) : null;
    const WEEK = 7 * 86400000;

    // Sale no tiene companyId: se escopa por la empresa del local relacionado.
    const where: any = {
      customerId: { not: null },
      saleStatus: { notIn: ['CANCELADA', 'RECHAZADA', 'DEVUELTA'] as any },
    };
    if (user.role !== 'SUPER_PLATFORM_ADMIN') {
      where.local = { is: { companyId: user.companyId } };
    }
    applyLocalFilter(where, user, localIds, 'sale');

    const grouped = await this.prisma.sale.groupBy({
      by: ['customerId'],
      where,
      _max: { saleDate: true },
      _count: { _all: true },
    });

    // Última visita hace `minDays` días o más (y no más antigua que maxDays si se pasó).
    const candidates = grouped.filter((g) => {
      const last = g._max.saleDate;
      if (!last) return false;
      if (last > cutoff) return false;
      if (oldest && last < oldest) return false;
      return true;
    });

    if (!candidates.length) return { success: true, data: [] };

    const candidateIds = candidates.map((c) => c.customerId as number);

    const customers = await this.prisma.customer.findMany({
      where: {
        id: { in: candidateIds },
        companyId: user.companyId,
        phone: { not: null },
      },
      select: {
        id: true,
        name: true,
        phone: true,
        document: true,
        lastWinbackAt: true,
      },
    });

    const map = new Map(customers.map((c) => [c.id, c]));

    // Último servicio realizado por cada cliente: se toma de su venta más
    // reciente (los ítems con servicio). Sirve para que la recepcionista sepa
    // qué se hizo y agende más rápido.
    const recentSales = await this.prisma.sale.findMany({
      where: { ...where, customerId: { in: candidateIds } },
      orderBy: { saleDate: 'desc' },
      select: {
        customerId: true,
        items: {
          select: {
            service: { select: { name: true } },
            variant: { select: { inventory: { select: { name: true } } } },
          },
        },
      },
    });

    // Vienen ordenadas por fecha desc: para cada cliente se guarda lo último que
    // consumió (servicio o producto) de su venta más reciente con ítems.
    const lastServiceByCustomer = new Map<number, string>();
    for (const s of recentSales) {
      if (s.customerId == null) continue;
      if (lastServiceByCustomer.has(s.customerId)) continue;
      const names = s.items
        .map((it) => it.service?.name || it.variant?.inventory?.name)
        .filter((n): n is string => !!n);
      if (names.length) {
        lastServiceByCustomer.set(s.customerId, names.slice(0, 2).join(', '));
      }
    }

    const data = candidates
      .map((c) => {
        const cust = map.get(c.customerId as number);
        if (!cust) return null;
        if (!cust.phone || cust.document === '222222222222') return null;
        const last = c._max.saleDate as Date;
        const days = Math.floor((now - last.getTime()) / 86400000);
        // "Escrito" si se le contactó dentro de la última semana.
        const contacted =
          !!cust.lastWinbackAt &&
          now - new Date(cust.lastWinbackAt).getTime() <= WEEK;
        return {
          id: cust.id,
          name: cust.name,
          phone: cust.phone,
          lastVisit: last.toISOString(),
          days,
          visits: c._count._all,
          lastService: lastServiceByCustomer.get(cust.id) || null,
          contacted,
          contactedAt: contacted
            ? new Date(cust.lastWinbackAt as Date).toISOString()
            : null,
        };
      })
      .filter(Boolean)
      .sort((a: any, b: any) => b.days - a.days);

    return { success: true, data };
  }

  // Registra que ya se le escribió al cliente (campaña de reactivación).
  async markWinbackContacted(customerId: number, user: any) {
    const cust = await this.prisma.customer.findFirst({
      where: { id: customerId, companyId: user.companyId },
    });
    if (!cust) throw new NotFoundException('Cliente no encontrado');

    const now = new Date();
    await this.prisma.customer.update({
      where: { id: customerId },
      data: { lastWinbackAt: now },
    });

    return { success: true, data: { id: customerId, contactedAt: now.toISOString() } };
  }

  // ============================ PEDIDOS (WEB) ============================
  // Los pedidos son ventas originadas en la tienda online (source = ECOMMERCE).
  // Se listan/gestionan aparte de las ventas de mostrador.
  async findOrders(user: any, query: any) {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    // Cada pedido web vive en el local de su tienda online (website.localId): se
    // aísla por local como el resto. El dueño ve todos y puede acotar con
    // ?localId; los roles de sede, solo los de su local.
    const where: any = {
      source: 'ECOMMERCE',
      local: { is: { companyId: user.companyId } },
    };

    const localIds = await getAccessibleLocalIds(this.prisma, user);
    applyLocalFilter(where, user, localIds, 'sale');
    if (query.localId && /^\d+$/.test(String(query.localId))) {
      const req = Number(query.localId);
      if (localIds === null || localIds.includes(req)) {
        where.AND = where.AND || [];
        where.AND.push({ localId: req });
      } else {
        where.AND = where.AND || [];
        where.AND.push({ localId: -1 });
      }
    }

    if (query.code) {
      where.code = { contains: query.code, mode: 'insensitive' };
    }

    if (query.shippingStatus) where.shippingStatus = query.shippingStatus;
    if (query.paymentStatus) {
      where.paymentStatus = query.paymentStatus;
    } else {
      // Ocultar pedidos con PAGO EN LÍNEA aún no confirmado (Wompi no ha
      // aprobado). No deben aparecer hasta que el pago se confirme; si se
      // confirma pasan a PAGADA, si falla quedan CANCELADA/RECHAZADA.
      where.paymentStatus = { not: 'EN_VALIDACION' };
    }

    if (query.customer) {
      where.OR = [
        {
          ecommerceCustomer: {
            is: {
              OR: [
                { firstName: { contains: query.customer, mode: 'insensitive' } },
                { lastName: { contains: query.customer, mode: 'insensitive' } },
                { phone: { contains: query.customer, mode: 'insensitive' } },
                { email: { contains: query.customer, mode: 'insensitive' } },
              ],
            },
          },
        },
        {
          customer: {
            is: {
              OR: [
                { name: { contains: query.customer, mode: 'insensitive' } },
                { phone: { contains: query.customer, mode: 'insensitive' } },
              ],
            },
          },
        },
      ];
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.sale.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ saleDate: 'desc' }, { createdAt: 'desc' }],
        include: {
          ecommerceCustomer: true,
          customer: true,
          shipment: true,
          local: true,
          _count: { select: { items: true } },
        },
      }),
      this.prisma.sale.count({ where }),
    ]);

    return {
      success: true,
      data: items,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOrderOne(id: number, user: any) {
    const order = await this.prisma.sale.findFirst({
      where: {
        id,
        source: 'ECOMMERCE',
        local: { is: { companyId: user.companyId } },
      },
      include: {
        items: {
          include: {
            variant: { include: { inventory: true } },
            service: true,
          },
        },
        ecommerceCustomer: true,
        customer: true,
        user: true,
        local: true,
        shipment: true,
      },
    });

    if (!order) throw new NotFoundException('Pedido no encontrado');
    await assertLocalAccess(this.prisma, user, order.localId);

    return { success: true, data: order };
  }

  // Descarga una imagen (logo, QR) y la devuelve como data URI base64 para
  // incrustarla en el PDF. Devuelve null si no hay URL o si la descarga falla
  // (la factura se genera igual, sin esa imagen). Timeout corto para no colgar
  // el envío si el recurso externo no responde.
  private async fetchImageDataUri(url?: string | null): Promise<string | null> {
    if (!url || !/^https?:\/\//i.test(url)) return null;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 6000);
      const resp = await fetch(url, { signal: ctrl.signal });
      clearTimeout(t);
      if (!resp.ok) return null;
      const type = resp.headers.get('content-type') || '';
      if (!type.startsWith('image/')) return null;
      const buf = Buffer.from(await resp.arrayBuffer());
      if (!buf.length || buf.length > 3_000_000) return null;
      return `data:${type};base64,${buf.toString('base64')}`;
    } catch (e: any) {
      this.logger.warn(`No se pudo descargar la imagen ${url}: ${e?.message}`);
      return null;
    }
  }

  // Envía la factura de una venta (normal o electrónica) como PDF adjunto al
  // correo indicado. Usa el SMTP propio de la empresa si está configurado; si no,
  // el correo central (Resend/Brevo).
  async sendSaleInvoiceEmail(user: any, id: number, to: string) {
    const email = String(to || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('Correo inválido.');
    }
    const sale = await this.prisma.sale.findFirst({
      where: { id, local: { is: { companyId: user.companyId } } },
      include: {
        items: {
          include: {
            variant: { include: { inventory: true } },
            service: true,
          },
        },
        customer: true,
        ecommerceCustomer: true,
        local: true,
        user: true,
        payments: true,
      },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada');
    await assertLocalAccess(this.prisma, user, sale.localId);

    // La empresa (con su SMTP). mailPassword se omite globalmente, por eso se
    // pide explícitamente con omit.
    const company: any = await this.prisma.company.findUnique({
      where: { id: sale.local.companyId },
      omit: { mailPassword: false },
    });

    // Marca del comprobante (misma regla que la factura POS): si la empresa
    // tiene varias sedes, usa los datos del LOCAL de la venta (con caída a la
    // empresa); con una sola sede, los de la empresa. La dirección siempre es la
    // del local cuando existe.
    const localCount = await this.prisma.local.count({
      where: {
        companyId: sale.local.companyId,
        status: { not: 'ELIMINADO' as any },
      },
    });
    const brand = resolveBranding(company, sale.local, localCount > 1);
    brand.address = sale.local?.address || brand.address;

    // Logo (local o empresa) y QR de verificación descargados y convertidos a
    // data URI para incrustarlos en el PDF (pdfmake tiene bloqueado el acceso
    // por URL). Si la descarga falla, el PDF simplemente omite esa imagen.
    const verifyUrl = `https://pegazo.co/verifyCodeSale?code=${sale.code}`;
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(
      verifyUrl,
    )}`;
    const [logoDataUri, qrDataUri] = await Promise.all([
      this.fetchImageDataUri(brand.logo),
      this.fetchImageDataUri(qrUrl),
    ]);

    // Plan separe: abonado y saldo pendiente (igual que la validación pública).
    const total = Number(sale.totalAmount) || 0;
    const paid = (sale.payments || []).reduce(
      (a: number, p: any) => a + Number(p.amount || 0),
      0,
    );
    const saldo = Math.max(0, total - paid);

    const pdf = await buildSaleInvoicePdf(sale, {
      brand,
      logoDataUri,
      qrDataUri,
      responsableIVA: !!company?.responsableIVA,
      sellerName: sale.user?.name || null,
      paid,
      saldo,
    });
    const companyName = company?.mailFromName || brand.name || 'Tienda';
    const smtp = company?.mailHost
      ? {
          host: company.mailHost,
          port: company.mailPort,
          user: company.mailUser,
          pass: company.mailPassword,
          fromEmail: company.mailFromEmail,
          fromName: company.mailFromName || brand.name,
        }
      : undefined;
    const number = sale.eInvoiceNumber || sale.code;
    const subject = `Factura ${number} · ${companyName}`;
    // El cuerpo del correo muestra el logo del local/empresa que la envía.
    const logoHtml = brand.logo
      ? `<div style="text-align:center;margin-bottom:16px">
           <img src="${brand.logo}" alt="${brand.name || 'Logo'}" style="max-height:72px;max-width:220px;object-fit:contain" />
         </div>`
      : '';
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2937;line-height:1.6;max-width:520px;margin:0 auto">
      ${logoHtml}
      <p>Hola${sale.customer?.name ? ` ${sale.customer.name}` : ''},</p>
      <p>Adjuntamos la factura <b>${number}</b> de tu compra en <b>${brand.name || companyName}</b>.</p>
      <p>Gracias por tu compra.</p>
    </div>`;
    const res = await this.mail.sendInvoiceEmail({
      to: email,
      subject,
      html,
      companyName,
      smtp,
      attachments: [
        {
          filename: `factura-${sale.code}.pdf`,
          content: pdf.toString('base64'),
          contentType: 'application/pdf',
        },
      ],
    });
    return { success: true, ...res, to: email };
  }

  // Actualiza el cumplimiento del pedido: estado de envío + datos de la guía
  // (transportadora, número, fechas). Crea el Shipment si no existe.
  // Restaura el stock de un item respetando el "bucket" de la TIENDA ONLINE:
  // si el pedido es de la tienda y el producto maneja cantidad online
  // (Inventory.onlineStock != null), se devuelve a ESE bucket —que fue el que se
  // descontó al crear/pagar el pedido—, nunca al stock real de la variante. Para
  // ventas físicas (POS) o productos sin bucket online, se restaura el stock real
  // de la variante, como siempre.
  private async restoreItemStock(
    tx: Prisma.TransactionClient,
    variantId: number,
    quantity: number,
    isEcommerce: boolean,
  ) {
    if (isEcommerce) {
      const variant = await tx.inventoryVariant.findUnique({
        where: { id: variantId },
        select: {
          onlineStock: true,
          inventory: {
            select: {
              id: true,
              onlineStock: true,
              local: {
                select: {
                  company: { select: { ecommerceUseOnlineStock: true } },
                },
              },
            },
          },
        },
      });
      // Interruptor global "Cantidad tienda online": si está APAGADO, se ignora
      // el bucket virtual y el stock se devuelve al STOCK REAL (igual que el
      // descuento al pagar/crear el pedido con el interruptor apagado).
      const useBucket =
        variant?.inventory?.local?.company?.ecommerceUseOnlineStock !== false;
      // Precedencia del bucket: color (variante) → producto. Se devuelve a ESE
      // bucket que fue el que se descontó; nunca al stock real cuando hay bucket.
      if (useBucket && variant && variant.onlineStock != null) {
        await tx.inventoryVariant.update({
          where: { id: variantId },
          data: { onlineStock: { increment: quantity } },
        });
        return;
      }
      const inv = variant?.inventory;
      if (useBucket && inv && inv.onlineStock != null) {
        await tx.inventory.update({
          where: { id: inv.id },
          data: { onlineStock: { increment: quantity } },
        });
        return;
      }
    }
    await this.stockService.increment(variantId, quantity, tx);
  }

  // Cancela un pedido de la tienda y devuelve el stock SOLO si realmente se había
  // descontado (contra entrega, o pago en línea ya PAGADO). Los pedidos online
  // sin confirmar (EN_VALIDACION) nunca descontaron, así que no se restaura.
  // Conserva el registro (queda CANCELADA) a diferencia de eliminar.
  async cancelOrder(id: number, user: any) {
    const sale = await this.prisma.sale.findFirst({
      where: {
        id,
        source: 'ECOMMERCE',
        local: { is: { companyId: user.companyId } },
      },
      include: { items: true },
    });
    if (!sale) throw new NotFoundException('Pedido no encontrado');
    await assertLocalAccess(this.prisma, user, sale.localId);
    if (sale.saleStatus === 'CANCELADA') {
      return { success: true, message: 'El pedido ya estaba cancelado' };
    }

    const stockWasTaken =
      sale.paymentMethod === 'EFECTIVO' || sale.paymentStatus === 'PAGADA';

    return this.prisma.$transaction(async (tx) => {
      if (stockWasTaken) {
        for (const item of sale.items) {
          if (item.inventoryVariantId) {
            await this.restoreItemStock(
              tx,
              item.inventoryVariantId,
              item.quantity,
              sale.source === 'ECOMMERCE',
            );
          }
        }
      }

      // Caja: quita el ingreso automático para que el arqueo baje al instante.
      await tx.cashMovement.deleteMany({ where: { saleId: id } });

      await tx.sale.update({
        where: { id },
        data: {
          saleStatus: 'CANCELADA',
          paymentStatus:
            sale.paymentStatus === 'PAGADA' ? 'REEMBOLSADO' : 'ANULADO',
        },
      });

      await this.recomputeLoyaltyForCustomer(
        tx,
        user.companyId,
        sale.customerId,
      );

      await this.audit.log({
        entity: 'sale',
        entityId: id,
        action: 'UPDATE',
        user,
        changes: { cancel: true, stockRestored: stockWasTaken },
      });

      return {
        success: true,
        message: stockWasTaken
          ? 'Pedido cancelado y stock devuelto'
          : 'Pedido cancelado',
      };
    });
  }

  async updateOrderFulfillment(id: number, user: any, dto: any) {
    const order = await this.prisma.sale.findFirst({
      where: {
        id,
        source: 'ECOMMERCE',
        local: { is: { companyId: user.companyId } },
      },
      include: { shipment: true, ecommerceCustomer: true },
    });

    if (!order) throw new NotFoundException('Pedido no encontrado');
    await assertLocalAccess(this.prisma, user, order.localId);

    // Paso 1 (interno): confirmar el pedido y los datos con el cliente. No envía
    // correo al cliente (no ve este estado); solo habilita el resto del flujo.
    if (dto.confirm === true) {
      if (!order.confirmedAt) {
        await this.prisma.sale.update({
          where: { id },
          data: { confirmedAt: new Date() },
        });
        await this.audit.log({
          entity: 'sale',
          entityId: id,
          action: 'UPDATE',
          user,
          changes: { confirmed: true },
        });
      }
      return this.findOrderOne(id, user);
    }

    const prevStatus = order.shippingStatus;
    const status: ShippingStatus | undefined =
      dto.shippingStatus && ShippingStatus[dto.shippingStatus]
        ? dto.shippingStatus
        : undefined;

    // No se puede avanzar el estado del envío sin confirmar antes el pedido.
    if (status && status !== prevStatus && !order.confirmedAt) {
      throw new BadRequestException(
        'Primero confirma el pedido y los datos con el cliente antes de cambiar el estado del envío.',
      );
    }

    // Fechas automáticas según el estado, respetando lo que llegue explícito.
    const now = new Date();
    const shippedAt =
      dto.shippedAt !== undefined
        ? dto.shippedAt
          ? new Date(dto.shippedAt)
          : null
        : status === 'EN_CAMINO' && !order.shipment?.shippedAt
          ? now
          : undefined;
    const deliveredAt =
      dto.deliveredAt !== undefined
        ? dto.deliveredAt
          ? new Date(dto.deliveredAt)
          : null
        : status === 'ENTREGADO' && !order.shipment?.deliveredAt
          ? now
          : undefined;

    // Al marcar ENTREGADO, el pedido queda PAGADO automáticamente (el cliente
    // pagó al recibir, en contra entrega; los online ya venían PAGADA). Todo lo
    // decide el backend; el front solo refleja lo que devuelve.
    const markPaidOnDelivery =
      status === 'ENTREGADO' && order.paymentStatus !== 'PAGADA';

    await this.prisma.$transaction(async (tx) => {
      if (status) {
        await tx.sale.update({
          where: { id },
          data: {
            shippingStatus: status,
            ...(markPaidOnDelivery && { paymentStatus: 'PAGADA' as any }),
          },
        });
      }

      const shipmentData: any = {};
      if (dto.carrier !== undefined) shipmentData.carrier = dto.carrier;
      if (dto.trackingNumber !== undefined)
        shipmentData.trackingNumber = dto.trackingNumber;
      if (dto.notes !== undefined) shipmentData.notes = dto.notes;
      if (status) shipmentData.status = status;
      if (shippedAt !== undefined) shipmentData.shippedAt = shippedAt;
      if (deliveredAt !== undefined) shipmentData.deliveredAt = deliveredAt;

      if (Object.keys(shipmentData).length > 0) {
        await tx.shipment.upsert({
          where: { saleId: id },
          create: { saleId: id, ...shipmentData },
          update: shipmentData,
        });
      }
    });

    await this.audit.log({
      entity: 'sale',
      entityId: id,
      action: 'UPDATE',
      user,
      changes: { fulfillment: dto },
    });

    // Correo AUTOMÁTICO al cliente cuando el estado del envío CAMBIA (tiempo
    // real). Se envía con el correo de la empresa (SMTP propio o global) y su
    // marca. No bloquea la respuesta ni la rompe si el correo falla.
    if (status && status !== prevStatus && order.ecommerceCustomer?.email) {
      this.notifyOrderStatus(user.companyId, order, status, dto).catch((e) => {
        // El fallo de correo no debe afectar la actualización, pero SÍ lo dejamos
        // en el log para poder diagnosticar (ej. un estado que no llega).
        this.logger?.warn?.(
          `notifyOrderStatus falló (pedido ${order.code}, estado ${status}): ${e?.message || e}`,
        );
      });
    }

    return this.findOrderOne(id, user);
  }

  // Envía el correo de cambio de estado al cliente de la tienda online.
  private async notifyOrderStatus(
    companyId: number,
    order: any,
    status: string,
    dto: any,
  ) {
    const STATUS_MSG: Record<string, { label: string; message: string }> = {
      PENDIENTE: {
        label: 'En preparación',
        message:
          'Estamos empacando tu pedido. Te avisaremos apenas salga hacia ti.',
      },
      ASIGNADO_TRANSPORTADORA: {
        label: 'Despachado',
        message: 'Tu pedido fue despachado y ya va en camino. 🚚',
      },
      EN_CAMINO: {
        label: 'En camino',
        message: 'Tu pedido va en camino y llegará muy pronto. 🛵',
      },
      ENTREGADO: {
        label: 'Entregado',
        message: '¡Tu pedido fue entregado! Gracias por tu compra. 🙏',
      },
      FALLIDO: {
        label: 'No entregado',
        message:
          'No pudimos entregar tu pedido. Nos comunicaremos contigo para reprogramar la entrega.',
      },
      DEVUELTO: {
        label: 'Devuelto',
        message: 'Tu pedido fue registrado como devuelto. Cualquier duda, escríbenos.',
      },
    };
    const info = STATUS_MSG[status];
    if (!info) return;

    const company: any = await this.prisma.company.findUnique({
      where: { id: companyId },
      omit: { mailPassword: false },
    });
    if (!company) return;

    // Al entregar queda pagado, así que ese correo ya no muestra "por pagar".
    const paid = order.paymentStatus === 'PAGADA' || status === 'ENTREGADO';
    const cod = order.paymentMethod === 'EFECTIVO';
    const amountToPay = cod && !paid ? order.totalAmount : null;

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

    await this.mail.sendOrderStatusUpdate({
      to: order.ecommerceCustomer.email,
      companyName: company.mailFromName || company.name || 'Tienda',
      smtp,
      orderCode: order.code,
      statusLabel: info.label,
      statusKey: status,
      message: info.message,
      brandColor: company.primaryColor,
      logo: company.logo || null,
      carrier: dto.carrier ?? order.shipment?.carrier ?? null,
      trackingNumber:
        dto.trackingNumber ?? order.shipment?.trackingNumber ?? null,
      amountToPay,
      trackUrl: company.domain
        ? `https://${company.domain}/?pedido=${encodeURIComponent(order.code)}`
        : null,
      // Reply-to = correo del negocio.
      replyTo: company.email || company.mailFromEmail || null,
      supportEmail: company.email || company.mailFromEmail || null,
      supportPhone: company.phone || null,
    });
  }

  async findOne(id: number, user: any) {
    const sale = await this.prisma.sale.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            variant: {
              include: {
                inventory: true,
              },
            },
            service: true,
          },
        },
        customer: true,
        user: true,
        local: true,
        shipment: true,
        appointment: {
          include: {
            barber: true,
            service: true,
          },
        },
      },
    });

    if (!sale) {
      throw new NotFoundException('Venta no encontrada');
    }

    // Aislamiento por local: la venta debe ser de un local accesible (para los
    // roles de sede, solo el suyo; para el dueño, cualquiera de su empresa).
    await assertLocalAccess(this.prisma, user, sale.localId);

    const items = sale.items.map((item) => {
      if (item.service) {
        return {
          ...item,
          type: 'service',
          name: item.service.name,
          duration: item.service.duration,
        };
      }

      return {
        ...item,
        type: 'product',
        name: item.variant?.inventory?.name,
        color: item.variant?.color,
        sku: item.variant?.sku,
        stock: item.variant?.stock,
        // Para que al editar los elaborados (sin control de stock) no se topen.
        trackStock: item.variant?.inventory?.trackStock,
      };
    });

    return {
      success: true,
      data: {
        ...sale,
        items,
      },
    };
  }

  async create(dto: CreateSaleDto, user: any) {
    if (!dto.items?.length) {
      throw new BadRequestException('La venta debe tener items');
    }

    if (!dto.localId || !dto.paymentMethod) {
      throw new BadRequestException('Faltan datos obligatorios');
    }

    // Cierre de periodo: no registrar ventas en fechas ya cerradas.
    await assertPeriodOpen(
      this.prisma,
      user.companyId,
      dto.saleDate || new Date(),
    );

    // Si llega un método del catálogo, su "code" define el comportamiento base
    // (enum paymentMethod) que usa toda la lógica de caja/banco/fiado.
    let paymentMethodCatalogId: number | null = null;
    // Plazo de desembolso propio de la entidad de financiación (si se eligió una
    // del catálogo con días configurados). null → se usa el de la empresa.
    let financingDaysOverride: number | null = null;
    if (dto.paymentMethodCatalogId) {
      const pm = await this.prisma.paymentMethodCatalog.findFirst({
        where: {
          id: Number(dto.paymentMethodCatalogId),
          companyId: user.companyId,
        },
      });
      if (pm) {
        paymentMethodCatalogId = pm.id;
        dto.paymentMethod = pm.code; // autoritativo: comportamiento base
        financingDaysOverride = pm.financingDays ?? null;
      }
    }

    // Venta de mostrador: si no se eligió cliente, se asigna el "Consumidor
    // Final" de la empresa (document 222222222222).
    if (!dto.customerId) {
      const consumidorFinal = await this.prisma.customer.findFirst({
        where: { companyId: user.companyId, document: '222222222222' },
        select: { id: true },
      });
      if (consumidorFinal) dto.customerId = consumidorFinal.id;
    }

    // El fiado/crédito requiere plan Impulso o superior.
    await this.assertFiadoAllowed(dto, user);

    const local = await this.prisma.local.findFirst({
      where: {
        id: dto.localId,
        companyId: user.companyId,
      },
    });

    if (!local) {
      throw new ForbiddenException('Local no pertenece a tu empresa');
    }

    // Política "abrir el día": si la empresa lo exige, no se puede vender sin
    // una caja abierta HOY (zona Colombia) en esta sede.
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: { requireCashOpen: true },
    });
    // `skipCash`: lo usa la ENTREGA de un plan separe → el dinero ya entró a
    // caja vía abonos, así que ni exige caja abierta ni registra el ingreso.
    if (company?.requireCashOpen && !(dto as any).skipCash) {
      const now = new Date();
      const col = new Date(now.getTime() - 5 * 3600 * 1000);
      const dayStart = new Date(
        Date.UTC(col.getUTCFullYear(), col.getUTCMonth(), col.getUTCDate(), 5, 0, 0),
      );
      const openToday = await this.prisma.cashRegister.findFirst({
        where: {
          localId: dto.localId,
          companyId: user.companyId,
          status: 'ABIERTA',
          openedAt: { gte: dayStart },
        },
        select: { id: true },
      });
      if (!openToday) {
        // ¿Hay una caja abierta pero de un día anterior? -> hay que cerrarla.
        const openPrev = await this.prisma.cashRegister.findFirst({
          where: {
            localId: dto.localId,
            companyId: user.companyId,
            status: 'ABIERTA',
          },
          select: { id: true },
        });
        throw new BadRequestException(
          openPrev
            ? 'El día anterior no se ha cerrado. Cierra la caja del día anterior para poder vender.'
            : 'Debes abrir el día (abrir la caja) para poder vender.',
        );
      }
    }

    const saleUser = await this.prisma.user.findFirst({
      where: {
        id: dto.userId,
        companyId: user.companyId,
      },
    });

    if (!saleUser) {
      throw new ForbiddenException('Usuario no pertenece a tu empresa');
    }

    // Configuración fiscal de la empresa (IVA).
    const fiscal = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        responsableIVA: true,
        preciosIncluyenIVA: true,
        defaultTaxRate: true,
        financingDisbursementDays: true,
      },
    });
    const includeIva = fiscal?.preciosIncluyenIVA ?? true;

    // Financiación por entidad (ADDI/Sistecrédito…): la venta es ingreso pero el
    // dinero lo gira la entidad días después (menos su comisión). Se guarda en
    // PENDIENTE_DESEMBOLSO con su fecha estimada de giro; NO entra a caja ni a
    // "dinero recibido" hasta que se registre el desembolso (módulo financing).
    const isFinancing = isFinancingMethod(dto.paymentMethod);

    // Fidelización: % de descuento que le toca a ESTA visita (según los sellos
    // actuales del cliente). El backend lo GARANTIZA como mínimo en los
    // servicios, aunque el POS no lo haya mandado, para que la recompensa nunca
    // se pierda. El Consumidor Final no acumula.
    const loyaltyPct = await this.loyaltyDiscountForSale(user.companyId, dto);

    const result = await this.prisma.$transaction(async (tx) => {
      // Plan separe (apartado): la venta se registra con paymentStatus
      // PLAN_SEPARE, NO descuenta stock ni entra a caja como venta completa. El
      // dinero entra por ABONOS (SalePayment) y el stock se descuenta al
      // ENTREGAR (completeLayaway / al saldar).
      const isPlanSepare = dto.paymentStatus === 'PLAN_SEPARE';
      let total = 0;
      let saleSubtotal = 0;
      let saleTax = 0;

      const itemsData: any[] = [];
      // Platos vendidos → para descontar sus insumos por receta (comida).
      const recipeConsumption: { inventoryId: number; quantity: number }[] = [];

      for (const item of dto.items) {
        this.validateItem(item);

        // =========================
        // PRODUCTO
        // =========================
        if (item.inventoryVariantId) {
          const variant = await tx.inventoryVariant.findFirst({
            where: {
              id: item.inventoryVariantId,
              inventory: {
                local: {
                  companyId: user.companyId,
                },
              },
            },
            include: { inventory: true },
          });

          if (!variant) {
            throw new NotFoundException('Producto no válido');
          }

          // Precio CONGELADO (plan separe) si viene priceOverride; si no, el
          // precio de venta actual del producto.
          const price =
            (item as any).priceOverride ?? variant.inventory.salePrice;
          const discount = item.discount ?? 0;

          const subtotal = this.calculateSubtotal(
            price,
            item.quantity,
            discount,
          );

          const rate = this.itemTaxRate(
            variant.inventory.taxRate,
            fiscal as any,
          );
          const { base, tax } = this.taxParts(subtotal, rate, includeIva);

          // Solo se descuenta stock si el producto controla inventario. Los
          // "elaborados" (platos de un menú) se venden sin descontar existencias.
          // En plan separe NO se descuenta aquí: se hace al ENTREGAR.
          if (!isPlanSepare && variant.inventory.trackStock !== false) {
            await this.stockService.decrement(variant.id, item.quantity, tx);
          }

          // Registrar para el descuento de insumos por receta (si tiene).
          recipeConsumption.push({
            inventoryId: variant.inventory.id,
            quantity: item.quantity,
          });

          itemsData.push({
            inventoryVariantId: variant.id,
            serviceId: null,
            quantity: item.quantity,
            price,
            discount,
            subtotal,
            taxRate: rate,
            taxAmount: tax,
          });

          total += includeIva ? subtotal : subtotal + tax;
          saleSubtotal += base;
          saleTax += tax;
        }

        // =========================
        // SERVICIO
        // =========================
        else if (item.serviceId) {
          const service = await tx.service.findFirst({
            where: {
              id: item.serviceId,
              companyId: user.companyId,
            },
            include: {
              serviceLocals: true,
            },
          });

          if (!service) {
            throw new NotFoundException('Servicio no válido');
          }

          // Precio dinámico por línea (Guarda Cascos: guardado calculado por
          // tiempo). Si viene priceOverride, se usa tal cual y NO se exige que el
          // servicio tenga precio configurado en el local. Sin override, el flujo
          // es idéntico al de siempre (los demás negocios nunca lo envían).
          let price: number;
          if ((item as any).priceOverride != null) {
            price = Number((item as any).priceOverride);
          } else {
            const serviceLocal = service.serviceLocals.find(
              (sl) => sl.localId === dto.localId,
            );

            if (!serviceLocal) {
              throw new BadRequestException(
                'Servicio no disponible en este local',
              );
            }
            price = serviceLocal.price;
          }
          // Descuento de fidelización GARANTIZADO: al menos el % que le toca a
          // la visita (aunque el POS no lo haya aplicado); nunca por debajo de
          // un descuento manual mayor.
          const loyaltyDisc =
            loyaltyPct > 0
              ? Math.round((price * item.quantity * loyaltyPct) / 100)
              : 0;
          const discount = Math.max(item.discount ?? 0, loyaltyDisc);

          const subtotal = this.calculateSubtotal(
            price,
            item.quantity,
            discount,
          );

          const rate = this.itemTaxRate(service.taxRate, fiscal as any);
          const { base, tax } = this.taxParts(subtotal, rate, includeIva);

          itemsData.push({
            inventoryVariantId: null,
            serviceId: service.id,
            quantity: item.quantity,
            price,
            discount,
            subtotal,
            taxRate: rate,
            taxAmount: tax,
          });

          total += includeIva ? subtotal : subtotal + tax;
          saleSubtotal += base;
          saleTax += tax;
        }
      }

      // Guarda la fecha y hora exactas seleccionadas (o el momento actual
      // si no se envía ninguna).
      const saleDate = dto.saleDate ? new Date(dto.saleDate) : new Date();

      const r2 = (n: number) => Math.round(n * 100) / 100;

      // Crédito por cuotas: si la venta es a crédito y se pactó un número de
      // cuotas con su frecuencia, se arma el cronograma (fechas + montos) y se
      // guardan los términos. La cuota inicial se registra como primer abono.
      const creditCount = Number((dto as any).creditInstallmentsCount) || 0;
      const useInstallments =
        dto.paymentMethod === 'CREDITO' &&
        creditCount >= 1 &&
        !!(dto as any).creditFrequency;
      const creditPlan = useInstallments
        ? buildCreditPlan({
            total,
            downPayment: Number((dto as any).creditDownPayment) || 0,
            interestPercent: Number((dto as any).creditInterestPercent) || 0,
            count: creditCount,
            frequency: (dto as any).creditFrequency as InstallmentFrequency,
            startDate: (dto as any).creditStartDate || null,
            saleDate,
          })
        : null;
      const lastDue = creditPlan
        ? creditPlan.installments[creditPlan.installments.length - 1].dueDate
        : null;

      const sale = await tx.sale.create({
        data: {
          code: `SALE-${Date.now()}`,
          totalAmount: total,
          subtotal: r2(saleSubtotal),
          taxTotal: r2(saleTax),
          paymentMethod: dto.paymentMethod,
          paymentMethodCatalogId,
          paymentStatus: isFinancing
            ? ('PENDIENTE_DESEMBOLSO' as any)
            : (dto.paymentStatus ?? 'PAGADA'),
          ...(isFinancing
            ? {
                financingExpectedAt: estimateDisbursementDate(
                  saleDate,
                  financingDaysOverride ??
                    fiscal?.financingDisbursementDays ??
                    8,
                ),
              }
            : {}),
          saleStatus: 'NUEVA',
          ...(dto.invoiceType && { invoiceType: dto.invoiceType }),
          saleDate: saleDate,
          // En crédito por cuotas, el vencimiento de la venta es la última cuota.
          dueDate: creditPlan
            ? lastDue
            : dto.dueDate
              ? new Date(dto.dueDate)
              : null,
          ...(creditPlan
            ? {
                creditFrequency: (dto as any).creditFrequency,
                creditInstallmentsCount: creditCount,
                creditInterestPercent: Number((dto as any).creditInterestPercent) || 0,
                creditInterestAmount: creditPlan.interestAmount,
                creditDownPayment: creditPlan.down,
                creditStartDate: creditPlan.startDate,
              }
            : {}),
          notes: dto.notes,
          cashReceived:
            dto.paymentMethod === 'EFECTIVO' && dto.cashReceived
              ? Number(dto.cashReceived)
              : null,
          customerId: dto.customerId,
          localId: dto.localId,
          userId: dto.userId,
          ...(dto.appointmentId ? { appointmentId: dto.appointmentId } : {}),
          items: { create: itemsData },
        },
        include: {
          items: {
            include: {
              variant: { include: { inventory: true } },
              service: true,
            },
          },
          customer: true,
          user: true,
          local: true,
        },
      });

      // Fidelización: en vez de sumar +1 aquí (que se descuadraba con el
      // "Sincronizar" y no se reversaba al anular), se RECALCULA el sello del
      // cliente desde TODAS sus ventas válidas (única fuente de verdad). Incluye
      // la venta recién creada (visible dentro de la transacción).
      await this.recomputeLoyaltyForCustomer(tx, user.companyId, dto.customerId);

      // Caja: si la venta es en efectivo y hay una caja abierta en el local, se
      // registra el ingreso automáticamente para que el arqueo cuadre.
      if (
        dto.paymentMethod === 'EFECTIVO' &&
        !(dto as any).skipCash &&
        !isPlanSepare
      ) {
        const openReg = await tx.cashRegister.findFirst({
          where: {
            localId: dto.localId,
            companyId: user.companyId,
            status: 'ABIERTA',
          },
          select: { id: true },
        });
        if (openReg) {
          await tx.cashMovement.create({
            data: {
              cashRegisterId: openReg.id,
              type: 'INGRESO',
              amount: total,
              concept: 'Venta en efectivo',
              saleId: sale.id,
              userId: dto.userId ?? user.id,
            },
          });
        }
      }

      // Cobro de una cita (agenda → POS): la cita debe ser de la empresa y no
      // estar cancelada/no asistida. Al cobrar pasa a COMPLETADA (la venta ya
      // quedó enlazada por appointmentId). Si falla, se revierte toda la venta.
      if (dto.appointmentId) {
        const appt = await tx.appointment.findFirst({
          where: { id: dto.appointmentId, companyId: user.companyId },
          select: { id: true, status: true },
        });
        if (!appt) throw new NotFoundException('Cita no encontrada');
        if (
          appt.status === AppointmentStatus.CANCELADA ||
          appt.status === AppointmentStatus.NO_ASISTIO
        ) {
          throw new BadRequestException(
            'La cita está cancelada o marcada como no asistida: no se puede cobrar.',
          );
        }
        await tx.appointment.update({
          where: { id: appt.id },
          data: { status: AppointmentStatus.COMPLETADA },
        });
      }

      // Plan separe: el pago que entrega el cliente al crear el apartado se
      // registra como PRIMER ABONO (SalePayment) y, si es efectivo, entra a la
      // caja abierta como "Abono plan separe". No se registra como "venta en
      // efectivo": eso solo ocurre al entregar, y para entonces el dinero ya
      // habrá entrado por los abonos.
      if (isPlanSepare) {
        const initial = r2(Number((dto as any).initialPayment) || 0);
        if (initial > 0) {
          const abono = Math.min(initial, total);
          await tx.salePayment.create({
            data: {
              saleId: sale.id,
              companyId: user.companyId,
              amount: abono,
              method: dto.paymentMethod,
              note: 'Abono inicial plan separe',
              paidAt: saleDate,
              createdById: dto.userId ?? user.id ?? null,
            },
          });
          if (dto.paymentMethod === 'EFECTIVO') {
            const openReg = await tx.cashRegister.findFirst({
              where: {
                localId: dto.localId,
                companyId: user.companyId,
                status: 'ABIERTA',
              },
              select: { id: true },
            });
            if (openReg) {
              await tx.cashMovement.create({
                data: {
                  cashRegisterId: openReg.id,
                  type: 'INGRESO',
                  amount: abono,
                  concept: 'Abono plan separe',
                  saleId: sale.id,
                  userId: dto.userId ?? user.id,
                },
              });
            }
          }
        }
      }

      // Crédito por cuotas: se guarda el cronograma y, si hay cuota inicial, se
      // registra como primer abono (y entra a caja si es efectivo).
      if (creditPlan) {
        await tx.saleInstallment.createMany({
          data: creditPlan.installments.map((it) => ({
            saleId: sale.id,
            companyId: user.companyId,
            number: it.number,
            dueDate: it.dueDate,
            amount: it.amount,
          })),
        });
        if (creditPlan.down > 0) {
          const downMethod: PaymentMethod =
            (dto as any).creditDownPaymentMethod || 'EFECTIVO';
          await tx.salePayment.create({
            data: {
              saleId: sale.id,
              companyId: user.companyId,
              amount: creditPlan.down,
              method: downMethod,
              note: 'Cuota inicial',
              paidAt: saleDate,
              createdById: dto.userId ?? user.id ?? null,
            },
          });
          if (downMethod === 'EFECTIVO') {
            const openReg = await tx.cashRegister.findFirst({
              where: {
                localId: dto.localId,
                companyId: user.companyId,
                status: 'ABIERTA',
              },
              select: { id: true },
            });
            if (openReg) {
              await tx.cashMovement.create({
                data: {
                  cashRegisterId: openReg.id,
                  type: 'INGRESO',
                  amount: creditPlan.down,
                  concept: 'Cuota inicial crédito',
                  saleId: sale.id,
                  userId: dto.userId ?? user.id,
                },
              });
            }
          }
        }
      }

      // Comida: descuenta los insumos de la receta de cada plato vendido
      // (no hace nada si el producto no tiene receta → no afecta otras verticales).
      await this.recipes.consume(
        tx,
        user.companyId,
        recipeConsumption,
        dto.userId ?? user.id,
      );

      await this.audit.log({
        entity: 'sale',
        entityId: sale.id,
        action: 'CREATE',
        user,
      });

      return { success: true, data: sale };
    });

    // Tras COBRAR una cita: correo de agradecimiento al cliente con botón para
    // agendar su próxima cita (best-effort, no afecta la venta).
    if (dto.appointmentId) {
      void this.sendAppointmentThankYou(dto.appointmentId, user.companyId).catch(
        () => null,
      );
    }

    // Tras crear una venta a CRÉDITO (fiado): correo al cliente con el detalle
    // completo del crédito (compra, total, recargo, cuota inicial, cronograma y
    // saldo). Best-effort y respeta el interruptor de recordatorios; nunca
    // afecta la venta. FINANCIERA no entra por aquí (usa su módulo de préstamos).
    const isCredit =
      dto?.paymentStatus === 'FIADO' || dto?.paymentMethod === 'CREDITO';
    if (isCredit && (result as any)?.data?.id) {
      void this.creditReminders
        .sendCreatedNow((result as any).data.id, user)
        .catch(() => null);
    }

    return result;
  }

  // Agradece la visita al cliente de una cita cobrada e invita a reservar de
  // nuevo. Dinámico para cualquier negocio; usa el SMTP de la empresa o el global.
  private async sendAppointmentThankYou(appointmentId: number, companyId: number) {
    const appt = await this.prisma.appointment.findFirst({
      where: { id: appointmentId, companyId },
      select: {
        service: { select: { name: true } },
        local: {
          select: {
            name: true,
            logo: true,
            nit: true,
            email: true,
            phone: true,
            address: true,
          },
        },
        customer: { select: { name: true, email: true } },
      },
    });
    if (!appt?.customer?.email) return;

    const company: any = await this.prisma.company.findUnique({
      where: { id: companyId },
      omit: { mailPassword: false },
    });
    if (!company) return;

    // Nombre visible: el del LOCAL de la cita si la empresa tiene varias sedes.
    const localCount = await this.prisma.local.count({
      where: { companyId, status: { not: 'ELIMINADO' as any } },
    });
    const brand = resolveBranding(company, appt.local, localCount > 1);
    const businessName =
      (localCount > 1 && appt.local?.name && appt.local.name) ||
      company.mailFromName ||
      company.websiteName ||
      company.name;

    const smtp = company.mailHost
      ? {
          host: company.mailHost,
          port: company.mailPort,
          user: company.mailUser,
          pass: company.mailPassword,
          fromEmail: company.mailFromEmail,
          fromName: businessName,
        }
      : undefined;
    const override: any = company.bookingConfig || {};
    const whatsappPhone = String(override.whatsapp || company.phone || '').replace(
      /\D/g,
      '',
    );
    const bookingUrl = company.slug
      ? `https://pegazo.co/booking/${company.slug}`
      : null;

    try {
      await this.mail.sendAppointmentThankYou({
        to: appt.customer.email,
        companyName: businessName,
        smtp,
        brandColor: company.primaryColor,
        logo: brand.logo || null,
        customerName: appt.customer.name || null,
        serviceName: appt.service?.name || null,
        bookingUrl,
        whatsappPhone: whatsappPhone || null,
        supportEmail: company.mailFromEmail || null,
      });
    } catch {
      /* el correo no debe afectar el cobro */
    }
  }

  async update(id: number, dto: UpdateSaleDto, user: any) {
    // El fiado/crédito requiere plan Impulso o superior.
    await this.assertFiadoAllowed(dto, user);

    const fiscal = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        responsableIVA: true,
        preciosIncluyenIVA: true,
        defaultTaxRate: true,
      },
    });
    const includeIva = fiscal?.preciosIncluyenIVA ?? true;

    return this.prisma.$transaction(async (tx) => {
      const sale = await tx.sale.findUnique({
        where: { id },
        include: {
          items: true,
        },
      });

      if (!sale) {
        throw new NotFoundException('Venta no encontrada');
      }

      // Aislamiento por local: el ADMIN solo edita ventas de SU sede; el dueño,
      // cualquiera de su empresa.
      await assertLocalAccess(this.prisma, user, sale.localId);

      const baseUpdate = {
        paymentMethod: dto.paymentMethod ?? sale.paymentMethod,
        paymentStatus: dto.paymentStatus ?? sale.paymentStatus,
        saleStatus: dto.saleStatus ?? sale.saleStatus,
        notes: dto.notes ?? sale.notes,
        customerId: dto.customerId ?? sale.customerId,
        userId: dto.userId ?? sale.userId,
        noCommission: dto.noCommission ?? sale.noCommission,
      };

      // ====================================
      // SOLO ACTUALIZAR CABECERA
      // ====================================

      if (!dto.items?.length) {
        const updated = await tx.sale.update({
          where: { id },
          data: baseUpdate,
        });

        const changes = this.audit.diff(sale, dto, [
          'paymentMethod',
          'paymentStatus',
          'saleStatus',
          'notes',
          'customerId',
          'userId',
        ]);
        await this.audit.log({
          entity: 'sale',
          entityId: id,
          action: 'UPDATE',
          user,
          changes,
        });

        return {
          success: true,
          data: updated,
        };
      }

      // ====================================
      // DEVOLVER STOCK ANTERIOR
      // ====================================

      for (const item of sale.items) {
        if (item.inventoryVariantId) {
          await this.stockService.increment(
            item.inventoryVariantId,
            item.quantity,
            tx,
          );
        }
      }

      // ====================================
      // ELIMINAR ITEMS ANTERIORES
      // ====================================

      await tx.saleItem.deleteMany({
        where: {
          saleId: id,
        },
      });

      let total = 0;
      let saleSubtotal = 0;
      let saleTax = 0;

      const itemsData: any[] = [];

      // ====================================
      // NUEVOS ITEMS
      // ====================================

      for (const item of dto.items) {
        this.validateItem(item);

        // ============================
        // SERVICIO
        // ============================

        if (item.serviceId) {
          const service = await tx.service.findFirst({
            where: {
              id: item.serviceId,
              companyId: user.companyId,
            },
            include: {
              serviceLocals: true,
            },
          });

          if (!service) {
            throw new NotFoundException('Servicio inválido');
          }

          const serviceLocal = service.serviceLocals.find(
            (sl) => sl.localId === sale.localId,
          );

          if (!serviceLocal) {
            throw new BadRequestException(
              'Servicio no disponible en este local',
            );
          }

          const price = serviceLocal.price;
          const discount = item.discount ?? 0;

          const subtotal = this.calculateSubtotal(
            price,
            item.quantity,
            discount,
          );

          const rate = this.itemTaxRate(service.taxRate, fiscal as any);
          const { base, tax } = this.taxParts(subtotal, rate, includeIva);

          itemsData.push({
            inventoryVariantId: null,
            serviceId: service.id,
            quantity: item.quantity,
            price,
            discount,
            subtotal,
            taxRate: rate,
            taxAmount: tax,
          });

          total += includeIva ? subtotal : subtotal + tax;
          saleSubtotal += base;
          saleTax += tax;
        }

        // ============================
        // PRODUCTO
        // ============================
        else if (item.inventoryVariantId) {
          const variant = await tx.inventoryVariant.findFirst({
            where: {
              id: item.inventoryVariantId,
              inventory: {
                local: {
                  companyId: user.companyId,
                },
              },
            },
            include: {
              inventory: true,
            },
          });

          if (!variant) {
            throw new NotFoundException('Producto inválido');
          }

          if (variant.stock < item.quantity) {
            throw new BadRequestException(
              `Stock insuficiente para ${variant.inventory.name}`,
            );
          }

          const price = variant.inventory.salePrice;
          const discount = item.discount ?? 0;

          const subtotal = this.calculateSubtotal(
            price,
            item.quantity,
            discount,
          );

          const rate = this.itemTaxRate(
            variant.inventory.taxRate,
            fiscal as any,
          );
          const { base, tax } = this.taxParts(subtotal, rate, includeIva);

          // Solo se descuenta stock si el producto controla inventario. Los
          // "elaborados" (platos de un menú) se venden sin descontar existencias.
          if (variant.inventory.trackStock !== false) {
            await this.stockService.decrement(variant.id, item.quantity, tx);
          }

          itemsData.push({
            inventoryVariantId: variant.id,
            serviceId: null,
            quantity: item.quantity,
            price,
            discount,
            subtotal,
            taxRate: rate,
            taxAmount: tax,
          });

          total += includeIva ? subtotal : subtotal + tax;
          saleSubtotal += base;
          saleTax += tax;
        }

        // ============================
        // INVALIDO
        // ============================
        else {
          throw new BadRequestException(
            'Debe enviar un producto o un servicio',
          );
        }
      }

      // ====================================
      // ACTUALIZAR VENTA
      // ====================================

      const r2 = (n: number) => Math.round(n * 100) / 100;
      const updatedSale = await tx.sale.update({
        where: { id },

        data: {
          ...baseUpdate,

          totalAmount: total,
          subtotal: r2(saleSubtotal),
          taxTotal: r2(saleTax),

          items: {
            create: itemsData,
          },
        },

        include: {
          items: {
            include: {
              variant: {
                include: {
                  inventory: true,
                },
              },
              service: true,
            },
          },

          customer: true,
          user: true,
          local: true,
        },
      });

      // Caja: re-sincroniza el ingreso automático tras editar. El importe o el
      // método de pago pueden haber cambiado, así que se borra el movimiento
      // anterior de esta venta y se recrea solo si quedó en EFECTIVO y hay una
      // caja abierta en su local. Así el arqueo cuadra siempre con la venta.
      // Solo el ingreso automático de la venta; los abonos de fiado se respetan.
      await tx.cashMovement.deleteMany({
        where: { saleId: id, concept: 'Venta en efectivo' },
      });
      if (updatedSale.paymentMethod === 'EFECTIVO') {
        const openReg = await tx.cashRegister.findFirst({
          where: {
            localId: updatedSale.localId,
            companyId: user.companyId,
            status: 'ABIERTA',
          },
          select: { id: true },
        });
        if (openReg) {
          await tx.cashMovement.create({
            data: {
              cashRegisterId: openReg.id,
              type: 'INGRESO',
              amount: updatedSale.totalAmount,
              concept: 'Venta en efectivo',
              saleId: id,
              userId: updatedSale.userId ?? user.id,
            },
          });
        }
      }

      // Recalcular fidelización de los clientes afectados (p.ej. si se anuló la
      // venta o se cambió el cliente): el sello se ajusta solo.
      const affected = new Set<number>();
      if (sale.customerId) affected.add(sale.customerId);
      if (updatedSale.customerId) affected.add(updatedSale.customerId);
      for (const cid of affected) {
        await this.recomputeLoyaltyForCustomer(tx, user.companyId, cid);
      }

      const changes = this.audit.diff(sale, dto, [
        'paymentMethod',
        'paymentStatus',
        'saleStatus',
        'notes',
        'customerId',
        'userId',
      ]);
      await this.audit.log({
        entity: 'sale',
        entityId: id,
        action: 'UPDATE',
        user,
        changes,
      });

      return {
        success: true,
        data: updatedSale,
      };
    });
  }

  async remove(id: number, user: any) {
    const sale = await this.prisma.sale.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!sale) throw new NotFoundException('Venta no encontrada');

    // Aislamiento por local: el ADMIN solo elimina ventas de SU sede; el dueño,
    // cualquiera de su empresa.
    await assertLocalAccess(this.prisma, user, sale.localId);

    // Restaurar stock SOLO si realmente se había descontado. Un pedido de la
    // tienda online con pago en línea SIN confirmar (EN_VALIDACION) nunca
    // descontó stock, así que eliminarlo no debe inflar el inventario.
    const stockNeverTaken =
      sale.source === 'ECOMMERCE' &&
      sale.paymentMethod === 'TRANSFERENCIA' &&
      sale.paymentStatus !== 'PAGADA';

    return this.prisma.$transaction(async (tx) => {
      if (!stockNeverTaken) {
        for (const item of sale.items) {
          if (item.inventoryVariantId) {
            await this.restoreItemStock(
              tx,
              item.inventoryVariantId,
              item.quantity,
              sale.source === 'ECOMMERCE',
            );
          }
        }
      }

      // Caja: elimina el ingreso automático de esta venta para que el arqueo
      // baje al instante (la relación es SetNull, así que sin esto quedaría un
      // movimiento huérfano sumando de más).
      await tx.cashMovement.deleteMany({ where: { saleId: id } });

      await tx.sale.delete({ where: { id } });

      // Reversa la visita de fidelización: se recalcula el sello del cliente
      // desde sus ventas restantes (la venta anulada ya no cuenta).
      await this.recomputeLoyaltyForCustomer(tx, user.companyId, sale.customerId);

      await this.audit.log({
        entity: 'sale',
        entityId: id,
        action: 'DELETE',
        user,
      });

      return {
        success: true,
        message: 'Venta eliminada y stock restaurado',
      };
    });
  }

  // Verificar validez de una venta por código
  async verifySale(code: string) {
    const sale = await this.prisma.sale.findUnique({
      where: { code },
      include: {
        items: {
          include: {
            variant: { include: { inventory: true } },
            service: true,
          },
        },
        payments: {
          select: { amount: true, method: true, paidAt: true },
          orderBy: { paidAt: 'asc' },
        },
        customer: true,
        user: { select: { name: true } },
        local: {
          include: {
            company: {
              select: {
                id: true,
                name: true,
                logo: true,
                nit: true,
                phone: true,
                email: true,
                businessName: true,
                responsableIVA: true,
              },
            },
          },
        },
      },
    });

    if (!sale) {
      throw new NotFoundException('Factura no encontrada');
    }

    // Marca del comprobante: si la empresa tiene varias sedes, usa los datos
    // del LOCAL de la venta (con caída a los de la empresa); si solo hay una,
    // los de la empresa registrada.
    const localCount = sale.local?.company?.id
      ? await this.prisma.local.count({
          where: {
            companyId: sale.local.company.id,
            status: { not: 'ELIMINADO' as any },
          },
        })
      : 0;
    const brand = resolveBranding(
      sale.local?.company,
      sale.local,
      localCount > 1,
    );

    const placeholders = ['ÚNICO', 'UNICO', 'GENERAL'];
    const items = sale.items.map((item) => {
      const color = item.variant?.color;
      return {
        name: item.variant?.inventory?.name || item.service?.name || 'ÍTEM',
        color:
          color && !placeholders.includes(color.toUpperCase()) ? color : null,
        quantity: item.quantity,
        price: item.price,
        discount: item.discount,
        subtotal: item.subtotal,
        taxRate: Number(item.taxRate) || 0,
        taxAmount: Number(item.taxAmount) || 0,
      };
    });

    const subtotal = items.reduce((a, i) => a + i.price * i.quantity, 0);
    const discount = items.reduce((a, i) => a + (i.discount || 0), 0);
    const taxTotal = Number(sale.taxTotal) || 0;
    const taxable = sale.subtotal != null ? Number(sale.subtotal) : null;

    // Plan separe (apartado): abonado y saldo pendiente para mostrarlos en la
    // página pública de validación (el QR del comprobante lleva aquí).
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const isLayaway = sale.paymentStatus === 'PLAN_SEPARE';
    const paid = r2(
      (sale.payments || []).reduce((a, p) => a + Number(p.amount), 0),
    );
    const total = Number(sale.totalAmount) || 0;

    return {
      valid: true,
      code: sale.code,
      saleDate: sale.saleDate,
      paymentMethod: sale.paymentMethod,
      paymentStatus: sale.paymentStatus,
      notes: sale.notes || null,
      subtotal,
      discount,
      // Desglose fiscal: base gravable + IVA (0 si la empresa no cobra IVA).
      taxable,
      taxTotal,
      responsableIVA: !!sale.local?.company?.responsableIVA,
      totalAmount: sale.totalAmount,
      // Plan separe: estado del apartado.
      isLayaway,
      paid,
      saldo: r2(total - paid),
      payments: (sale.payments || []).map((p) => ({
        amount: p.amount,
        method: p.method,
        paidAt: p.paidAt,
      })),
      customer: {
        name: sale.customer?.name || 'CONSUMIDOR FINAL',
        document: sale.customer?.document || null,
      },
      seller: sale.user?.name || null,
      local: {
        name: sale.local?.name || null,
        address: sale.local?.address || null,
        city: sale.local?.city || null,
        phone: sale.local?.phone || null,
      },
      company: {
        name: brand.name || sale.local?.company?.name || null,
        businessName: sale.local?.company?.businessName || null,
        logo: brand.logo || null,
        nit: brand.nit || null,
        phone: brand.phone || null,
        email: brand.email || null,
      },
      items,
    };
  }

  // Reportes por dia
  async dailySalesReport(dto: any, user: any) {
    const { date, localId } = dto;

    // Aislamiento por local: el reporte es de un local accesible.
    await assertLocalAccess(this.prisma, user, Number(localId));

    const { start, end } = getDayRange(date);

    const sales = await this.prisma.sale.findMany({
      where: {
        localId: Number(localId),
        // Los plan separe (apartados) NO cuentan hasta entregarse.
        paymentStatus: { not: 'PLAN_SEPARE' },
        saleDate: {
          gte: start,
          lte: end,
        },
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
          },
        },
      },
      orderBy: {
        saleDate: 'asc',
      },
    });

    let totalGeneral = 0;

    const usersMap: Record<string, number> = {};

    const methodsMap: Record<
      string,
      {
        total: number;
        users: Record<string, number>;
      }
    > = {};

    for (const sale of sales) {
      const amount = Number(sale.totalAmount);

      const userName = sale.user?.name || 'SIN ASESOR';

      const method = sale.paymentMethod || 'OTROS';

      totalGeneral += amount;

      usersMap[userName] = (usersMap[userName] || 0) + amount;

      if (!methodsMap[method]) {
        methodsMap[method] = {
          total: 0,
          users: {},
        };
      }

      methodsMap[method].total += amount;

      methodsMap[method].users[userName] =
        (methodsMap[method].users[userName] || 0) + amount;
    }

    const usersSorted = Object.entries(usersMap)
      .map(([name, total]) => ({
        name,
        total,
      }))
      .sort((a, b) => b.total - a.total);

    // DINERO RECIBIDO del día (base caja): lo que REALMENTE entró — ventas de
    // contado pagadas + abonos/cuotas iniciales recibidos hoy (plan separe,
    // cuota inicial de crédito y abonos de fiado), de cualquier método. Es una
    // cifra DISTINTA de "total" (facturación): aquí sí aparece la inicial de un
    // separe/crédito, y el crédito aporta solo lo abonado, no el total.
    const receivedEntries = await getReceivedEntries(this.prisma, {
      companyId: user.companyId,
      localFilter: { localId: Number(localId) },
      start,
      end,
    });
    const receivedTotal = sumReceived(receivedEntries);
    const receivedUsersMap: Record<string, number> = {};
    for (const e of receivedEntries) {
      receivedUsersMap[e.userName] =
        (receivedUsersMap[e.userName] || 0) + e.amount;
    }
    const receivedUsers = Object.entries(receivedUsersMap)
      .map(([name, total]) => ({ name, total: Math.round(total * 100) / 100 }))
      .sort((a, b) => b.total - a.total);

    return {
      success: true,
      data: {
        date,
        localId,
        total: {
          total: totalGeneral,
          users: usersSorted,
        },
        methods: methodsMap,
        // Dinero realmente recibido en el día (contado + abonos/iniciales de hoy).
        received: {
          total: receivedTotal,
          byMethod: receivedByMethodMap(receivedEntries),
          users: receivedUsers,
        },
      },
    };
  }

  // Reporte por rango de fechas
  async rangeSalesReport(dto: any, user: any) {
    const { startDate, endDate, localId, userId } = dto;

    if (!startDate || !endDate) {
      throw new BadRequestException('Fechas requeridas');
    }

    // Aislamiento por local: el reporte es de un local accesible.
    await assertLocalAccess(this.prisma, user, Number(localId));

    const { start, end } = getRangeDates(startDate, endDate);

    const sales = await this.prisma.sale.findMany({
      where: {
        localId: Number(localId),
        // Los plan separe (apartados) NO cuentan hasta entregarse.
        paymentStatus: { not: 'PLAN_SEPARE' },
        // El asesor es opcional: si no se indica, se agregan las ventas de
        // todos los vendedores del rango (reporte semanal completo).
        ...(userId ? { userId: Number(userId) } : {}),
        saleDate: {
          gte: start,
          lte: end,
        },
      },
      include: {
        // Se trae el % de comisión de cada usuario (barbero) para calcular lo
        // que gana en el rango, además de lo vendido.
        user: {
          select: {
            id: true,
            name: true,
            commissionServiceRate: true,
            commissionProductRate: true,
          },
        },
        // Ítems para separar servicios (cortes) de productos y saber qué
        // productos generan comisión (categoría con earnsCommission).
        items: {
          select: {
            subtotal: true,
            serviceId: true,
            inventoryVariantId: true,
            variant: {
              select: {
                inventory: {
                  select: { category: { select: { earnsCommission: true } } },
                },
              },
            },
          },
        },
      },
    });

    let totalGeneral = 0;

    // Estados que NO pagan comisión (ventas canceladas/anuladas/devueltas).
    const CANCELED = ['CANCELADA', 'RECHAZADA', 'DEVUELTA'];
    const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

    // Desglose por usuario: vendido + base de comisión (servicios/productos) +
    // su % y lo que gana.
    const usersMap: Record<
      number,
      {
        userId: number;
        name: string;
        total: number;
        services: number;
        products: number;
        serviceRate: number | null;
        productRate: number | null;
      }
    > = {};
    const methodsMap: Record<string, { total: number }> = {};
    const dailyMap: Record<string, number> = {};

    for (const sale of sales) {
      const amount = sale.totalAmount;
      const uid = sale.user?.id ?? 0;
      const userName = sale.user?.name || 'SIN ASESOR';
      const method = sale.paymentMethod || 'OTROS';

      totalGeneral += amount;

      if (!usersMap[uid]) {
        usersMap[uid] = {
          userId: uid,
          name: userName,
          total: 0,
          services: 0,
          products: 0,
          serviceRate:
            sale.user?.commissionServiceRate != null
              ? Number(sale.user.commissionServiceRate)
              : null,
          productRate:
            sale.user?.commissionProductRate != null
              ? Number(sale.user.commissionProductRate)
              : null,
        };
      }
      usersMap[uid].total += amount;

      // Base para comisión: solo ventas no canceladas y no marcadas "sin
      // comisión". Servicios cuentan siempre; productos solo si su categoría
      // genera comisión.
      const paysCommission =
        !CANCELED.includes(sale.saleStatus as any) && !sale.noCommission;
      if (paysCommission) {
        for (const it of sale.items) {
          const v = it.subtotal || 0;
          if (it.serviceId) {
            usersMap[uid].services += v;
          } else if (
            it.inventoryVariantId &&
            it.variant?.inventory?.category?.earnsCommission === true
          ) {
            usersMap[uid].products += v;
          }
        }
      }

      if (!methodsMap[method]) {
        methodsMap[method] = { total: 0 };
      }

      methodsMap[method].total += amount;

      const dateKey = formatLocalDate(sale.saleDate);

      dailyMap[dateKey] = (dailyMap[dateKey] || 0) + amount;
    }

    // Arma la lista de usuarios con su comisión ganada (servicios×% + productos×%)
    // ordenada de mayor a menor comisión.
    const usersList = Object.values(usersMap)
      .map((u) => {
        const sr = u.serviceRate ?? 0;
        const pr = u.productRate ?? 0;
        const serviceCommission = r2((u.services * sr) / 100);
        const productCommission = r2((u.products * pr) / 100);
        return {
          ...u,
          serviceCommission,
          productCommission,
          commission: r2(serviceCommission + productCommission),
          ratesConfigured: u.serviceRate != null || u.productRate != null,
        };
      })
      .sort((a, b) => b.commission - a.commission || b.total - a.total);

    const daily: { date: string; total: number }[] = [];

    let current = new Date(`${startDate}T00:00:00-05:00`);
    const last = new Date(`${endDate}T00:00:00-05:00`);

    while (current <= last) {
      const dateKey = formatLocalDate(current);

      daily.push({
        date: dateKey,
        total: dailyMap[dateKey] || 0,
      });

      current.setDate(current.getDate() + 1);
    }

    return {
      success: true,
      data: {
        startDate,
        endDate,
        localId,
        userId,
        total: {
          total: totalGeneral,
          // Lista por barbero/asesor con vendido, servicios, productos, su % y
          // lo que gana (comisión) en el rango.
          users: usersList,
        },
        methods: methodsMap,
        daily,
      },
    };
  }

  // Reporte general por rango de fechas (sin filtrar por usuario)
  async rangeSalesGeneralReport(dto: any, user: any) {
    const { startDate, endDate, localId } = dto;

    if (!startDate || !endDate) {
      throw new BadRequestException('Fechas requeridas');
    }

    // Aislamiento por local: el reporte es de un local accesible.
    await assertLocalAccess(this.prisma, user, Number(localId));

    const { start, end } = getRangeDates(startDate, endDate);

    const sales = await this.prisma.sale.findMany({
      where: {
        localId: Number(localId),
        // Los plan separe (apartados) NO cuentan hasta entregarse.
        paymentStatus: { not: 'PLAN_SEPARE' },
        saleDate: {
          gte: start,
          lte: end,
        },
      },
      include: {
        user: {
          select: { id: true, name: true },
        },
      },
    });

    let totalGeneral = 0;

    const usersMap: Record<string, number> = {};
    const methodsMap: Record<string, { total: number }> = {};
    const dailyMap: Record<string, number> = {};

    for (const sale of sales) {
      const amount = sale.totalAmount;
      const userName = sale.user?.name || 'SIN ASESOR';
      const method = sale.paymentMethod || 'OTROS';

      totalGeneral += amount;

      usersMap[userName] = (usersMap[userName] || 0) + amount;

      if (!methodsMap[method]) {
        methodsMap[method] = { total: 0 };
      }
      methodsMap[method].total += amount;

      const dateKey = formatLocalDate(sale.saleDate);

      dailyMap[dateKey] = (dailyMap[dateKey] || 0) + amount;
    }

    const daily: { date: string; total: number }[] = [];

    let current = new Date(`${startDate}T00:00:00-05:00`);
    const last = new Date(`${endDate}T00:00:00-05:00`);

    while (current <= last) {
      const dateKey = formatLocalDate(current);

      daily.push({
        date: dateKey,
        total: dailyMap[dateKey] || 0,
      });

      current.setDate(current.getDate() + 1);
    }

    const usersSorted = Object.entries(usersMap)
      .map(([name, total]) => ({ name, total }))
      .sort((a, b) => b.total - a.total);

    // DINERO RECIBIDO en el rango (base caja): contado + abonos/iniciales de
    // separe/crédito/fiado recibidos en el rango, cualquier método. Distinto de
    // "total" (facturación), que excluye apartados y cuenta el crédito completo.
    const receivedEntries = await getReceivedEntries(this.prisma, {
      companyId: user.companyId,
      localFilter: { localId: Number(localId) },
      start,
      end,
    });

    return {
      success: true,
      data: {
        startDate,
        endDate,
        localId,
        total: {
          total: totalGeneral,
          users: usersSorted,
        },
        methods: methodsMap,
        daily,
        received: {
          total: sumReceived(receivedEntries),
          byMethod: receivedByMethodMap(receivedEntries),
        },
      },
    };
  }

  // Reporte de desempeño por servicio
  async servicePerformanceReport(dto: any, user: any) {
    const { startDate, endDate, localId } = dto;

    if (!startDate || !endDate || !localId) {
      throw new BadRequestException('Fechas y local requeridos');
    }

    // Aislamiento por local: el reporte es de un local accesible.
    await assertLocalAccess(this.prisma, user, Number(localId));

    const { start, end } = getRangeDates(startDate, endDate);

    const sales = await this.prisma.sale.findMany({
      where: {
        localId: Number(localId),
        // Los plan separe (apartados) NO cuentan hasta entregarse.
        paymentStatus: { not: 'PLAN_SEPARE' },
        saleDate: {
          gte: start,
          lte: end,
        },
      },
      include: {
        // Se trae el % de comisión propio de cada barbero (servicios y productos).
        user: {
          select: {
            id: true,
            name: true,
            commissionServiceRate: true,
            commissionProductRate: true,
          },
        },
        items: {
          include: {
            service: true,
            variant: {
              include: {
                inventory: {
                  // Necesitamos saber si el producto genera comisión.
                  include: { category: { select: { earnsCommission: true } } },
                },
              },
            },
          },
        },
      },
    });

    const usersMap: any = {};

    let globalTotal = 0;
    const paymentTotals: Record<string, number> = {};

    for (const sale of sales) {
      const userName = sale.user?.name || 'SIN USUARIO';

      if (!usersMap[userName]) {
        usersMap[userName] = {
          userId: sale.user?.id ?? null,
          // % propio del barbero (o null si no lo tiene configurado).
          serviceRate:
            sale.user?.commissionServiceRate != null
              ? Number(sale.user.commissionServiceRate)
              : null,
          productRate:
            sale.user?.commissionProductRate != null
              ? Number(sale.user.commissionProductRate)
              : null,
          ratesConfigured:
            sale.user?.commissionServiceRate != null ||
            sale.user?.commissionProductRate != null,
          services: {},
          products: {},
          // Desglose por día (clave: YYYY-MM-DD en zona Colombia). Permite ver,
          // bajo el resumen general, cuánto hizo cada persona cada día.
          daily: {},
          totals: {
            servicesTotal: 0,
            productsTotal: 0,
            total: 0,
            // Comisión separada: cortes (se paga SEMANAL, cada sábado) y
            // productos (se paga MENSUAL, del 3 al 2). commission = suma (info).
            servicesCommission: 0,
            productsCommission: 0,
            commission: 0,
          },
        };
      }

      const svcRate = usersMap[userName].serviceRate; // % (ej. 45)
      const prodRate = usersMap[userName].productRate;

      // Día de la venta (zona Colombia) y su acumulado por día para este usuario.
      const dayKey = formatLocalDate(sale.saleDate);
      const dayBucket = (usersMap[userName].daily[dayKey] ||= {
        servicesTotal: 0,
        servicesCommission: 0,
        servicesCount: 0,
        productsTotal: 0,
        productsCommission: 0,
        productsCount: 0,
        total: 0,
      });

      for (const item of sale.items) {
        // ======================
        // SERVICIOS (comisión con el % de servicio del barbero)
        // ======================
        if (item.serviceId && item.service) {
          const name = item.service.name;

          if (!usersMap[userName].services[name]) {
            usersMap[userName].services[name] = {
              price: item.price,
              count: 0,
              total: 0,
              commission: 0,
            };
          }

          usersMap[userName].services[name].count += item.quantity;
          usersMap[userName].services[name].total += item.subtotal;

          // Venta marcada sin comisión (cortesía / mal aplicada) o sin % → 0.
          const commission =
            sale.noCommission || svcRate == null
              ? 0
              : item.subtotal * (svcRate / 100);

          usersMap[userName].services[name].commission += commission;

          usersMap[userName].totals.servicesTotal += item.subtotal;
          usersMap[userName].totals.servicesCommission += commission;
          usersMap[userName].totals.commission += commission;

          dayBucket.servicesTotal += item.subtotal;
          dayBucket.servicesCommission += commission;
          dayBucket.servicesCount += item.quantity;
          dayBucket.total += item.subtotal;
        }

        // ======================
        // PRODUCTOS (comisión con el % de producto del barbero, solo si la
        // categoría del producto genera comisión)
        // ======================
        if (item.inventoryVariantId && item.variant) {
          const name = item.variant.inventory.name;
          const earns =
            item.variant.inventory.category?.earnsCommission === true;

          if (!usersMap[userName].products[name]) {
            usersMap[userName].products[name] = {
              count: 0,
              total: 0,
              commission: 0,
              earnsCommission: earns,
            };
          }

          usersMap[userName].products[name].count += item.quantity;
          usersMap[userName].products[name].total += item.subtotal;

          const pCommission =
            sale.noCommission || prodRate == null || !earns
              ? 0
              : item.subtotal * (prodRate / 100);

          usersMap[userName].products[name].commission += pCommission;

          usersMap[userName].totals.productsTotal += item.subtotal;
          usersMap[userName].totals.productsCommission += pCommission;
          usersMap[userName].totals.commission += pCommission;

          dayBucket.productsTotal += item.subtotal;
          dayBucket.productsCommission += pCommission;
          dayBucket.productsCount += item.quantity;
          dayBucket.total += item.subtotal;
        }

        usersMap[userName].totals.total += item.subtotal;
        globalTotal += item.subtotal;

        const method = sale.paymentMethod || 'SIN_METODO';
        paymentTotals[method] = (paymentTotals[method] || 0) + item.subtotal;
      }
    }

    // Desglose por cada método de pago, omitiendo los que sean cero.
    const paymentBreakdown: Record<string, number> = {};
    for (const [method, amount] of Object.entries(paymentTotals)) {
      if (amount > 0) {
        paymentBreakdown[method] = amount;
      }
    }

    // CARGOS AL EMPLEADO: descuentos pendientes (error de membresía, préstamos,
    // productos…) que se le restan a lo que se le va a pagar. Se adjunta a cada
    // usuario del reporte su total pendiente + el detalle, y el NETO a pagar.
    const userIds = Object.values(usersMap)
      .map((u: any) => u.userId)
      .filter((id: any) => id != null);
    if (userIds.length) {
      // Descuento del periodo = pendientes + los descontados de comisión dentro
      // del rango de fechas del reporte. Así el descuento NO desaparece al
      // marcar el cargo como pagado por comisión (queda el registro) y NO se
      // repite en otros periodos.
      const charges = await this.prisma.employeeCharge.findMany({
        where: {
          companyId: user.companyId,
          userId: { in: userIds as number[] },
          OR: [
            { status: 'PENDIENTE' },
            { status: 'DESCONTADO', settledAt: { gte: start } },
          ],
        },
        orderBy: { createdAt: 'desc' },
      });
      const byUser: Record<number, any[]> = {};
      for (const c of charges) (byUser[c.userId] ||= []).push(c);
      for (const entry of Object.values(usersMap) as any[]) {
        const list = entry.userId != null ? byUser[entry.userId] || [] : [];
        const chargesTotal = list.reduce((s, c) => s + c.amount, 0);
        entry.chargesList = list;
        entry.totals.charges = chargesTotal;
        // Los cargos/descuentos se restan del pago SEMANAL (cortes). Los
        // productos se pagan aparte (mensual) y no se tocan con los cargos.
        entry.totals.netCommission =
          entry.totals.servicesCommission - chargesTotal;
      }
    }

    return {
      success: true,
      globalTotal,
      // La comisión ahora se calcula con el % propio de cada barbero (viene en
      // cada usuario del reporte: serviceRate / productRate).
      perUserRates: true,
      paymentBreakdown,
      data: usersMap,
    };
  }

  // Detalle de UN día de UNA persona (para el modal del reporte "Ventas y
  // servicios"): todas las ventas de ese usuario, en ese local, ese día, con la
  // hora, el cliente, los servicios/productos y la comisión (misma lógica que el
  // reporte, para que los números cuadren).
  async servicePerformanceDay(dto: any, user: any) {
    const { date, localId } = dto;
    const userId =
      dto.userId === null || dto.userId === undefined || dto.userId === ''
        ? null
        : Number(dto.userId);

    if (!date || !localId) {
      throw new BadRequestException('Fecha y local requeridos');
    }
    await assertLocalAccess(this.prisma, user, Number(localId));

    const { start, end } = getDayRange(date);

    const sales = await this.prisma.sale.findMany({
      where: {
        localId: Number(localId),
        paymentStatus: { not: 'PLAN_SEPARE' },
        // "SIN USUARIO" (userId null) o un barbero concreto.
        userId: userId ?? null,
        saleDate: { gte: start, lte: end },
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            commissionServiceRate: true,
            commissionProductRate: true,
          },
        },
        customer: {
          select: { id: true, name: true, document: true, phone: true },
        },
        items: {
          include: {
            service: { select: { name: true } },
            variant: {
              include: {
                inventory: {
                  select: {
                    name: true,
                    category: { select: { earnsCommission: true } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { saleDate: 'asc' },
    });

    const totals = {
      count: 0,
      total: 0,
      servicesTotal: 0,
      productsTotal: 0,
      servicesCommission: 0,
      productsCommission: 0,
    };

    const out = sales.map((sale) => {
      const svcRate =
        sale.user?.commissionServiceRate != null
          ? Number(sale.user.commissionServiceRate)
          : null;
      const prodRate =
        sale.user?.commissionProductRate != null
          ? Number(sale.user.commissionProductRate)
          : null;

      const services: any[] = [];
      const products: any[] = [];
      let saleTotal = 0;

      for (const item of sale.items) {
        if (item.serviceId && item.service) {
          const commission =
            sale.noCommission || svcRate == null
              ? 0
              : item.subtotal * (svcRate / 100);
          services.push({
            name: item.service.name,
            price: item.price,
            quantity: item.quantity,
            subtotal: item.subtotal,
            commission,
          });
          totals.servicesTotal += item.subtotal;
          totals.servicesCommission += commission;
        } else if (item.inventoryVariantId && item.variant) {
          const earns =
            item.variant.inventory.category?.earnsCommission === true;
          const commission =
            sale.noCommission || prodRate == null || !earns
              ? 0
              : item.subtotal * (prodRate / 100);
          products.push({
            name: item.variant.inventory.name,
            price: item.price,
            quantity: item.quantity,
            subtotal: item.subtotal,
            commission,
            earnsCommission: earns,
          });
          totals.productsTotal += item.subtotal;
          totals.productsCommission += commission;
        }
        saleTotal += item.subtotal;
      }

      totals.count += 1;
      totals.total += saleTotal;

      return {
        id: sale.id,
        code: sale.code,
        time: sale.saleDate,
        paymentMethod: sale.paymentMethod,
        paymentStatus: sale.paymentStatus,
        noCommission: sale.noCommission,
        total: saleTotal,
        customer: sale.customer
          ? {
              id: sale.customer.id,
              name: sale.customer.name,
              document: sale.customer.document,
              phone: sale.customer.phone,
            }
          : null,
        services,
        products,
      };
    });

    return {
      success: true,
      data: {
        date,
        localId: Number(localId),
        userId,
        userName: sales[0]?.user?.name || (userId == null ? 'SIN USUARIO' : null),
        totals,
        sales: out,
      },
    };
  }

  // ============================ CARTERA / FIADO ============================

  // Registra un abono (pago parcial) contra una venta a crédito. Si con el abono
  // se salda la venta, la marca PAGADA. Si el abono es en efectivo y hay caja
  // abierta en la sede, lo suma a la caja para que el arqueo cuadre.
  async addPayment(saleId: number, dto: any, user: any) {
    const sale = await this.prisma.sale.findUnique({
      where: { id: saleId },
      include: {
        local: { select: { companyId: true } },
        payments: { select: { amount: true } },
        // items: para poder ENTREGAR (descontar stock) si el abono salda un
        // plan separe.
        items: {
          select: {
            quantity: true,
            inventoryVariantId: true,
            variant: {
              select: {
                id: true,
                inventory: { select: { id: true, trackStock: true } },
              },
            },
          },
        },
      },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada');
    if (sale.local.companyId !== user.companyId) {
      throw new ForbiddenException('No tienes permiso');
    }
    if (['CANCELADA', 'RECHAZADA', 'DEVUELTA'].includes(sale.saleStatus as any)) {
      throw new BadRequestException('La venta no admite abonos');
    }

    const r2 = (n: number) => Math.round(n * 100) / 100;
    // En crédito por cuotas la obligación incluye el recargo (financiación).
    const interest = Number(sale.creditInterestAmount) || 0;
    const total = (Number(sale.totalAmount) || 0) + interest;
    const paid = sale.payments.reduce((a, p) => a + Number(p.amount), 0);
    const saldo = r2(total - paid);
    if (saldo <= 0) throw new BadRequestException('La venta ya está pagada');

    const amount = r2(Number(dto.amount));
    if (!amount || amount <= 0) {
      throw new BadRequestException('El abono debe ser mayor a 0');
    }
    if (amount > saldo + 0.5) {
      throw new BadRequestException(
        `El abono supera el saldo pendiente ($${saldo}).`,
      );
    }

    const method: PaymentMethod = dto.method || 'EFECTIVO';
    const paidAt = dto.paidAt ? new Date(dto.paidAt) : new Date();

    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.salePayment.create({
        data: {
          saleId,
          companyId: user.companyId,
          amount,
          method,
          note: dto.note || null,
          paidAt,
          createdById: user.id ?? null,
        },
      });

      const newPaid = r2(paid + amount);
      const settled = newPaid >= total - 0.01;
      if (settled) {
        if (sale.paymentStatus === 'PLAN_SEPARE') {
          // Al SALDAR el apartado se ENTREGA automáticamente: descuenta stock,
          // pasa a PAGADA/ENTREGADA y se mueve a Ventas realizadas (con fecha de
          // hoy, para que la comisión cuente en el periodo real de entrega). El
          // dinero ya entró por los abonos, así que no se re-registra en caja.
          await this.finalizeLayaway(tx, sale as any, user);
        } else if (sale.paymentStatus !== 'PAGADA') {
          await tx.sale.update({
            where: { id: saleId },
            data: { paymentStatus: 'PAGADA' },
          });
        }
      }

      // Caja: el efectivo del abono entra a la caja abierta de la sede.
      if (method === 'EFECTIVO') {
        const openReg = await tx.cashRegister.findFirst({
          where: {
            localId: sale.localId,
            companyId: user.companyId,
            status: 'ABIERTA',
          },
          select: { id: true },
        });
        if (openReg) {
          await tx.cashMovement.create({
            data: {
              cashRegisterId: openReg.id,
              type: 'INGRESO',
              amount,
              concept:
                sale.paymentStatus === 'PLAN_SEPARE'
                  ? 'Abono plan separe'
                  : 'Abono venta fiada',
              saleId,
              userId: user.id ?? null,
            },
          });
        }
      }

      await this.audit.log({
        entity: 'sale',
        entityId: saleId,
        action: 'UPDATE',
        user,
        changes: { abono: { before: null, after: amount } },
      });

      return {
        success: true,
        data: {
          payment,
          saldo: r2(saldo - amount),
          pagada: settled,
        },
      };
    });
  }

  // Entrega un plan separe DENTRO de una transacción: descuenta el stock de sus
  // productos, descuenta insumos por receta si tiene, lo marca PAGADA/ENTREGADA
  // y fija la fecha de venta a HOY (para que cuente como venta realizada del
  // periodo de entrega). NO toca caja: el dinero ya entró por los abonos.
  private async finalizeLayaway(
    tx: any,
    sale: any,
    user: any,
    fullyPaid = true,
  ) {
    const recipeConsumption: { inventoryId: number; quantity: number }[] = [];
    for (const it of sale.items || []) {
      if (!it.inventoryVariantId || !it.variant) continue;
      if (it.variant.inventory?.trackStock !== false) {
        // A diferencia de una venta normal, aquí NO se bloquea por stock
        // insuficiente: la entrega se dispara al saldar (o manual) y no debe
        // fallar el abono. Si queda en negativo, el dueño lo reconcilia.
        await tx.inventoryVariant.update({
          where: { id: it.variant.id },
          data: { stock: { decrement: it.quantity } },
        });
      }
      if (it.variant.inventory?.id) {
        recipeConsumption.push({
          inventoryId: it.variant.inventory.id,
          quantity: it.quantity,
        });
      }
    }
    await this.recipes.consume(tx, user.companyId, recipeConsumption, user.id);
    await tx.sale.update({
      where: { id: sale.id },
      data: {
        // Si se entregó con saldo pendiente (entrega forzada) queda como FIADO
        // para que el saldo siga cobrable en Cartera; si no, PAGADA.
        paymentStatus: fullyPaid ? 'PAGADA' : 'FIADO',
        saleStatus: 'ENTREGADA',
        saleDate: new Date(),
      },
    });
  }

  // Entrega MANUAL de un plan separe (botón "Entregar ahora"). Exige saldo 0
  // salvo que se pase force=true (entregar antes de terminar de pagar).
  async completeLayaway(saleId: number, user: any, dto: any = {}) {
    const sale = await this.prisma.sale.findUnique({
      where: { id: saleId },
      include: {
        local: { select: { companyId: true } },
        payments: { select: { amount: true } },
        items: {
          select: {
            quantity: true,
            inventoryVariantId: true,
            variant: {
              select: {
                id: true,
                inventory: { select: { id: true, trackStock: true } },
              },
            },
          },
        },
      },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada');
    if (sale.local.companyId !== user.companyId) {
      throw new ForbiddenException('No tienes permiso');
    }
    if (sale.paymentStatus !== 'PLAN_SEPARE') {
      throw new BadRequestException('La venta no es un plan separe activo');
    }
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const total = Number(sale.totalAmount) || 0;
    const paid = sale.payments.reduce((a, p) => a + Number(p.amount), 0);
    const saldo = r2(total - paid);
    if (saldo > 0.01 && !dto.force) {
      throw new BadRequestException(
        `Aún tiene saldo pendiente ($${saldo}). Abónalo o usa entrega forzada.`,
      );
    }
    const fullyPaid = saldo <= 0.01;
    const result = await this.prisma.$transaction(async (tx) => {
      await this.finalizeLayaway(tx, sale as any, user, fullyPaid);
      return { success: true };
    });
    await this.audit.log({
      entity: 'sale',
      entityId: saleId,
      action: 'UPDATE',
      user,
      changes: {
        planSepareEntregado: { before: 'PLAN_SEPARE', after: 'ENTREGADA' },
      },
    });
    return result;
  }

  // Anula un plan separe activo: lo marca ANULADO/CANCELADA. No restaura stock
  // (nunca se descontó). Los abonos ya cobrados permanecen en caja.
  async cancelLayaway(saleId: number, user: any) {
    const sale = await this.prisma.sale.findUnique({
      where: { id: saleId },
      include: { local: { select: { companyId: true } } },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada');
    if (sale.local.companyId !== user.companyId) {
      throw new ForbiddenException('No tienes permiso');
    }
    if (sale.paymentStatus !== 'PLAN_SEPARE') {
      throw new BadRequestException('La venta no es un plan separe activo');
    }
    await this.prisma.sale.update({
      where: { id: saleId },
      data: { paymentStatus: 'ANULADO', saleStatus: 'CANCELADA' },
    });
    await this.audit.log({
      entity: 'sale',
      entityId: saleId,
      action: 'UPDATE',
      user,
      changes: { planSepareAnulado: { before: 'PLAN_SEPARE', after: 'ANULADO' } },
    });
    return { success: true };
  }

  // Edita los PRODUCTOS/servicios de un plan separe ACTIVO. No toca stock (el
  // apartado no retiene inventario hasta entregarse); recomputa totales e IVA
  // igual que una venta. No permite dejar el total por debajo de lo ya abonado.
  async updateLayawayItems(saleId: number, dto: any, user: any) {
    const sale = await this.prisma.sale.findUnique({
      where: { id: saleId },
      include: {
        local: { select: { companyId: true } },
        payments: { select: { amount: true } },
      },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada');
    if (sale.local.companyId !== user.companyId) {
      throw new ForbiddenException('No tienes permiso');
    }
    if (sale.paymentStatus !== 'PLAN_SEPARE') {
      throw new BadRequestException(
        'Solo se pueden editar planes separe activos',
      );
    }
    const items = Array.isArray(dto.items) ? dto.items : [];
    if (!items.length) {
      throw new BadRequestException('Debe quedar al menos un producto');
    }

    const fiscal = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        responsableIVA: true,
        preciosIncluyenIVA: true,
        defaultTaxRate: true,
      },
    });
    const includeIva = fiscal?.preciosIncluyenIVA ?? true;
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const paid = sale.payments.reduce((a, p) => a + Number(p.amount), 0);

    return this.prisma.$transaction(async (tx) => {
      let total = 0;
      let saleSubtotal = 0;
      let saleTax = 0;
      const itemsData: any[] = [];

      for (const item of items) {
        this.validateItem(item);
        if (item.inventoryVariantId) {
          const variant = await tx.inventoryVariant.findFirst({
            where: {
              id: item.inventoryVariantId,
              inventory: { local: { companyId: user.companyId } },
            },
            include: { inventory: true },
          });
          if (!variant) throw new NotFoundException('Producto no válido');
          const price = item.priceOverride ?? variant.inventory.salePrice;
          const discount = item.discount ?? 0;
          const subtotal = this.calculateSubtotal(
            price,
            item.quantity,
            discount,
          );
          const rate = this.itemTaxRate(variant.inventory.taxRate, fiscal as any);
          const { base, tax } = this.taxParts(subtotal, rate, includeIva);
          itemsData.push({
            inventoryVariantId: variant.id,
            serviceId: null,
            quantity: item.quantity,
            price,
            discount,
            subtotal,
            taxRate: rate,
            taxAmount: tax,
          });
          total += includeIva ? subtotal : subtotal + tax;
          saleSubtotal += base;
          saleTax += tax;
        } else if (item.serviceId) {
          const service = await tx.service.findFirst({
            where: { id: item.serviceId, companyId: user.companyId },
            include: { serviceLocals: true },
          });
          if (!service) throw new NotFoundException('Servicio no válido');
          let price: number;
          if (item.priceOverride != null) {
            price = Number(item.priceOverride);
          } else {
            const serviceLocal = service.serviceLocals.find(
              (sl) => sl.localId === sale.localId,
            );
            if (!serviceLocal) {
              throw new BadRequestException(
                'Servicio no disponible en este local',
              );
            }
            price = serviceLocal.price;
          }
          const discount = item.discount ?? 0;
          const subtotal = this.calculateSubtotal(
            price,
            item.quantity,
            discount,
          );
          const rate = this.itemTaxRate(service.taxRate, fiscal as any);
          const { base, tax } = this.taxParts(subtotal, rate, includeIva);
          itemsData.push({
            inventoryVariantId: null,
            serviceId: service.id,
            quantity: item.quantity,
            price,
            discount,
            subtotal,
            taxRate: rate,
            taxAmount: tax,
          });
          total += includeIva ? subtotal : subtotal + tax;
          saleSubtotal += base;
          saleTax += tax;
        }
      }

      total = r2(total);
      if (total < paid - 0.01) {
        throw new BadRequestException(
          `El total ($${total}) no puede quedar por debajo de lo ya abonado ($${r2(
            paid,
          )}). Anula un abono o ajusta los productos.`,
        );
      }

      await tx.saleItem.deleteMany({ where: { saleId } });
      const updated = await tx.sale.update({
        where: { id: saleId },
        data: {
          totalAmount: total,
          subtotal: r2(saleSubtotal),
          taxTotal: r2(saleTax),
          items: { create: itemsData },
        },
      });

      await this.audit.log({
        entity: 'sale',
        entityId: saleId,
        action: 'UPDATE',
        user,
        changes: { planSepareItems: { before: null, after: itemsData.length } },
      });

      return { success: true, data: { id: updated.id, total } };
    });
  }

  // Lista los abonos de una venta + su saldo.
  async getPayments(saleId: number, user: any) {
    const sale = await this.prisma.sale.findUnique({
      where: { id: saleId },
      include: {
        local: { select: { companyId: true } },
        payments: {
          orderBy: { paidAt: 'desc' },
          include: { createdBy: { select: { name: true } } },
        },
        installments: {
          orderBy: { number: 'asc' },
          select: { number: true, dueDate: true, amount: true },
        },
      },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada');
    // Aislamiento por local: solo pagos de ventas de un local accesible.
    await assertLocalAccess(this.prisma, user, sale.localId);
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const interest = Number(sale.creditInterestAmount) || 0;
    const total = (Number(sale.totalAmount) || 0) + interest;
    const paid = sale.payments.reduce((a, p) => a + Number(p.amount), 0);

    // Crédito por cuotas: se devuelve el cronograma con el estado de cada cuota
    // (derivado de los abonos) para que la cartera lo muestre.
    const hasPlan = (sale.installments?.length || 0) > 0;
    const credit = hasPlan
      ? summarizeCredit({
          obligation: total,
          downPayment: Number(sale.creditDownPayment) || 0,
          totalPaid: paid,
          installments: sale.installments.map((i) => ({
            number: i.number,
            dueDate: i.dueDate,
            amount: Number(i.amount),
          })),
        })
      : null;

    return {
      success: true,
      data: {
        total,
        goodsTotal: Number(sale.totalAmount) || 0,
        interestAmount: interest,
        paid: r2(paid),
        saldo: r2(total - paid),
        dueDate: credit?.nextDueDate || sale.dueDate,
        payments: sale.payments,
        credit: credit
          ? {
              frequency: sale.creditFrequency,
              installmentsCount: sale.creditInstallmentsCount,
              interestPercent: Number(sale.creditInterestPercent) || 0,
              interestAmount: interest,
              downPayment: Number(sale.creditDownPayment) || 0,
              nextDueDate: credit.nextDueDate,
              overdueDays: credit.overdueDays,
              installments: credit.installments,
            }
          : null,
      },
    };
  }

  // Planes separe (apartados) ACTIVOS: ventas con paymentStatus=PLAN_SEPARE,
  // con su saldo, abonos e ítems. Soporta filtros (cliente, local, código,
  // rango de fechas) para poder filtrar como se quiera desde el módulo.
  async listLayaways(user: any, query: any) {
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const where: any = { paymentStatus: 'PLAN_SEPARE' };
    if (user.role !== 'SUPER_PLATFORM_ADMIN') {
      where.local = { is: { companyId: user.companyId } };
    }
    applyLocalFilter(where, user, localIds, 'sale');

    if (query.customerId) where.customerId = Number(query.customerId);
    if (query.customer) {
      where.customer = {
        is: {
          OR: [
            { name: { contains: query.customer, mode: 'insensitive' } },
            { phone: { contains: query.customer, mode: 'insensitive' } },
          ],
        },
      };
    }
    if (query.code) {
      where.code = { contains: query.code, mode: 'insensitive' };
    }
    if (query.localId && /^\d+$/.test(String(query.localId).trim())) {
      where.localId = Number(query.localId);
    }
    if (query.from || query.to) {
      where.saleDate = {};
      if (query.from) where.saleDate.gte = new Date(query.from);
      if (query.to) where.saleDate.lte = new Date(query.to);
    }

    const sales = await this.prisma.sale.findMany({
      where,
      orderBy: [{ saleDate: 'desc' }],
      include: {
        customer: {
          select: { id: true, name: true, phone: true, document: true },
        },
        local: { select: { id: true, name: true } },
        payments: {
          orderBy: { paidAt: 'desc' },
          include: { createdBy: { select: { name: true } } },
        },
        items: {
          select: {
            id: true,
            quantity: true,
            price: true,
            subtotal: true,
            discount: true,
            inventoryVariantId: true,
            serviceId: true,
            variant: {
              select: {
                color: true,
                size: true,
                inventory: { select: { name: true } },
              },
            },
            service: { select: { name: true } },
          },
        },
      },
    });

    const r2 = (n: number) => Math.round(n * 100) / 100;
    const rows = sales.map((s) => {
      const total = Number(s.totalAmount) || 0;
      const paid = s.payments.reduce((a, p) => a + Number(p.amount), 0);
      return {
        id: s.id,
        code: s.code,
        saleDate: s.saleDate,
        notes: s.notes,
        paymentMethod: s.paymentMethod,
        customer: s.customer,
        local: s.local,
        total,
        paid: r2(paid),
        saldo: r2(total - paid),
        itemsCount: s.items.length,
        items: s.items.map((it) => ({
          id: it.id,
          inventoryVariantId: it.inventoryVariantId,
          serviceId: it.serviceId,
          name: it.variant?.inventory?.name || it.service?.name || 'Ítem',
          color: it.variant?.color || null,
          size: it.variant?.size || null,
          quantity: it.quantity,
          price: it.price,
          subtotal: it.subtotal,
        })),
        payments: s.payments.map((p) => ({
          id: p.id,
          amount: p.amount,
          method: p.method,
          paidAt: p.paidAt,
          note: p.note,
          by: p.createdBy?.name || null,
        })),
      };
    });

    const totalSaldo = r2(rows.reduce((a, r) => a + r.saldo, 0));
    return {
      success: true,
      data: rows,
      summary: { active: rows.length, totalBalance: totalSaldo },
    };
  }

  // Cartera: ventas a crédito con saldo pendiente. Opcional por cliente.
  async getReceivables(user: any, query: any) {
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const where: any = { paymentStatus: 'FIADO' };
    if (user.role !== 'SUPER_PLATFORM_ADMIN') {
      where.local = { is: { companyId: user.companyId } };
    }
    applyLocalFilter(where, user, localIds, 'sale');
    // Sede activa del selector global: acota a esa sede si es accesible.
    const scoped = resolveScopedLocalId(localIds, query?.localId);
    if (scoped) where.localId = scoped;
    if (query.customerId) where.customerId = Number(query.customerId);

    const sales = await this.prisma.sale.findMany({
      where,
      orderBy: [{ dueDate: 'asc' }, { saleDate: 'asc' }],
      include: {
        customer: {
          select: {
            id: true,
            name: true,
            phone: true,
            document: true,
            email: true,
          },
        },
        payments: { select: { amount: true } },
        installments: {
          orderBy: { number: 'asc' },
          select: { number: true, dueDate: true, amount: true },
        },
      },
    });

    const r2 = (n: number) => Math.round(n * 100) / 100;
    const now = Date.now();
    const rows = sales
      .map((s) => {
        const interest = Number(s.creditInterestAmount) || 0;
        const total = (Number(s.totalAmount) || 0) + interest;
        const paid = s.payments.reduce((a, p) => a + Number(p.amount), 0);
        const hasPlan = (s.installments?.length || 0) > 0;
        // Con plan de cuotas: la mora y el "vence" salen de la próxima cuota con
        // saldo. Sin plan (fiado simple): del vencimiento único de la venta.
        let saldo = r2(total - paid);
        let dueDate: Date | null = s.dueDate;
        let overdueDays = 0;
        let installmentsCount = 0;
        let installmentsPaid = 0;
        if (hasPlan) {
          const sum = summarizeCredit({
            obligation: total,
            downPayment: Number(s.creditDownPayment) || 0,
            totalPaid: paid,
            installments: s.installments.map((i) => ({
              number: i.number,
              dueDate: i.dueDate,
              amount: Number(i.amount),
            })),
          });
          saldo = sum.saldo;
          dueDate = sum.nextDueDate || s.dueDate;
          overdueDays = sum.overdueDays;
          installmentsCount = sum.installments.length;
          installmentsPaid = sum.installments.filter(
            (i) => i.status === 'PAGADA',
          ).length;
        } else {
          const ref = s.dueDate ? new Date(s.dueDate).getTime() : null;
          const od = ref ? Math.floor((now - ref) / 86400000) : 0;
          overdueDays = od > 0 ? od : 0;
        }
        return {
          id: s.id,
          code: s.code,
          saleDate: s.saleDate,
          dueDate,
          overdueDays,
          total,
          paid: r2(paid),
          saldo,
          hasPlan,
          installmentsCount,
          installmentsPaid,
          customer: s.customer,
          // Para el botón "Recordar ahora" del módulo Créditos.
          hasEmail: !!s.customer?.email?.trim(),
          lastReminderAt: s.creditReminderSentAt,
        };
      })
      .filter((r) => r.saldo > 0.01);

    const totalSaldo = r2(rows.reduce((a, r) => a + r.saldo, 0));
    return { success: true, data: { totalSaldo, count: rows.length, rows } };
  }

  // Historial de TODOS los créditos (ventas a crédito) de la empresa, estén
  // activos (con saldo) o ya pagados. Se identifican por paymentMethod=CREDITO,
  // que se conserva aunque la venta ya se haya saldado.
  async getCreditsHistory(user: any, query: any) {
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const where: any = { paymentMethod: 'CREDITO' };
    if (user.role !== 'SUPER_PLATFORM_ADMIN') {
      where.local = { is: { companyId: user.companyId } };
    }
    applyLocalFilter(where, user, localIds, 'sale');
    const scopedCredits = resolveScopedLocalId(localIds, query?.localId);
    if (scopedCredits) where.localId = scopedCredits;
    if (query.customerId) where.customerId = Number(query.customerId);

    const sales = await this.prisma.sale.findMany({
      where,
      orderBy: [{ saleDate: 'desc' }],
      include: {
        customer: {
          select: { id: true, name: true, phone: true, document: true },
        },
        payments: { select: { amount: true } },
        installments: {
          orderBy: { number: 'asc' },
          select: { number: true, dueDate: true, amount: true },
        },
      },
    });

    const r2 = (n: number) => Math.round(n * 100) / 100;
    const now = Date.now();
    const rows = sales.map((s) => {
      const interest = Number(s.creditInterestAmount) || 0;
      const total = (Number(s.totalAmount) || 0) + interest;
      const paid = s.payments.reduce((a, p) => a + Number(p.amount), 0);
      const saldo = r2(total - paid);
      const pagada = s.paymentStatus === 'PAGADA' || saldo <= 0.01;
      const hasPlan = (s.installments?.length || 0) > 0;
      let dueDate: Date | null = s.dueDate;
      let overdueDays = 0;
      if (!pagada && hasPlan) {
        const sum = summarizeCredit({
          obligation: total,
          downPayment: Number(s.creditDownPayment) || 0,
          totalPaid: paid,
          installments: s.installments.map((i) => ({
            number: i.number,
            dueDate: i.dueDate,
            amount: Number(i.amount),
          })),
        });
        dueDate = sum.nextDueDate || s.dueDate;
        overdueDays = sum.overdueDays;
      } else if (!pagada) {
        const ref = s.dueDate ? new Date(s.dueDate).getTime() : null;
        const od = ref ? Math.floor((now - ref) / 86400000) : 0;
        overdueDays = od > 0 ? od : 0;
      }
      return {
        id: s.id,
        code: s.code,
        saleDate: s.saleDate,
        dueDate,
        overdueDays,
        total,
        paid: r2(paid),
        saldo: pagada ? 0 : saldo,
        status: pagada ? 'PAGADA' : 'FIADO',
        hasPlan,
        customer: s.customer,
      };
    });

    const pendiente = r2(
      rows.filter((r) => r.status === 'FIADO').reduce((a, r) => a + r.saldo, 0),
    );
    const cobrado = r2(rows.reduce((a, r) => a + r.paid, 0));
    return {
      success: true,
      data: { count: rows.length, pendiente, cobrado, rows },
    };
  }

  // Historial de abonos (movimientos de cartera) de la empresa. Persiste aunque
  // la venta ya esté saldada, para tener trazabilidad de lo cobrado.
  async getPaymentsHistory(user: any, query: any) {
    const limit = Math.min(Number(query.limit) || 100, 300);
    const where: any = { companyId: user.companyId };

    // Aislamiento por local: los abonos se acotan por el local de SU venta
    // (SalePayment no tiene localId propio).
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const saleWhere: any = {};
    if (query.customerId) saleWhere.customerId = Number(query.customerId);
    if (localIds !== null) {
      saleWhere.localId = localIds.length ? { in: localIds } : -1;
    }
    if (query.localId && /^\d+$/.test(String(query.localId))) {
      const req = Number(query.localId);
      saleWhere.localId = localIds === null || localIds.includes(req) ? req : -1;
    }
    if (Object.keys(saleWhere).length) where.sale = { is: saleWhere };

    const payments = await this.prisma.salePayment.findMany({
      where,
      orderBy: { paidAt: 'desc' },
      take: limit,
      include: {
        createdBy: { select: { name: true } },
        sale: {
          select: {
            id: true,
            code: true,
            customer: { select: { name: true } },
          },
        },
      },
    });

    const r2 = (n: number) => Math.round(n * 100) / 100;
    const total = r2(payments.reduce((a, p) => a + Number(p.amount), 0));
    return {
      success: true,
      data: {
        total,
        count: payments.length,
        rows: payments.map((p) => ({
          id: p.id,
          amount: Number(p.amount),
          method: p.method,
          note: p.note,
          paidAt: p.paidAt,
          saleId: p.saleId,
          code: p.sale?.code,
          customer: p.sale?.customer?.name || 'Consumidor final',
          registeredBy: p.createdBy?.name || null,
        })),
      },
    };
  }
}
