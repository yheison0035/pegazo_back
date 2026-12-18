import { EcommerceService } from './ecommerce.service';
import { IMAGE_ONLY_WHERE } from '@/common/media.util';

// Regla de negocio: la tienda online NO muestra productos sin fotos. A medida que
// se cargan fotos, el producto aparece. El filtro se aplica en cada consulta de
// productos de la tienda como `images: { some: IMAGE_ONLY_WHERE }` (una foto real,
// excluyendo videos). Aqui se fijan los metodos representativos y la ficha (PDP).

const website: any = { localId: 7, company: {} };

const makePrisma = () => ({
  inventory: {
    findMany: jest.fn((_args: any) => Promise.resolve([] as any[])),
    findFirst: jest.fn((_args: any) => Promise.resolve(null as any)),
    fields: { oldPrice: Symbol('oldPrice') },
  },
  category: {
    findMany: jest.fn((_args: any) => Promise.resolve([] as any[])),
  },
});

const makeSvc = () => {
  const prisma = makePrisma();
  const svc = new EcommerceService(prisma as any, {} as any) as any;
  return { svc, prisma };
};

describe('EcommerceService · tienda online solo muestra productos con fotos', () => {
  it('getNewProducts filtra por al menos una foto real', async () => {
    const { svc, prisma } = makeSvc();
    await svc.getNewProducts(10, website);
    const where = prisma.inventory.findMany.mock.calls[0][0].where;
    expect(where.images).toEqual({ some: IMAGE_ONLY_WHERE });
  });

  it('getOffers filtra por al menos una foto real', async () => {
    const { svc, prisma } = makeSvc();
    await svc.getOffers(10, website);
    const where = prisma.inventory.findMany.mock.calls[0][0].where;
    expect(where.images).toEqual({ some: IMAGE_ONLY_WHERE });
  });

  it('getFeatured filtra por al menos una foto real', async () => {
    const { svc, prisma } = makeSvc();
    await svc.getFeatured(10, website);
    const where = prisma.inventory.findMany.mock.calls[0][0].where;
    expect(where.images).toEqual({ some: IMAGE_ONLY_WHERE });
  });

  it('getProductBySlug oculta la ficha de un producto sin fotos (404)', async () => {
    const { svc, prisma } = makeSvc();
    // Sin fotos, la consulta (con el filtro) no encuentra nada -> no se muestra.
    const res = await svc.getProductBySlug('tv-sin-fotos', website);
    const where = prisma.inventory.findFirst.mock.calls[0][0].where;
    expect(where.images).toEqual({ some: IMAGE_ONLY_WHERE });
    expect(res).toEqual({ success: false, data: null });
  });
});
