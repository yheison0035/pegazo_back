import {
  ForbiddenException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { InventoryService } from './inventory.service';

// Edición de la cantidad para la tienda online (bucket virtual): guarda solo el
// campo onlineStock, con aislamiento por empresa y auditoría; nunca toca el
// stock real (variantes).
const build = (product: any = { id: 1, onlineStock: null }) => {
  const prisma: any = {
    inventory: {
      findFirst: jest.fn().mockResolvedValue(product),
      update: jest
        .fn()
        .mockImplementation(({ data }: any) =>
          Promise.resolve({ id: 1, onlineStock: data.onlineStock }),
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

describe('InventoryService.setOnlineStock', () => {
  it('guarda la cantidad online (entero) y audita, sin tocar variantes', () => {
    return build()
      .svc.setOnlineStock(1, '50', admin)
      .then(async (res) => {
        expect(res).toEqual({ success: true, data: { id: 1, onlineStock: 50 } });
      });
  });

  it('actualiza solo onlineStock y registra auditoría', async () => {
    const { svc, prisma, audit } = build({ id: 1, onlineStock: null });
    await svc.setOnlineStock(1, 30, admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { onlineStock: 30 },
      select: { id: true, onlineStock: true },
    });
    expect(prisma.inventory.findFirst).toHaveBeenCalledWith({
      where: { id: 1, companyId: 10 },
      select: { id: true, onlineStock: true },
    });
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('vacío / null limpia el campo (la tienda vuelve al stock real)', async () => {
    const { svc, prisma } = build({ id: 1, onlineStock: 20 });
    await svc.setOnlineStock(1, '', admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { onlineStock: null },
      select: { id: true, onlineStock: true },
    });
  });

  it('trunca decimales a entero', async () => {
    const { svc, prisma } = build({ id: 1, onlineStock: null });
    await svc.setOnlineStock(1, '7.9', admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { onlineStock: 7 } }),
    );
  });

  it('rechaza cantidades negativas', async () => {
    const { svc, prisma } = build();
    await expect(svc.setOnlineStock(1, '-3', admin)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.inventory.update).not.toHaveBeenCalled();
  });

  it('si no cambia, no escribe ni audita', async () => {
    const { svc, prisma, audit } = build({ id: 1, onlineStock: 15 });
    const res = await svc.setOnlineStock(1, 15, admin);
    expect(res).toEqual({ success: true, data: { id: 1, onlineStock: 15 } });
    expect(prisma.inventory.update).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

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
