import { CompaniesService } from './companies.service';

// Config de la tienda: % de descuento por pago en línea y "envío incluido".
const build = () => {
  const prisma: any = {
    company: {
      update: jest.fn().mockImplementation(({ data }: any) =>
        Promise.resolve({
          storePaymentMethods: data.storePaymentMethods,
          onlinePaymentDiscountPercent: data.onlinePaymentDiscountPercent,
          storeShipping: data.storeShipping,
        }),
      ),
    },
  };
  const svc = new CompaniesService(prisma, {} as any, {} as any);
  return { svc, prisma };
};

const user = { companyId: 10 };

describe('CompaniesService · config de pagos de la tienda', () => {
  it('guarda métodos permitidos y el % de descuento acotado a [0,100]', async () => {
    const { svc, prisma } = build();
    await svc.updateStorePayments(user, {
      storePaymentMethods: ['COD', 'ONLINE', 'HACK'],
      onlinePaymentDiscountPercent: 5,
    });
    const data = prisma.company.update.mock.calls[0][0].data;
    expect(data.storePaymentMethods).toEqual(['COD', 'ONLINE']); // HACK descartado
    expect(data.onlinePaymentDiscountPercent).toBe(5);
  });

  it('acota el % fuera de rango', async () => {
    const { svc, prisma } = build();
    await svc.updateStorePayments(user, {
      storePaymentMethods: ['ONLINE'],
      onlinePaymentDiscountPercent: 150,
    });
    expect(
      prisma.company.update.mock.calls[0][0].data.onlinePaymentDiscountPercent,
    ).toBe(100);
  });

  it('si no se envía el %, NO se toca (se conserva el actual)', async () => {
    const { svc, prisma } = build();
    await svc.updateStorePayments(user, { storePaymentMethods: ['COD'] });
    const data = prisma.company.update.mock.calls[0][0].data;
    expect('onlinePaymentDiscountPercent' in data).toBe(false);
  });
});

describe('CompaniesService · envío incluido en el precio', () => {
  it('persiste shippingIncluded = true cuando se activa', async () => {
    const { svc, prisma } = build();
    await svc.updateStoreShipping(user, {
      storeShipping: {
        shipping: { enabled: true, fee: 0 },
        shippingIncluded: true,
      },
    });
    expect(
      prisma.company.update.mock.calls[0][0].data.storeShipping.shippingIncluded,
    ).toBe(true);
  });

  it('shippingIncluded = false por defecto (no activado)', async () => {
    const { svc, prisma } = build();
    await svc.updateStoreShipping(user, {
      storeShipping: { shipping: { enabled: true, fee: 0 } },
    });
    expect(
      prisma.company.update.mock.calls[0][0].data.storeShipping.shippingIncluded,
    ).toBe(false);
  });
});
