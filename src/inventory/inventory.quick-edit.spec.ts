import {
  ForbiddenException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { InventoryService } from './inventory.service';

// Edición rápida (doble clic en la tabla): precio físico, precio online, precio
// anterior, categoría y marca. Solo escribe los campos presentes; valida que la
// categoría/marca sean de la empresa; audita.
const build = (
  product: any = {
    id: 1,
    salePrice: 1000,
    onlinePrice: null,
    oldPrice: null,
    categoryId: null,
    brandId: null,
    barcode: null,
  },
) => {
  const prisma: any = {
    inventory: {
      findFirst: jest.fn().mockResolvedValue(product),
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 1, barcode: null, variants: [] }),
      update: jest.fn().mockResolvedValue({ id: 1 }),
    },
    inventoryVariant: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
    },
    category: { findFirst: jest.fn().mockResolvedValue({ id: 5 }) },
    brand: { findFirst: jest.fn().mockResolvedValue({ id: 8 }) },
  };
  const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
  const svc = new InventoryService(
    prisma,
    {} as any,
    {} as any,
    audit,
    {} as any,
    {} as any,
  );
  return { svc, prisma, audit };
};

const admin = { id: 7, role: 'ADMIN', companyId: 10 };

describe('InventoryService.quickEdit', () => {
  it('actualiza solo los campos presentes (precio físico y online)', async () => {
    const { svc, prisma } = build();
    await svc.quickEdit(1, { salePrice: '1500', onlinePrice: '1300' }, admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: { salePrice: 1500, onlinePrice: 1300 },
      }),
    );
  });

  it('precio online / anterior vacío → null (usa el físico / sin tachado)', async () => {
    const { svc, prisma } = build();
    await svc.quickEdit(1, { onlinePrice: '', oldPrice: '' }, admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { onlinePrice: null, oldPrice: null } }),
    );
  });

  it('precio físico vacío es inválido (es obligatorio)', async () => {
    const { svc } = build();
    await expect(
      svc.quickEdit(1, { salePrice: '' }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza precios negativos', async () => {
    const { svc } = build();
    await expect(
      svc.quickEdit(1, { salePrice: '-5' }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('valida que la categoría sea de la empresa', async () => {
    const { svc, prisma } = build();
    prisma.category.findFirst.mockResolvedValueOnce(null);
    await expect(
      svc.quickEdit(1, { categoryId: 999 }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('categoría/marca se pueden limpiar (null)', async () => {
    const { svc, prisma } = build();
    await svc.quickEdit(1, { categoryId: null, brandId: '' }, admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { categoryId: null, brandId: null } }),
    );
  });

  it('genera/guarda SOLO el barcode (no toca stock, variantes ni online)', async () => {
    const { svc, prisma } = build();
    // 1ra llamada: busca el producto; 2da: chequeo de unicidad (sin duplicado).
    prisma.inventory.findFirst
      .mockResolvedValueOnce({
        id: 1,
        salePrice: 1000,
        onlinePrice: null,
        oldPrice: null,
        categoryId: null,
        brandId: null,
        barcode: null,
      })
      .mockResolvedValueOnce(null);
    await svc.quickEdit(1, { barcode: '2000000000057' }, admin);
    // data contiene EXCLUSIVAMENTE barcode: nada de stock/variants/onlineStock.
    expect(prisma.inventory.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: { barcode: '2000000000057' },
      }),
    );
  });

  it('barcode vacío lo limpia (null) y no revisa unicidad', async () => {
    const { svc, prisma } = build();
    await svc.quickEdit(1, { barcode: '  ' }, admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { barcode: null } }),
    );
    // Solo la búsqueda del producto; sin segunda consulta de unicidad.
    expect(prisma.inventory.findFirst).toHaveBeenCalledTimes(1);
  });

  it('rechaza un barcode que ya tiene otro producto', async () => {
    const { svc, prisma } = build();
    prisma.inventory.findFirst
      .mockResolvedValueOnce({ id: 1, barcode: null })
      .mockResolvedValueOnce({ id: 2 });
    await expect(
      svc.quickEdit(1, { barcode: '2000000000057' }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.inventory.update).not.toHaveBeenCalled();
  });

  const productLookup = {
    id: 1,
    salePrice: 1000,
    onlinePrice: null,
    oldPrice: null,
    categoryId: null,
    brandId: null,
    barcode: null,
  };

  it('guarda códigos de barras POR VARIANTE (color) solo de variantes propias', async () => {
    const { svc, prisma } = build();
    prisma.inventory.findFirst.mockReset();
    prisma.inventory.findFirst
      .mockResolvedValueOnce(productLookup) // búsqueda del producto
      .mockResolvedValue(null); // chequeos de duplicado contra productos
    prisma.inventoryVariant.findMany.mockResolvedValueOnce([
      { id: 10, barcode: null, color: 'ROJO' },
      { id: 11, barcode: null, color: 'AZUL' },
    ]);
    prisma.inventoryVariant.findFirst.mockResolvedValue(null);

    await svc.quickEdit(
      1,
      {
        variantBarcodes: [
          { variantId: 10, barcode: '2100000000105' },
          { variantId: 11, barcode: '2100000000204' },
          { variantId: 999, barcode: 'AJENA' }, // variante ajena: se ignora
        ],
      },
      admin,
    );

    expect(prisma.inventoryVariant.update).toHaveBeenCalledTimes(2);
    expect(prisma.inventoryVariant.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 10 },
        data: { barcode: '2100000000105' },
      }),
    );
    expect(prisma.inventoryVariant.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 11 },
        data: { barcode: '2100000000204' },
      }),
    );
    // No toca el producto: no se enviaron datos a nivel de producto.
    expect(prisma.inventory.update).not.toHaveBeenCalled();
  });

  it('rechaza un código de barras de variante que ya existe', async () => {
    const { svc, prisma } = build();
    prisma.inventory.findFirst.mockReset();
    prisma.inventory.findFirst
      .mockResolvedValueOnce(productLookup)
      .mockResolvedValue(null);
    prisma.inventoryVariant.findMany.mockResolvedValueOnce([
      { id: 10, barcode: null, color: 'ROJO' },
    ]);
    prisma.inventoryVariant.findFirst.mockResolvedValueOnce({ id: 77 });

    await expect(
      svc.quickEdit(
        1,
        { variantBarcodes: [{ variantId: 10, barcode: '2100000000105' }] },
        admin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.inventoryVariant.update).not.toHaveBeenCalled();
  });

  it('sin campos no escribe', async () => {
    const { svc, prisma } = build();
    await svc.quickEdit(1, {}, admin);
    expect(prisma.inventory.update).not.toHaveBeenCalled();
  });

  it('rechaza si el producto no existe (o es de otra empresa)', async () => {
    const { svc } = build(null);
    await expect(
      svc.quickEdit(1, { salePrice: '10' }, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('un rol sin permiso no puede editar', async () => {
    const { svc, prisma } = build();
    await expect(
      svc.quickEdit(1, { salePrice: '10' }, {
        id: 9,
        role: 'MESERO',
        companyId: 10,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.inventory.findFirst).not.toHaveBeenCalled();
  });
});
