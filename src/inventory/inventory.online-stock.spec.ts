import {
  ForbiddenException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { InventoryService } from './inventory.service';

// Edición de la cantidad para la tienda online (bucket virtual). Dos modos:
//  - número ÚNICO del producto (Inventory.onlineStock), que limpia los buckets
//    por color de las variantes;
//  - POR COLOR (InventoryVariant.onlineStock), que limpia el bucket del producto.
// Nunca toca el stock real. Aislamiento por empresa + auditoría.
const build = (
  product: any = { id: 1, onlineStock: null, variants: [] },
) => {
  const prisma: any = {
    inventory: {
      findFirst: jest.fn().mockResolvedValue(product),
      findUnique: jest.fn().mockResolvedValue({
        id: 1,
        onlineStock: product?.onlineStock ?? null,
        variants: [],
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    inventoryVariant: {
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    // Ejecuta el array de operaciones como lo haría Prisma.
    $transaction: jest.fn().mockImplementation((ops: any[]) => Promise.all(ops)),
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

describe('InventoryService.setOnlineStock', () => {
  // ---- Modo número único ----
  it('guarda la cantidad online (entero) del producto y audita', async () => {
    const { svc, prisma, audit } = build({
      id: 1,
      onlineStock: null,
      variants: [],
    });
    await svc.setOnlineStock(1, 30, admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { onlineStock: 30 },
    });
    // Al fijar un número único se limpian los buckets por color.
    expect(prisma.inventoryVariant.updateMany).toHaveBeenCalledWith({
      where: { inventoryId: 1, onlineStock: { not: null } },
      data: { onlineStock: null },
    });
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('vacío / null limpia el bucket del producto', async () => {
    const { svc, prisma } = build({ id: 1, onlineStock: 20, variants: [] });
    await svc.setOnlineStock(1, '', admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { onlineStock: null },
    });
  });

  it('trunca decimales a entero', async () => {
    const { svc, prisma } = build({ id: 1, onlineStock: null, variants: [] });
    await svc.setOnlineStock(1, '7.9', admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { onlineStock: 7 },
    });
  });

  it('rechaza cantidades negativas', async () => {
    const { svc, prisma } = build();
    await expect(svc.setOnlineStock(1, '-3', admin)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.inventory.update).not.toHaveBeenCalled();
  });

  it('si no cambia y no hay buckets por color, no escribe ni audita', async () => {
    const { svc, prisma, audit } = build({
      id: 1,
      onlineStock: 15,
      variants: [],
    });
    await svc.setOnlineStock(1, 15, admin);
    expect(prisma.inventory.update).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  // ---- Modo por color ----
  it('modo por color: fija cada variante y limpia el bucket del producto', async () => {
    const { svc, prisma, audit } = build({
      id: 1,
      onlineStock: 50,
      variants: [{ id: 11, onlineStock: null }, { id: 12, onlineStock: null }],
    });
    await svc.setOnlineStock(
      1,
      { variants: [{ variantId: 11, onlineStock: 5 }, { variantId: 12, onlineStock: '' }] },
      admin,
    );
    // Limpia el bucket del producto.
    expect(prisma.inventory.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { onlineStock: null },
    });
    // Variante 11 → 5, variante 12 → null (vacío limpia).
    expect(prisma.inventoryVariant.update).toHaveBeenCalledWith({
      where: { id: 11 },
      data: { onlineStock: 5 },
    });
    expect(prisma.inventoryVariant.update).toHaveBeenCalledWith({
      where: { id: 12 },
      data: { onlineStock: null },
    });
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('modo por color: ignora variantes que no son del producto', async () => {
    const { svc, prisma } = build({
      id: 1,
      onlineStock: null,
      variants: [{ id: 11, onlineStock: null }],
    });
    await svc.setOnlineStock(
      1,
      { variants: [{ variantId: 999, onlineStock: 3 }] },
      admin,
    );
    expect(prisma.inventoryVariant.update).not.toHaveBeenCalled();
  });

  it('modo por color: rechaza cantidades negativas', async () => {
    const { svc } = build({
      id: 1,
      onlineStock: null,
      variants: [{ id: 11, onlineStock: null }],
    });
    await expect(
      svc.setOnlineStock(
        1,
        { variants: [{ variantId: 11, onlineStock: -2 }] },
        admin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  // ---- Seguridad ----
  it('rechaza si el producto no existe (o es de otra empresa)', async () => {
    const { svc } = build(null);
    await expect(svc.setOnlineStock(1, 10, admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('un rol sin permiso de inventario no puede editar', async () => {
    const { svc, prisma } = build();
    await expect(
      svc.setOnlineStock(1, 10, { id: 9, role: 'MESERO', companyId: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.inventory.findFirst).not.toHaveBeenCalled();
  });
});
