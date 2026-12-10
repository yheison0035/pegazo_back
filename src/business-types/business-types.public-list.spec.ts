import { BusinessType } from '@prisma/client';
import { BusinessTypesService } from './business-types.service';

// La landing (lista pública de tipos) nunca ofrece el marketplace del café y
// sigue mostrando igual los tipos existentes.
describe('BusinessTypesService.publicList · marketplace del café', () => {
  const build = (rows: any[]) => {
    const prisma: any = {
      businessTypeConfig: {
        findMany: jest
          .fn()
          // ensureSeeded: no falta ninguno (no crea nada).
          .mockResolvedValueOnce(
            Object.values(BusinessType).map((type) => ({ type })),
          )
          .mockResolvedValueOnce(rows),
        createMany: jest.fn(),
      },
    };
    return { prisma, svc: new BusinessTypesService(prisma) };
  };

  it('excluye CAFE_MARKETPLACE aunque esté activo', async () => {
    const { svc } = build([
      { type: 'COMERCIO', label: 'Comercio', modules: ['sales'] },
      { type: 'BARBERIA', label: 'Barbería', modules: ['appointments'] },
      { type: 'RESTAURANTE', label: 'Restaurante', modules: ['mesas'] },
      {
        type: 'CAFE_MARKETPLACE',
        label: 'Marketplace de café',
        modules: ['cafe_marketplace'],
      },
    ]);
    const res = await svc.publicList();
    const types = res.data.map((d) => d.type);
    expect(types).not.toContain('CAFE_MARKETPLACE');
    expect(types.sort()).toEqual(['BARBERIA', 'COMERCIO', 'RESTAURANTE']);
  });

  it('los tipos existentes conservan su modo de página pública', async () => {
    const { svc } = build([
      { type: 'COMERCIO', label: 'Comercio', modules: ['sales'] },
      { type: 'BARBERIA', label: 'Barbería', modules: [] },
      { type: 'RESTAURANTE', label: 'Restaurante', modules: [] },
    ]);
    const res = await svc.publicList();
    const modo = Object.fromEntries(res.data.map((d) => [d.type, d.mode]));
    expect(modo).toEqual({
      COMERCIO: 'catalog',
      BARBERIA: 'booking',
      RESTAURANTE: 'menu',
    });
  });
});
