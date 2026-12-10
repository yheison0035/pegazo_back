import { BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';

// Auto-registro público: el marketplace del café NO se puede auto-registrar
// (su empresa la crea la plataforma). Los demás tipos siguen igual.
describe('AuthService.registerBusiness · marketplace del café', () => {
  const dto = (type?: string): any => ({
    companyName: 'Mi negocio',
    type,
    ownerName: 'Dueño',
    email: 'dueno@ejemplo.com',
    password: 'secreta123',
    plan: 'DESPEGUE',
  });

  const build = () => {
    const tx = {
      company: {
        create: jest.fn(async ({ data }: any) => ({
          id: 1,
          name: data.name,
          status: data.status,
          type: data.type,
        })),
      },
      user: {
        create: jest.fn(async ({ data }: any) => ({
          id: 2,
          ...data,
          localId: null,
        })),
      },
      coupon: { update: jest.fn() },
    };
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue(null) },
      businessTypeConfig: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ active: true, defaults: null }),
      },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    const jwt: any = { signAsync: jest.fn().mockResolvedValue('token') };
    const coupons: any = { validateForPlan: jest.fn() };
    const svc = new AuthService(
      prisma,
      jwt,
      {} as any,
      {} as any,
      {} as any,
      coupons,
    );
    return { svc, prisma, tx };
  };

  it.each(['CAFE_MARKETPLACE', 'cafe_marketplace'])(
    'rechaza el tipo %s sin crear nada',
    async (type) => {
      const { svc, prisma, tx } = build();
      await expect(svc.registerBusiness(dto(type))).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.company.create).not.toHaveBeenCalled();
    },
  );

  it.each(['COMERCIO', 'CARNICERIA', 'BARBERIA', 'RESTAURANTE'])(
    'el tipo %s se sigue registrando',
    async (type) => {
      const { svc, tx } = build();
      const res = await svc.registerBusiness(dto(type));
      expect(res.success).toBe(true);
      expect(tx.company.create.mock.calls[0][0].data.type).toBe(type);
    },
  );
});
