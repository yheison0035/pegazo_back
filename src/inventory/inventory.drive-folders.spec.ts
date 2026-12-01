import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { InventoryService } from './inventory.service';

// Conecta productos con su carpeta de Drive (en lote). Solo toca productos de la
// empresa del usuario; roles admin.
const build = (ownIds = [86, 683]) => {
  const prisma: any = {
    inventory: {
      findMany: jest
        .fn()
        .mockResolvedValue(ownIds.map((id) => ({ id }))),
      update: jest.fn().mockResolvedValue({}),
    },
    $transaction: jest.fn().mockImplementation((ops: any[]) => Promise.all(ops)),
  };
  const svc = new InventoryService(
    prisma,
    {} as any,
    {} as any,
    { log: jest.fn() } as any,
    {} as any,
    {} as any,
  );
  return { svc, prisma };
};

const admin = { id: 7, role: 'ADMIN', companyId: 10 };

describe('InventoryService.setDriveFolders', () => {
  it('actualiza solo los productos de la empresa', async () => {
    const { svc, prisma } = build([86, 683]);
    await svc.setDriveFolders(
      [
        { id: 86, driveFolderId: 'A', driveFolderUrl: 'https://d/A' },
        { id: 683, driveFolderId: 'B', driveFolderUrl: 'https://d/B' },
        { id: 999, driveFolderId: 'X', driveFolderUrl: 'https://d/X' }, // ajeno
      ],
      admin,
    );
    // Solo 86 y 683 (999 no es de la empresa).
    expect(prisma.inventory.update).toHaveBeenCalledTimes(2);
    expect(prisma.inventory.update).toHaveBeenCalledWith({
      where: { id: 86 },
      data: { driveFolderId: 'A', driveFolderUrl: 'https://d/A' },
    });
  });

  it('acepta el shape { items: [...] }', async () => {
    const { svc, prisma } = build([86]);
    const res = await svc.setDriveFolders(
      { items: [{ id: 86, driveFolderUrl: 'https://d/A' }] },
      admin,
    );
    expect(res).toEqual({ success: true, data: { updated: 1 } });
  });

  it('marca solo driveHasFiles sin tocar el link de la carpeta', async () => {
    const { svc, prisma } = build([86]);
    await svc.setDriveFolders([{ id: 86, driveHasFiles: true }], admin);
    expect(prisma.inventory.update).toHaveBeenCalledWith({
      where: { id: 86 },
      data: { driveHasFiles: true },
    });
  });

  it('rechaza si no es una lista', async () => {
    const { svc } = build();
    await expect(svc.setDriveFolders({}, admin)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('un rol sin permiso no puede', async () => {
    const { svc } = build();
    await expect(
      svc.setDriveFolders([], { id: 9, role: 'CAJA', companyId: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
