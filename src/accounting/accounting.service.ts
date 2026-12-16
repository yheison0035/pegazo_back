import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { PUC_SIMPLIFICADO } from '@/ledger-accounts/ledger-accounts.seed';
import { getAccessibleLocalIds } from '@/common/access-locals.util';
import { isFinancingMethod } from '@/common/financing.util';

// Códigos del PUC simplificado que usa el motor de asientos.
const ACC = {
  CAJA: '1105',
  BANCOS: '1110',
  CLIENTES: '1305',
  DEP_ACUM: '1592',
  IVA: '2408',
  RETEFUENTE: '2365',
  ICA: '2412',
  INGRESOS: '4135',
  DEVOLUCIONES: '4175',
  GASTOS: '5105',
  DEP_GASTO: '5160',
  // Compras / inventario / costo (Fase 1 contabilidad, 29/10/2026)
  INVENTARIO: '1435',
  PROVEEDORES: '2205',
  COSTO_VENTAS: '6135',
};

// Método de pago (enum) → cuenta de dinero donde entra/sale.
function moneyAccountFor(method: string): string {
  if (method === 'EFECTIVO') return ACC.CAJA;
  if (method === 'CREDITO') return ACC.CLIENTES;
  // BANCOLOMBIA, TRANSFERENCIA, DATAFONO, ADDI → banco.
  return ACC.BANCOS;
}

// Medio de pago de un GASTO/pago → cuenta: efectivo=Caja, banco/datáfono=Bancos,
// a crédito = queda debiendo al proveedor (2205).
function expenseMoneyAccountFor(method?: string | null): string {
  if (!method || method === 'EFECTIVO') return ACC.CAJA;
  if (method === 'CREDITO') return ACC.PROVEEDORES;
  return ACC.BANCOS;
}

// Un gasto de tipo IMPUESTOS paga un pasivo tributario: el concepto dice cuál.
// Si no se reconoce, se trata como gasto normal (null).
export function taxLiabilityFor(concept?: string | null): string | null {
  const c = String(concept || '').toLowerCase();
  if (/\biva\b/.test(c)) return ACC.IVA;
  if (/retefuente|retenci[oó]n en la fuente|\brte\b|\brtefte\b/.test(c)) return ACC.RETEFUENTE;
  if (/\bica\b|industria y comercio|reteica/.test(c)) return ACC.ICA;
  return null;
}

@Injectable()
export class AccountingService {
  constructor(private prisma: PrismaService) {}

