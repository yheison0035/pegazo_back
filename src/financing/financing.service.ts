import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PaymentMethod } from '@prisma/client';
import { PrismaService } from '@/prisma.service';
import { AuditService } from '@/audit/audit.service';
import { getAccessibleLocalIds } from '@/common/access-locals.util';
import { FINANCING_CODES } from '@/common/financing.util';
import { RegisterDisbursementDto } from './dto/financing.dto';

const r2 = (n: number) => Math.round(n * 100) / 100;

// Módulo de ENTIDADES DE FINANCIACIÓN (ADDI, Sistecrédito, Brilla…). Una venta
// cobrada con un método de comportamiento FINANCIERA/ADDI queda en
// PENDIENTE_DESEMBOLSO: la mercancía salió, pero el dinero lo gira la entidad
// días después menos su comisión. Aquí se listan los desembolsos pendientes y se
// registra el giro real (el neto entra como dinero recibido ese día).
@Injectable()
export class FinancingService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  // Filtro Prisma de sede según el acceso del usuario (null = sin filtro, pero
  // siempre acotado por companyId en el `where` del llamador).
  private async localFilter(user: any) {
    const ids = await getAccessibleLocalIds(this.prisma, user);
    return ids === null ? {} : { localId: { in: ids } };
  }

  // Filtro `paymentMethod` que cubre todas las entidades de financiación.
  private get financingMethods() {
    return { in: FINANCING_CODES as unknown as PaymentMethod[] };
  }

  // Lista de ventas financiadas PENDIENTES de desembolso + totales por entidad.
  async listPending(user: any) {
    const localFilter = await this.localFilter(user);
    const rows = await this.prisma.sale.findMany({
      where: {
        local: { companyId: user.companyId },
        ...localFilter,
        paymentMethod: this.financingMethods,
        paymentStatus: 'PENDIENTE_DESEMBOLSO' as any,
      },
      select: {
        id: true,
        code: true,
        totalAmount: true,
        saleDate: true,
        financingExpectedAt: true,
        paymentMethod: true,
        paymentMethodCatalog: { select: { name: true } },
        customer: { select: { name: true } },
        local: { select: { name: true } },
      },
      orderBy: [{ financingExpectedAt: 'asc' }, { saleDate: 'asc' }],
    });

    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const items = rows.map((s) => {
      const entity = s.paymentMethodCatalog?.name || s.paymentMethod;
      const expected = s.financingExpectedAt
        ? new Date(s.financingExpectedAt)
        : null;
      const daysLeft = expected
        ? Math.ceil((expected.getTime() - now) / DAY)
        : null;
      return {
        id: s.id,
        code: s.code,
        gross: Math.round(s.totalAmount || 0),
        saleDate: s.saleDate,
        expectedAt: expected,
        overdue: expected ? expected.getTime() < now : false,
        daysLeft,
        entity,
        customerName: s.customer?.name || null,
        localName: s.local?.name || null,
      };
    });

    const byEntityMap: Record<string, { entity: string; total: number; count: number }> = {};
    for (const it of items) {
      const k = it.entity || 'FINANCIERA';
      if (!byEntityMap[k]) byEntityMap[k] = { entity: k, total: 0, count: 0 };
      byEntityMap[k].total += it.gross;
      byEntityMap[k].count += 1;
    }
    const byEntity = Object.values(byEntityMap).sort((a, b) => b.total - a.total);
    const total = items.reduce((a, it) => a + it.gross, 0);

    return {
      success: true,
      data: {
        items,
        byEntity,
        total: Math.round(total),
        count: items.length,
      },
    };
  }

  // Historial de desembolsos ya registrados (ventas financiadas saldadas).
  async listHistory(user: any, query: any = {}) {
    const localFilter = await this.localFilter(user);
    const take = Math.min(Math.max(Number(query.take) || 100, 1), 300);
    const rows = await this.prisma.sale.findMany({
      where: {
        local: { companyId: user.companyId },
        ...localFilter,
        paymentMethod: this.financingMethods,
        financingDisbursedAt: { not: null },
      },
      select: {
        id: true,
        code: true,
        totalAmount: true,
        financingCommission: true,
        financingDisbursedAt: true,
        paymentMethod: true,
        paymentMethodCatalog: { select: { name: true } },
        customer: { select: { name: true } },
        payments: { select: { amount: true, method: true, note: true } },
      },
      orderBy: { financingDisbursedAt: 'desc' },
      take,
    });

    const items = rows.map((s) => {
      const gross = Math.round(s.totalAmount || 0);
      const commission = Math.round(Number(s.financingCommission) || 0);
      const net = r2(
        s.payments.reduce((a, p) => a + Number(p.amount), 0),
      );
      return {
        id: s.id,
        code: s.code,
        gross,
        commission,
        net: net || gross - commission,
        disbursedAt: s.financingDisbursedAt,
        entity: s.paymentMethodCatalog?.name || s.paymentMethod,
        customerName: s.customer?.name || null,
        method: s.payments[0]?.method || null,
        reference: s.payments[0]?.note || null,
      };
    });
    return { success: true, data: { items, count: items.length } };
  }

  // Registra el desembolso de una venta financiada: crea el abono por el NETO
  // recibido (entra a dinero recibido ese día), guarda la comisión retenida y
  // pasa la venta a PAGADA. Idempotente: si ya fue desembolsada, falla.
  async registerDisbursement(
    user: any,
    saleId: number,
    dto: RegisterDisbursementDto,
  ) {
    const sale = await this.prisma.sale.findUnique({
      where: { id: saleId },
      select: {
        id: true,
        code: true,
        totalAmount: true,
        paymentMethod: true,
        paymentStatus: true,
        financingDisbursedAt: true,
        localId: true,
        local: { select: { companyId: true } },
      },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada');
    if (sale.local.companyId !== user.companyId) {
      throw new ForbiddenException('No tienes permiso sobre esta venta');
    }
    if (!(FINANCING_CODES as readonly string[]).includes(sale.paymentMethod)) {
      throw new BadRequestException(
        'La venta no fue cobrada con una entidad de financiación',
      );
    }
    if (
      sale.financingDisbursedAt ||
      sale.paymentStatus !== 'PENDIENTE_DESEMBOLSO'
    ) {
      throw new BadRequestException('Esta venta ya fue desembolsada');
    }

    const total = r2(Number(sale.totalAmount) || 0);
    // Comisión: explícita, o derivada del neto recibido. Default 0.
    let commission: number;
    if (dto.commission != null) {
      commission = r2(Number(dto.commission));
    } else if (dto.netAmount != null) {
      commission = r2(total - Number(dto.netAmount));
    } else {
      commission = 0;
    }
    if (commission < 0 || commission > total) {
      throw new BadRequestException(
        `La comisión debe estar entre 0 y el total de la venta ($${total}).`,
      );
    }
    const net = r2(total - commission);
    const method = (dto.method || 'BANCOLOMBIA') as PaymentMethod;
    const paidAt = dto.paidAt ? new Date(dto.paidAt) : new Date();

    return this.prisma.$transaction(async (tx) => {
      await tx.salePayment.create({
        data: {
          saleId,
          companyId: user.companyId,
          amount: net,
          method,
          note: dto.reference
            ? `Desembolso financiera · ${dto.reference}`
            : 'Desembolso financiera',
          paidAt,
          createdById: user.id ?? null,
        },
      });
      const updated = await tx.sale.update({
        where: { id: saleId },
        data: {
          paymentStatus: 'PAGADA' as any,
          financingCommission: commission,
          financingDisbursedAt: paidAt,
        },
        select: { id: true, code: true },
      });
      await this.audit.log({
        entity: 'sale',
        entityId: saleId,
        action: 'UPDATE',
        user,
        changes: {
          desembolso: { before: null, after: { net, commission, method } },
        },
      });
      return {
        success: true,
        data: { sale: updated, gross: total, commission, net },
      };
    });
  }
}
