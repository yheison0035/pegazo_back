import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@/prisma.service';
import { CafeMarketplaceGuard } from './cafe-marketplace.guard';

// El guard del módulo deja pasar SOLO a usuarios de una empresa
// CAFE_MARKETPLACE; para los demás tipos el endpoint "no existe" (404).
describe('CafeMarketplaceGuard', () => {
  const prisma = { company: { findUnique: jest.fn() } };
  let guard: CafeMarketplaceGuard;

  const ctx = (user: any): any => ({
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    const mod = await Test.createTestingModule({
      providers: [
        CafeMarketplaceGuard,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    guard = mod.get(CafeMarketplaceGuard);
  });

  it('empresa del marketplace → pasa', async () => {
    prisma.company.findUnique.mockResolvedValue({
      id: 9,
      type: 'CAFE_MARKETPLACE',
    });
    await expect(
      guard.canActivate(ctx({ id: 1, role: 'SUPER_ADMIN', companyId: 9 })),
    ).resolves.toBe(true);
    expect(prisma.company.findUnique).toHaveBeenCalledWith({
      where: { id: 9 },
      select: { id: true, type: true },
    });
  });

  it.each(['COMERCIO', 'CARNICERIA', 'BARBERIA', 'RESTAURANTE'])(
    'empresa %s → 404',
    async (type) => {
      prisma.company.findUnique.mockResolvedValue({ id: 3, type });
      await expect(
        guard.canActivate(ctx({ id: 1, role: 'SUPER_ADMIN', companyId: 3 })),
      ).rejects.toBeInstanceOf(NotFoundException);
    },
  );

  it('sin empresa (p. ej. plataforma) → 404 sin consultar', async () => {
    await expect(
      guard.canActivate(ctx({ id: 1, role: 'SUPER_PLATFORM_ADMIN' })),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.company.findUnique).not.toHaveBeenCalled();
  });

  it('empresa inexistente → 404', async () => {
    prisma.company.findUnique.mockResolvedValue(null);
    await expect(
      guard.canActivate(ctx({ id: 1, role: 'SUPER_ADMIN', companyId: 77 })),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
