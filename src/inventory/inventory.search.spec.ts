import { InventoryService } from './inventory.service';

// Buscador del POS (Realizar Factura). Verifica que un ESCANEO exacto del
// codigo de barras devuelva el producto exacto en primer lugar, por encima de
// coincidencias por nombre.
const variant = (id: number) => ({
  id,
  color: 'UNICO',
  size: null,
  sku: `SKU-${id}`,
  stock: 5,
  isActive: true,
});

const product = (over: any) => ({
  name: 'PRODUCTO',
  description: '',
  barcode: null,
  salePrice: 1000,
  unit: 'UNIDAD',
  trackStock: true,
  available: true,
  localId: 1,
  images: [],
  variants: [variant(over.vid || 1)],
  ...over,
});

const build = (products: any[]) => {
  const prisma: any = {
    inventory: { findMany: jest.fn().mockResolvedValue(products) },
    service: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const svc = new InventoryService(
    prisma,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { svc };
};

const superAdmin = { id: 1, role: 'SUPER_ADMIN', companyId: 10 };

describe('InventoryService.search (escaneo de codigo)', () => {
  it('el escaneo exacto del codigo devuelve el producto exacto primero', async () => {
    const CODE = '2000000000057';
    const { svc } = build([
      // Competidor cuyo NOMBRE empieza por el termino (score alto por nombre).
      product({
        vid: 1,
        name: `${CODE} ALGO`,
        barcode: '9999999999999',
      }),
      // El producto cuyo codigo es EXACTAMENTE el escaneado.
      product({ vid: 2, name: 'PELUCHE OSO', barcode: CODE }),
    ]);

    const res = await svc.search(CODE, superAdmin);
    expect(res.data[0].name).toBe('PELUCHE OSO');
    expect(res.data[0].id).toBe(2); // id de la variante del producto exacto
  });

  it('encuentra el producto por su codigo de barras', async () => {
    const { svc } = build([
      product({ vid: 3, name: 'LLAVERO', barcode: '2000000000033' }),
    ]);
    const res = await svc.search('2000000000033', superAdmin);
    expect(res.data).toHaveLength(1);
    expect(res.data[0].name).toBe('LLAVERO');
  });
});
