import { ForbiddenException, BadRequestException, NotFoundException } from '@nestjs/common';
import { InventoryService } from './inventory.service';

// Edición rápida del nombre (doble clic en la tabla de inventario):
// actualiza SOLO el nombre, con aislamiento por empresa y auditoría.
const build = (product: any = { id: 1, name: 'Taladro' }) => {
  const prisma: any = {
    inventory: {
      findFirst: jest.fn().mockResolvedValue(product),
      update: jest
        .fn()
        .mockImplementation(({ data }: any) =>
          Promise.resolve({ id: 1, name: data.name }),
        ),
    },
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

describe('InventoryService.renameProduct', () => {
  it('actualiza solo el nombre y registra auditoría', async () => {
    const { svc, prisma, audit } = build();
    const res = await svc.renameProduct(1, '  Taladro Pro  ', admin);

    expect(res).toEqual({ success: true, data: { id: 1, name: 'Taladro Pro' } });
    // Solo escribe el campo name, nada más.
    expect(prisma.inventory.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { name: 'Taladro Pro' },
      select: { id: true, name: true },
    });
    // Aislamiento por empresa en la lectura.
    expect(prisma.inventory.findFirst).toHaveBeenCalledWith({
      where: { id: 1, companyId: 10 },
      select: { id: true, name: true },
    });
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('si el nombre no cambia, no escribe ni audita', async () => {
    const { svc, prisma, audit } = build({ id: 1, name: 'Taladro' });
    const res = await svc.renameProduct(1, 'Taladro', admin);
    expect(res).toEqual({ success: true, data: { id: 1, name: 'Taladro' } });
    expect(prisma.inventory.update).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('rechaza nombre vacío', async () => {
    const { svc, prisma } = build();
    await expect(svc.renameProduct(1, '   ', admin)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.inventory.update).not.toHaveBeenCalled();
  });

  it('rechaza si el producto no existe (o es de otra empresa)', async () => {
    const { svc } = build(null);
    await expect(svc.renameProduct(1, 'Nuevo', admin)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('un rol sin permiso de inventario no puede renombrar', async () => {
    const { svc, prisma } = build();
    await expect(
      svc.renameProduct(1, 'Nuevo', { id: 9, role: 'MESERO', companyId: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.inventory.findFirst).not.toHaveBeenCalled();
  });
});