  // Meses enteros transcurridos entre dos fechas (para depreciación).
  private monthsElapsed(from: Date, to: Date): number {
    if (to <= from) return 0;
    let m =
      (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
      (to.getUTCMonth() - from.getUTCMonth());
    if (to.getUTCDate() < from.getUTCDate()) m -= 1;
    return Math.max(0, m);
  }

  // Depreciación acumulada de un activo hasta una fecha (línea recta).
  private accumAt(a: any, date: Date): number {
    const life = a.usefulLifeMonths || 0;
    if (!life) return 0;
    const acq = new Date(a.acquisitionDate);
    if (date <= acq) return 0;
    const cost = a.cost || 0;
    const salvage = a.salvageValue || 0;
    const depreciable = Math.max(0, cost - salvage);
    const monthly = depreciable / life;
    // Si fue dado de baja/vendido antes de la fecha, se congela ahí.
    let end = date;
    if (a.status !== 'ACTIVE' && a.disposalDate) {
      const d = new Date(a.disposalDate);
      if (d < end) end = d;
    }
    const m = Math.min(life, this.monthsElapsed(acq, end));
    return Math.min(depreciable, Math.round(monthly * m));
  }

  // Mapa código→cuenta de la empresa (siembra el PUC si aún no existe).
  private async accountsMap(companyId: number) {
    let accounts = await this.prisma.ledgerAccount.findMany({
      where: { companyId },
    });
    if (accounts.length === 0) {
      await this.prisma.ledgerAccount.createMany({
        data: PUC_SIMPLIFICADO.map((a) => ({
          companyId,
          code: a.code,
          name: a.name,
          type: a.type,
          nature: a.nature,
          isBase: true,
          active: true,
        })),
        skipDuplicates: true,
      });
      accounts = await this.prisma.ledgerAccount.findMany({
        where: { companyId },
      });
    }
    const byCode: Record<string, any> = {};
    for (const a of accounts) byCode[a.code] = a;
    return byCode;
  }

  private range(query: any) {
    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const todayStr = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
    const firstStr = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-01`;
    const startStr: string = query.startDate || firstStr;
    const endStr: string = query.endDate || todayStr;
    const [sy, sm, sd] = startStr.split('-').map(Number);
    const [ey, em, ed] = endStr.split('-').map(Number);
    return {
      startStr,
      endStr,
      start: new Date(Date.UTC(sy, sm - 1, sd)),
      end: new Date(Date.UTC(ey, em - 1, ed + 1)), // exclusivo
      startMinus1: new Date(Date.UTC(sy, sm - 1, sd - 1)),
      endInclusive: new Date(Date.UTC(ey, em - 1, ed)),
    };
  }

  // Construye los asientos (partida doble) derivados de la operación.
  // Resuelve la sede efectiva para los reportes contables: el dueño ve todas o
  // la que elija; un rol de sede queda SIEMPRE limitado a su local accesible.
  private async resolveReportLocal(
    user: any,
    query: any,
  ): Promise<number | null> {
    const accessible = await getAccessibleLocalIds(this.prisma, user);
    const req =
      query.localId && /^\d+$/.test(String(query.localId))
        ? Number(query.localId)
        : null;
    if (accessible === null) return req; // dueño/roles globales
    if (req && accessible.includes(req)) return req;
    if (accessible.length === 1) return accessible[0];
    return accessible[0] ?? -1;
  }

  private async buildEntries(companyId: number, query: any) {
    const r = this.range(query);
    // Sede seleccionada (reportes por local): acota los documentos origen. Debe
    // venir ya validada por el caller contra los locales accesibles del usuario.
    const lid =
      query.localId && /^\d+$/.test(String(query.localId))
        ? Number(query.localId)
        : null;
    const map = await this.accountsMap(companyId);
    const name = (code: string) => map[code]?.name || code;
    const line = (code: string, debit: number, credit: number) => ({
      code,
      name: name(code),
      debit: Math.round(debit),
      credit: Math.round(credit),
    });

    const [sales, salePayments, expenses, memberships, returns, assets, purchases] =
      await Promise.all([
        this.prisma.sale.findMany({
          where: {
            local: { companyId, ...(lid ? { id: lid } : {}) },
            saleDate: { gte: r.start, lt: r.end },
            // PLAN_SEPARE: apartado activo, no es ingreso contable hasta
            // entregarse (ahí pasa a PAGADA con fecha de entrega).
            paymentStatus: { notIn: ['ANULADO', 'RECHAZADA', 'PLAN_SEPARE'] as any },
          },
          select: {
            code: true,
            saleDate: true,
            totalAmount: true,
            taxTotal: true,
            paymentMethod: true,
            paymentStatus: true,
            customer: { select: { name: true } },
            // Para el costo de ventas: cantidad × costo registrado del producto
            // (solo productos con control de stock; los servicios no tienen costo).
            items: {
              select: {
                quantity: true,
                serviceId: true,
                variant: {
                  select: {
                    inventory: { select: { purchasePrice: true, trackStock: true } },
                  },
                },
              },
            },
          },
          orderBy: { saleDate: 'asc' },
        }),
        this.prisma.salePayment.findMany({
          where: {
            companyId,
            paidAt: { gte: r.start, lt: r.end },
            sale: {
              // Abonos de fiado (CREDITO) y desembolsos de financieras
              // (ADDI/FINANCIERA): ambos bajan una cuenta por cobrar.
              paymentMethod: { in: ['CREDITO', 'ADDI', 'FINANCIERA'] as any },
              ...(lid ? { localId: lid } : {}),
            },
          },
          select: {
            amount: true,
            method: true,
            paidAt: true,
            sale: {
              select: {
                code: true,
                paymentMethod: true,
                financingCommission: true,
              },
            },
          },
          orderBy: { paidAt: 'asc' },
        }),
        this.prisma.expense.findMany({
          where: {
            local: { companyId, ...(lid ? { id: lid } : {}) },
            status: { not: 'ELIMINADO' as any },
            expenseDate: { gte: r.start, lt: r.end },
          },
          select: {
            concept: true,
            amount: true,
            expenseDate: true,
            type: true,
            paymentMethod: true,
            retefuente: true,
            reteica: true,
          },
          orderBy: { expenseDate: 'asc' },
        }),
        this.prisma.membershipPayment.findMany({
          where: {
            companyId,
            status: { not: 'ELIMINADO' as any },
            paidDate: { gte: r.start, lt: r.end },
            ...(lid ? { membership: { is: { localId: lid } } } : {}),
          },
          select: { amount: true, paidDate: true },
          orderBy: { paidDate: 'asc' },
        }),
        this.prisma.return.findMany({
          where: {
            companyId,
            status: 'REGISTRADA' as any,
            createdAt: { gte: r.start, lt: r.end },
            ...(lid ? { localId: lid } : {}),
          },
          select: { code: true, total: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.asset.findMany({
          where: {
            companyId,
            usefulLifeMonths: { not: null },
            ...(lid ? { localId: lid } : {}),
          },
        }),
        // Compras RECIBIDAS: entran al inventario (base) con su IVA descontable y
        // quedan por pagar al proveedor. Se contabilizan en la fecha de recibo.
        this.prisma.purchase.findMany({
          where: {
            companyId,
            status: 'RECIBIDA' as any,
            receivedAt: { gte: r.start, lt: r.end },
            ...(lid ? { localId: lid } : {}),
          },
          select: {
            code: true,
            subtotal: true,
            taxTotal: true,
            total: true,
            receivedAt: true,
            retefuente: true,
            reteica: true,
            provider: { select: { name: true } },
          },
          orderBy: { receivedAt: 'asc' },
        }),
      ]);

    const day = (d: Date) => new Date(d).toISOString().slice(0, 10);
    const entries: any[] = [];

    // Ventas: ingreso al emitirse; el débito va a caja/banco (contado) o a
    // clientes (fiado / crédito).
    for (const s of sales) {
      const total = Math.round(s.totalAmount || 0);
      if (total <= 0) continue;
      // Financiera (ADDI/Sistecrédito…) y fiado: el débito es una cuenta por
      // cobrar; el dinero entra después (desembolso / abono), no en la venta.
      const porCobrar =
        s.paymentMethod === 'CREDITO' ||
        isFinancingMethod(s.paymentMethod) ||
        (['FIADO', 'PENDIENTE', 'PENDIENTE_DESEMBOLSO'] as any).includes(
          s.paymentStatus,
        );
      const debitAcc = porCobrar
        ? ACC.CLIENTES
        : moneyAccountFor(s.paymentMethod);
      // Desglose de IVA: el ingreso va a la base y el IVA a "IVA por pagar".
      const iva = Math.round(Number(s.taxTotal) || 0);
      const base = total - (iva > 0 ? iva : 0);
      const saleLines = [line(debitAcc, total, 0), line(ACC.INGRESOS, 0, base)];
      if (iva > 0) saleLines.push(line(ACC.IVA, 0, iva));
      entries.push({
        date: day(s.saleDate),
        type: 'VENTA',
        ref: s.code || 'Venta',
        description: `Venta ${s.code || ''}${s.customer?.name ? ' · ' + s.customer.name : ''}`.trim(),
        lines: saleLines,
      });

      // Costo de la mercancía vendida: sale del inventario al costo registrado
      // del producto (cantidad × precio de compra). Servicios y elaborados sin
      // control de stock no generan costo aquí.
      let cost = 0;
      for (const it of (s as any).items || []) {
        if (it.serviceId) continue;
        const inv = it.variant?.inventory;
        if (!inv || inv.trackStock === false) continue;
        cost += (Number(it.quantity) || 0) * (Number(inv.purchasePrice) || 0);
      }
      cost = Math.round(cost);
      if (cost > 0) {
        entries.push({
          date: day(s.saleDate),
          type: 'COSTO',
          ref: s.code || 'Venta',
          description: `Costo de venta ${s.code || ''}`.trim(),
          lines: [line(ACC.COSTO_VENTAS, cost, 0), line(ACC.INVENTARIO, 0, cost)],
        });
      }
    }

    // Compras recibidas: inventario (base) + IVA descontable (débito a 2408, que
    // neutraliza el IVA generado) contra proveedores por el total.
    for (const c of purchases) {
      const total = Math.round(Number(c.total) || 0);
      if (total <= 0) continue;
      const iva = Math.max(0, Math.min(total, Math.round(Number(c.taxTotal) || 0)));
      const base = total - iva;
      // Retenciones practicadas al proveedor: se le debe menos a él y queda por
      // pagar a la DIAN (2365 retefuente / 2412 ICA).
      const ret = Math.max(0, Math.round(Number((c as any).retefuente) || 0));
      const ica = Math.max(0, Math.round(Number((c as any).reteica) || 0));
      const lines = [line(ACC.INVENTARIO, base, 0)];
      if (iva > 0) lines.push(line(ACC.IVA, iva, 0));
      lines.push(line(ACC.PROVEEDORES, 0, Math.max(0, total - ret - ica)));
      if (ret > 0) lines.push(line(ACC.RETEFUENTE, 0, ret));
      if (ica > 0) lines.push(line(ACC.ICA, 0, ica));
      entries.push({
        date: day(c.receivedAt as Date),
        type: 'COMPRA',
        ref: c.code || 'Compra',
        description: `Compra ${c.code || ''}${c.provider?.name ? ' · ' + c.provider.name : ''}`.trim(),
        lines,
      });
    }

    // Cobros de fiado (abonos): entra dinero, baja la cartera (clientes).
    for (const p of salePayments) {
      const amt = Math.round(Number(p.amount) || 0);
      if (amt <= 0) continue;
      const financiera = isFinancingMethod((p.sale as any)?.paymentMethod);
      if (financiera) {
        // Desembolso de la financiera: entra el NETO al banco y su comisión es
        // un gasto financiero; ambos saldan la cuenta por cobrar por el BRUTO.
        const commission = Math.max(
          0,
          Math.round(Number((p.sale as any)?.financingCommission) || 0),
        );
        const gross = amt + commission;
        const lines = [line(moneyAccountFor(p.method), amt, 0)];
        if (commission > 0) lines.push(line(ACC.GASTOS, commission, 0));
        lines.push(line(ACC.CLIENTES, 0, gross));
        entries.push({
          date: day(p.paidAt),
          type: 'DESEMBOLSO',
          ref: p.sale?.code || 'Desembolso',
          description: `Desembolso financiera ${p.sale?.code || ''}`.trim(),
          lines,
        });
        continue;
      }
      entries.push({
        date: day(p.paidAt),
        type: 'COBRO',
        ref: p.sale?.code || 'Abono',
        description: `Cobro de fiado ${p.sale?.code || ''}`.trim(),
        lines: [
          line(moneyAccountFor(p.method), amt, 0),
          line(ACC.CLIENTES, 0, amt),
        ],
      });
    }

    // Gastos: salen de caja o bancos según cómo se pagaron. Los pagos a
    // proveedores por mercancía (tipo PEDIDOS, incluidas las cuentas por pagar
    // pagadas) NO son gasto: bajan lo que se le debe al proveedor (2205); el
    // costo real entra por el costo de ventas. Así no se cuenta doble.
    for (const e of expenses) {
      const amt = Math.round(e.amount || 0);
      if (amt <= 0) continue;
      const money = expenseMoneyAccountFor((e as any).paymentMethod);
      const esPagoProveedor = (e as any).type === 'PEDIDOS';
      // Pago de impuestos (tipo IMPUESTOS): no es gasto, baja el pasivo que se
      // debía (IVA 2408 / retefuente 2365 / ICA 2412 según el concepto).
      const taxAcc = (e as any).type === 'IMPUESTOS' ? taxLiabilityFor(e.concept) : null;
      const ret = Math.max(0, Math.round(Number((e as any).retefuente) || 0));
      const ica = Math.max(0, Math.round(Number((e as any).reteica) || 0));
      const debitAcc = taxAcc || (esPagoProveedor ? ACC.PROVEEDORES : ACC.GASTOS);
      const lines = [line(debitAcc, amt, 0), line(money, 0, Math.max(0, amt - ret - ica))];
      if (ret > 0) lines.push(line(ACC.RETEFUENTE, 0, ret));
      if (ica > 0) lines.push(line(ACC.ICA, 0, ica));
      entries.push({
        date: day(e.expenseDate),
        type: taxAcc ? 'PAGO_IMPUESTO' : esPagoProveedor ? 'PAGO_PROVEEDOR' : 'GASTO',
        ref: taxAcc ? 'Pago de impuesto' : esPagoProveedor ? 'Pago a proveedor' : 'Gasto',
        description: (taxAcc ? 'Pago de impuesto · ' : esPagoProveedor ? 'Pago a proveedor · ' : '') + (e.concept || 'Gasto'),
        lines,
      });
    }

    // Membresías / mensualidades: ingreso en caja.
    for (const m of memberships) {
      const amt = Math.round(m.amount || 0);
      if (amt <= 0) continue;
      entries.push({
        date: day(m.paidDate),
        type: 'MEMBRESIA',
        ref: 'Membresía',
        description: 'Pago de membresía / mensualidad',
        lines: [line(ACC.CAJA, amt, 0), line(ACC.INGRESOS, 0, amt)],
      });
    }

    // Devoluciones: baja el ingreso (devoluciones en ventas) y sale dinero.
    for (const d of returns) {
      const amt = Math.round(d.total || 0);
      if (amt <= 0) continue;
      entries.push({
        date: day(d.createdAt),
        type: 'DEVOLUCION',
        ref: d.code || 'Devolución',
        description: `Devolución ${d.code || ''}`.trim(),
        lines: [line(ACC.DEVOLUCIONES, amt, 0), line(ACC.CAJA, 0, amt)],
      });
    }

    // Depreciación del periodo: acumulada al final menos acumulada antes de
    // iniciar el rango, sumada de todos los activos.
    let dep = 0;
    for (const a of assets) {
      dep += this.accumAt(a, r.endInclusive) - this.accumAt(a, r.startMinus1);
    }
    dep = Math.round(dep);
    if (dep > 0) {
      entries.push({
        date: r.endStr,
        type: 'DEPRECIACION',
        ref: 'Depreciación',
        description: 'Depreciación de activos del periodo',
        lines: [line(ACC.DEP_GASTO, dep, 0), line(ACC.DEP_ACUM, 0, dep)],
      });
    }

    // Asientos MANUALES (los registra el contador). Son de la EMPRESA (no tienen
    // local): al filtrar por una sede concreta se omiten, porque no se pueden
    // atribuir a un local.
    const manual = lid
      ? []
      : await this.prisma.journalEntry.findMany({
          where: { companyId, date: { gte: r.start, lt: r.end } },
          include: { lines: true },
          orderBy: { date: 'asc' },
        });
    for (const m of manual) {
      entries.push({
        date: day(m.date),
        type: 'MANUAL',
        ref: m.reference || 'Asiento',
        description: m.description,
        lines: m.lines.map((l) => line(l.accountCode, l.debit, l.credit)),
      });
    }

    // Orden cronológico.
    entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return { entries, map, range: r };
  }

  // Libro diario: asientos por fecha.
  async journal(user: any, query: any = {}) {
    const { entries, range } = await this.buildEntries(user.companyId, {
      ...query,
      localId: await this.resolveReportLocal(user, query),
    });
    let totalDebit = 0;
    let totalCredit = 0;
    for (const e of entries)
      for (const l of e.lines) {
        totalDebit += l.debit;
        totalCredit += l.credit;
      }
    return {
      success: true,
      data: {
        startDate: range.startStr,
        endDate: range.endStr,
        entries,
        totals: { debit: totalDebit, credit: totalCredit },
      },
    };
  }

  // Agrega los asientos por cuenta (código → débito/crédito acumulados).
  private aggregate(entries: any[], map: Record<string, any>) {
    const acc: Record<string, any> = {};
    for (const e of entries) {
      for (const l of e.lines) {
        if (!acc[l.code]) {
          const m = map[l.code] || {};
          acc[l.code] = {
            code: l.code,
            name: l.name,
            type: m.type || null,
            nature: m.nature || 'DEBIT',
            debit: 0,
            credit: 0,
          };
        }
        acc[l.code].debit += l.debit;
        acc[l.code].credit += l.credit;
      }
    }
    return acc;
  }

  // Libro mayor: movimientos y saldo por cuenta.
  async ledger(user: any, query: any = {}) {
    const { entries, map, range } = await this.buildEntries(user.companyId, {
      ...query,
      localId: await this.resolveReportLocal(user, query),
    });
    const acc = this.aggregate(entries, map);
    const rows = Object.values(acc).map((a: any) => ({
      ...a,
      balance: a.nature === 'CREDIT' ? a.credit - a.debit : a.debit - a.credit,
    }));
    rows.sort((a: any, b: any) => (a.code < b.code ? -1 : 1));
    return {
      success: true,
      data: {
        startDate: range.startStr,
        endDate: range.endStr,
        accounts: rows,
      },
    };
  }

  // Libro auxiliar: detalle cronológico de UNA cuenta con saldo corrido.
  async auxiliary(user: any, query: any = {}) {
    const code = String(query.account || '').trim();
    if (!code)
      return { success: true, data: { account: null, movements: [], totals: { debit: 0, credit: 0 } } };
    const { entries, map, range } = await this.buildEntries(user.companyId, {
      ...query,
      localId: await this.resolveReportLocal(user, query),
    });
    const acc = map[code] || { code, name: code, nature: 'DEBIT' };
    let bal = 0;
    let debit = 0;
    let credit = 0;
    const movements: any[] = [];
    for (const e of entries) {
      for (const l of e.lines) {
        if (l.code !== code) continue;
        const delta =
          acc.nature === 'CREDIT' ? l.credit - l.debit : l.debit - l.credit;
        bal += delta;
        debit += l.debit;
        credit += l.credit;
        movements.push({
          date: e.date,
          type: e.type,
          ref: e.ref,
          description: e.description,
          debit: l.debit,
          credit: l.credit,
          balance: bal,
        });
      }
    }
    return {
      success: true,
      data: {
        startDate: range.startStr,
        endDate: range.endStr,
        account: { code, name: acc.name, nature: acc.nature },
        movements,
        totals: { debit, credit, balance: bal },
      },
    };
  }

  // Resumen de impuestos del periodo: IVA, retención en la fuente e ICA. Toma
  // el movimiento de sus cuentas (lo que se generó/pagó) para preparar la
  // declaración. Se apoya en los asientos (derivados + manuales).
  async taxSummary(user: any, query: any = {}) {
    const { entries, map, range } = await this.buildEntries(user.companyId, {
      ...query,
      localId: await this.resolveReportLocal(user, query),
    });
    const agg = this.aggregate(entries, map);
    const acc = (code: string, label: string) => {
      const a = agg[code];
      const name = map[code]?.name || label;
      const debit = a?.debit || 0;
      const credit = a?.credit || 0;
      // Cuentas de impuestos son de naturaleza crédito → saldo por pagar.
      return { code, name, debit, credit, balance: credit - debit };
    };
    // Ingresos del periodo (base para contexto de IVA/ICA).
    const incomeAgg = Object.values(agg).filter((a: any) => a.type === 'INCOME');
    const income = incomeAgg.reduce(
      (s: number, a: any) => s + (a.credit - a.debit),
      0,
    );
    return {
      success: true,
      data: {
        startDate: range.startStr,
        endDate: range.endStr,
        income,
        iva: acc(ACC.IVA, 'IVA por pagar (generado − descontable)'),
        retefuente: acc(ACC.RETEFUENTE, 'Retención en la fuente por pagar'),
        ica: acc(ACC.ICA, 'ICA por pagar'),
      },
    };
  }

  // Estados financieros: estado de resultados y flujo de caja del periodo, y
  // balance general acumulado al corte (endDate). Todo derivado de la operación.
  async financials(user: any, query: any = {}) {
    const cid = user.companyId;
    // Aislamiento por local: el dueño puede acotar los reportes a una sede
    // (?localId); un rol de sede queda forzado a su local. Los asientos manuales
    // (sin local) se omiten al acotar por sede.
    const q = { ...query, localId: await this.resolveReportLocal(user, query) };
    // Movimientos del periodo (para P&L y flujo de caja).
    const period = await this.buildEntries(cid, q);
    const pAgg = this.aggregate(period.entries, period.map);
    // Acumulado desde el inicio hasta el corte (para el balance general).
    const cum = await this.buildEntries(cid, {
      startDate: '2000-01-01',
      endDate: period.range.endStr,
      localId: q.localId,
    });
    const cAgg = this.aggregate(cum.entries, cum.map);

    const rows = (agg: Record<string, any>) => Object.values(agg);
    const byType = (agg: Record<string, any>, type: string) =>
      rows(agg)
        .filter((a: any) => a.type === type)
        .sort((a: any, b: any) => (a.code < b.code ? -1 : 1));
    // Valor "con signo" según la naturaleza esperada del grupo.
    const debitValue = (a: any) => a.debit - a.credit; // activo/gasto/costo
    const creditValue = (a: any) => a.credit - a.debit; // pasivo/patrimonio/ingreso
    const sum = (arr: any[], fn: (a: any) => number) =>
      arr.reduce((s, a) => s + fn(a), 0);

    // ---- Estado de resultados (periodo) ----
    const income = byType(pAgg, 'INCOME').map((a: any) => ({
      code: a.code,
      name: a.name,
      value: creditValue(a),
    }));
    const costs = byType(pAgg, 'COST').map((a: any) => ({
      code: a.code,
      name: a.name,
      value: debitValue(a),
    }));
    const expenses = byType(pAgg, 'EXPENSE').map((a: any) => ({
      code: a.code,
      name: a.name,
      value: debitValue(a),
    }));
    const totalIncome = sum(income, (a) => a.value);
    const totalCosts = sum(costs, (a) => a.value);
    const totalExpenses = sum(expenses, (a) => a.value);
    const grossProfit = totalIncome - totalCosts;
    const netProfit = grossProfit - totalExpenses;

    // ---- Balance general (acumulado al corte) ----
    const assets = byType(cAgg, 'ASSET').map((a: any) => ({
      code: a.code,
      name: a.name,
      value: debitValue(a),
    }));
    const liabilities = byType(cAgg, 'LIABILITY').map((a: any) => ({
      code: a.code,
      name: a.name,
      value: creditValue(a),
    }));
    const equity = byType(cAgg, 'EQUITY').map((a: any) => ({
      code: a.code,
      name: a.name,
      value: creditValue(a),
    }));
    const totalAssets = sum(assets, (a) => a.value);
    const totalLiabilities = sum(liabilities, (a) => a.value);
    const totalEquityBooked = sum(equity, (a) => a.value);
    // Resultado acumulado (utilidad/pérdida) que aún no se ha cerrado a
    // patrimonio: hace que Activo = Pasivo + Patrimonio.
    const cumIncome = sum(byType(cAgg, 'INCOME'), creditValue);
    const cumCosts = sum(byType(cAgg, 'COST'), debitValue);
    const cumExpenses = sum(byType(cAgg, 'EXPENSE'), debitValue);
    const retainedResult = cumIncome - cumCosts - cumExpenses;
    const totalEquity = totalEquityBooked + retainedResult;

    // ---- Flujo de caja (periodo): movimiento de caja + bancos ----
    const cashCodes = [ACC.CAJA, ACC.BANCOS];
    let cashIn = 0;
    let cashOut = 0;
    const cashAccounts = cashCodes.map((code) => {
      const a = pAgg[code] || { code, name: period.map[code]?.name || code, debit: 0, credit: 0 };
      cashIn += a.debit;
      cashOut += a.credit;
      return { code, name: a.name, in: a.debit, out: a.credit, net: a.debit - a.credit };
    });

    const round = (n: number) => Math.round(n);
    const mapVals = (arr: any[]) =>
      arr.map((a) => ({ ...a, value: round(a.value) })).filter((a) => a.value !== 0);

    return {
      success: true,
      data: {
        startDate: period.range.startStr,
        endDate: period.range.endStr,
        incomeStatement: {
          income: mapVals(income),
          costs: mapVals(costs),
          expenses: mapVals(expenses),
          totalIncome: round(totalIncome),
          totalCosts: round(totalCosts),
          totalExpenses: round(totalExpenses),
          grossProfit: round(grossProfit),
          netProfit: round(netProfit),
        },
        balanceSheet: {
          assets: mapVals(assets),
          liabilities: mapVals(liabilities),
          equity: mapVals(equity),
          retainedResult: round(retainedResult),
          totalAssets: round(totalAssets),
          totalLiabilities: round(totalLiabilities),
          totalEquity: round(totalEquity),
          balanced: round(totalAssets) === round(totalLiabilities + totalEquity),
        },
        cashFlow: {
          accounts: cashAccounts.map((a) => ({
            ...a,
            in: round(a.in),
            out: round(a.out),
            net: round(a.net),
          })),
          totalIn: round(cashIn),
          totalOut: round(cashOut),
          net: round(cashIn - cashOut),
        },
      },
    };
  }
}
