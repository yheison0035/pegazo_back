import { CompaniesService } from './companies.service';

// Config del catálogo web: número de pedidos (orderWhatsapp, solo dígitos) y
// tipografía (catalogFont, solo ids conocidos; 'system' = sin fuente). Se guardan
// en Company.bookingConfig sin pisar el resto de la config.

const user = { companyId: 7 };

const build = () => {
  let saved: any = {};
  const prisma: any = {
    company: {
      findUnique: jest.fn(async () => ({
        name: 'N',
        logo: null,
        phone: '3001',
        slug: 'n',
        type: 'COMERCIO',
        primaryColor: '#111111',
        bookingConfig: saved,
        publicPageEnabled: true,
      })),
      findFirst: jest.fn(async () => null),
      update: jest.fn(async ({ data }: any) => {
        saved = data.bookingConfig;
        return {};
      }),
    },
  };
  const svc = new CompaniesService(prisma, {} as any, {} as any);
  return { svc };
};

describe('CompaniesService - config del catálogo (pedidos + tipografía)', () => {
  it('guarda orderWhatsapp solo con dígitos y una tipografía válida', async () => {
    const { svc } = build();
    const res = await svc.updateBookingPageConfig(user, {
      orderWhatsapp: '300 123-4567',
      catalogFont: 'poppins',
    });
    expect(res.data.orderWhatsapp).toBe('3001234567');
    expect(res.data.catalogFont).toBe('poppins');
  });

  it('ignora tipografías desconocidas y "system" (queda vacío = por defecto)', async () => {
    const { svc } = build();
    const bad = await svc.updateBookingPageConfig(user, { catalogFont: 'comic' });
    expect(bad.data.catalogFont).toBe('');
    const sys = await svc.updateBookingPageConfig(user, { catalogFont: 'system' });
    expect(sys.data.catalogFont).toBe('');
  });

  it('vaciar orderWhatsapp lo borra (usará el WhatsApp de contacto)', async () => {
    const { svc } = build();
    await svc.updateBookingPageConfig(user, { orderWhatsapp: '3009998877' });
    const cleared = await svc.updateBookingPageConfig(user, { orderWhatsapp: '' });
    expect(cleared.data.orderWhatsapp).toBe('');
  });

  it('acepta las claves de tema válidas (incl. las nuevas) y descarta inválidas', async () => {
    const { svc } = build();
    const ok = await svc.updateBookingPageConfig(user, { catalogTheme: 'rose' });
    expect(ok.data.catalogTheme).toBe('rose');
    const bad = await svc.updateBookingPageConfig(user, {
      catalogTheme: 'arcoiris',
    });
    expect(bad.data.catalogTheme).toBe('');
  });
});
