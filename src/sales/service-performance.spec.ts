import { SalesService } from './sales.service';

// Reporte "Ventas y servicios" (barberías y similares): además del resumen
// general por persona, debe traer el desglose por DÍA de cada persona.
describe('SalesService · servicePerformanceReport (desglose por día)', () => {
  const OWNER = { id: 1, role: 'SUPER_ADMIN', companyId: 10, name: 'Dueño' };

  const service = (name: string, subtotal: number, qty = 1) => ({
    serviceId: 7,
    service: { name },
    inventoryVariantId: null,
    variant: null,
    price: subtotal,
    quantity: qty,
    subtotal,
  });
  const product = (name: string, subtotal: number) => ({
    serviceId: null,
    service: null,
    inventoryVariantId: 3,
    variant: { inventory: { name, category: { earnsCommission: true } } },
    price: subtotal,
    quantity: 1,
    subtotal,
  });
  const sale = (dayISO: string, items: any[]) => ({
    user: { id: 50, name: 'CARLOS BARBERO', commissionServiceRate: 45, commissionProductRate: 10 },
    saleDate: new Date(`${dayISO}T10:00:00.000-05:00`),
    paymentMethod: 'EFECTIVO',
    noCommission: false,
    items,
  });

  const build = (sales: any[]) => {
    const prisma: any = {
      local: { findFirst: jest.fn().mockResolvedValue({ id: 99 }) },
      sale: { findMany: jest.fn().mockResolvedValue(sales) },
      employeeCharge: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const svc = new SalesService(prisma, {} as any, {} as any, {} as any, {} as any, {} as any);
    return { svc, prisma };
  };

  it('agrupa por día: cada persona muestra lo que hizo cada día, y los días suman al total general', async () => {
    const { svc } = build([
      sale('2026-11-24', [service('Corte', 20000)]),
      sale('2026-11-24', [service('Corte + barba', 30000), product('Cera', 15000)]),
      sale('2026-11-25', [service('Corte', 20000)]),
    ]);
    const r = await svc.servicePerformanceReport(
      { startDate: '2026-11-24', endDate: '2026-11-25', localId: 99 },
      OWNER,
    );
    const u = r.data['CARLOS BARBERO'];
    expect(u).toBeTruthy();
    const days = Object.keys(u.daily).sort();
    expect(days).toEqual(['2026-11-24', '2026-11-25']);

    // Día 24: 2 servicios (50.000) + 1 producto (15.000).
    const d24 = u.daily['2026-11-24'];
    expect(d24.servicesTotal).toBe(50000);
    expect(d24.servicesCommission).toBe(22500); // 45% de 50.000
    expect(d24.servicesCount).toBe(2);
    expect(d24.productsTotal).toBe(15000);
    expect(d24.productsCommission).toBe(1500); // 10% de 15.000
    expect(d24.total).toBe(65000);

    // Día 25: 1 servicio (20.000).
    const d25 = u.daily['2026-11-25'];
    expect(d25.servicesTotal).toBe(20000);
    expect(d25.servicesCommission).toBe(9000);
    expect(d25.total).toBe(20000);

    // Coherencia: la suma de los días == totales generales del usuario.
    const sum = (k: string) => days.reduce((a, d) => a + u.daily[d][k], 0);
    expect(sum('servicesTotal')).toBe(u.totals.servicesTotal);
    expect(sum('productsTotal')).toBe(u.totals.productsTotal);
    expect(sum('servicesCommission')).toBe(u.totals.servicesCommission);
    expect(sum('total')).toBe(u.totals.total);
    expect(r.globalTotal).toBe(85000);
  });

  it('una venta sin comisión no suma comisión en el día pero sí la venta', async () => {
    const { svc } = build([{ ...sale('2026-11-24', [service('Corte', 20000)]), noCommission: true }]);
    const r = await svc.servicePerformanceReport(
      { startDate: '2026-11-24', endDate: '2026-11-24', localId: 99 },
      OWNER,
    );
    const d = r.data['CARLOS BARBERO'].daily['2026-11-24'];
    expect(d.servicesTotal).toBe(20000);
    expect(d.servicesCommission).toBe(0);
  });
});
