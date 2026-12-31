import { InventoryService } from './inventory.service';

// Buscador del POS (Realizar Factura). Verifica que un ESCANEO exacto del
// codigo de barras devuelva el producto exacto en primer lugar, por encima de
// coincidencias por nombre.
const variant = (id: number, over: any = {}) => ({
  id,
  color: 'UNICO',
  size: null,
  sku: `SKU-${id}`,
  barcode: null,
  stock: 5,
  isActive: true,
  ...over,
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

  it('el escaneo del codigo POR COLOR devuelve el COLOR exacto primero', async () => {
    const CODE_AZUL = '2100000000204';
    // Un peluche con dos colores: cada color con su propio codigo de barras.
    const peluche = {
      name: 'PELUCHE OSO',
      description: '',
      barcode: null,
      salePrice: 25000,
      unit: 'UNIDAD',
      trackStock: true,
      available: true,
      localId: 1,
      images: [],
      variants: [
        variant(10, { color: 'ROJO', barcode: '2100000000105' }),
        variant(11, { color: 'AZUL', barcode: CODE_AZUL }),
      ],
    };
    const { svc } = build([peluche]);

    const res = await svc.search(CODE_AZUL, superAdmin);
    // Solo debe aparecer el color exacto (AZUL): NO el rojo, ni ningun otro.
    expect(res.data).toHaveLength(1);
    expect(res.data[0].id).toBe(11);
    expect((res.data[0] as any).color).toBe('AZUL');
  });

  it('el escaneo por color NO muestra los demas colores del producto', async () => {
    const CODE_ROJO = '2100000000105';
    const peluche = {
      name: 'PELUCHE OSO',
      description: '',
      barcode: null,
      salePrice: 25000,
      unit: 'UNIDAD',
      trackStock: true,
      available: true,
      localId: 1,
      images: [],
      variants: [
        variant(10, { color: 'ROJO', barcode: CODE_ROJO }),
        variant(11, { color: 'AZUL', barcode: '2100000000204' }),
      ],
    };
    const { svc } = build([peluche]);

    const res = await svc.search(CODE_ROJO, superAdmin);
    expect(res.data).toHaveLength(1);
    expect((res.data[0] as any).color).toBe('ROJO');
    // El color AZUL no debe venir en los resultados.
    expect(res.data.some((r: any) => r.color === 'AZUL')).toBe(false);
  });
});
