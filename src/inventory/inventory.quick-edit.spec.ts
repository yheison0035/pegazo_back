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
  },
) => {
  const prisma: any = {
    inventory: {
      findFirst: jest.fn().mockResolvedValue(product),
      update: jest.fn().mockResolvedValue({ id: 1 }),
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
