import { CompaniesService } from './companies.service';

// getOwnSubscription (dashboard -> Facturacion): el modulo debe quedar CONECTADO
// con el plan. Si la empresa aun no tiene precio pactado (negocio auto-registrado
// antes de su primer pago), el "valor a pagar" sale del precio del PLAN
// (PlanConfig) y el "proximo pago" es la fecha de REGISTRO (pago pendiente).

const build = (companyOverrides: any, plan = { priceOf: () => 150000, planName: () => 'Orbita' }) => {
  const prisma: any = {
    company: {
      findUnique: jest.fn(async () => companyOverrides),
    },
    companyPayment: {
      findMany: jest.fn(async () => []),
    },
  };
  const svc = new CompaniesService(prisma, {} as any, plan as any);
  return { svc, prisma };
};

const user = { companyId: 10 };

describe('CompaniesService - getOwnSubscription (conectado con el plan)', () => {
  it('negocio auto-registrado sin precio: valor = precio del plan y proximo pago = fecha de registro', async () => {
    const startDate = new Date('2026-12-15T05:00:00.000Z');
    const { svc } = build({
      name: 'Nuevo',
      status: 'ACTIVO',
      plan: 'ORBITA',
      billingMode: 'mensual',
      monthlyPrice: null, // aun no ha pagado
      startDate,
      paymentDay: null,
      paidUntil: null,
    });

    const res = await svc.getOwnSubscription(user);

    expect(res.data.monthlyPrice).toBe(150000);
    expect(res.data.plan).toBe('ORBITA');
    expect(res.data.planName).toBe('Orbita');
    // Sin paidUntil -> el proximo pago es la fecha de registro.
    expect(new Date(res.data.nextPaymentDate as any).toISOString()).toBe(
      startDate.toISOString(),
    );
  });

  it('empresa con precio pactado: respeta su monthlyPrice (no lo pisa el plan)', async () => {
    const { svc } = build({
      name: 'Gestionada',
      status: 'ACTIVO',
      plan: 'ORBITA',
      billingMode: 'mensual',
      monthlyPrice: 120000, // precio especial pactado
      startDate: new Date('2026-01-10T05:00:00.000Z'),
      paymentDay: 10,
      paidUntil: new Date('2027-01-10T00:00:00.000Z'),
    });

    const res = await svc.getOwnSubscription(user);

    expect(res.data.monthlyPrice).toBe(120000);
    // Con paidUntil, el proximo pago se alinea al dia de cobro (no es el registro).
    expect(res.data.nextPaymentDate).not.toBeNull();
  });
});
