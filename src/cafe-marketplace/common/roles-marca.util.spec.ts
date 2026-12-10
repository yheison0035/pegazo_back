import { BadRequestException } from '@nestjs/common';
import {
  assertRolAsignableEnEmpresa,
  esRolMarca,
  ROLES_MARCA,
} from './roles-marca.util';

// Los roles de marca solo existen dentro del marketplace del café y, para los
// demás roles y tipos de negocio, la validación no cambia nada.
describe('roles de marca', () => {
  const makePrisma = (type: string | null) => ({
    company: {
      findUnique: jest.fn().mockResolvedValue(type ? { type } : null),
    },
  });

  it('identifica los roles de marca', () => {
    expect(ROLES_MARCA).toEqual(['MARCA_ALIADA', 'OPERADOR_MARCA']);
    expect(esRolMarca('MARCA_ALIADA')).toBe(true);
    expect(esRolMarca('operador_marca')).toBe(true);
    for (const r of ['SUPER_ADMIN', 'ADMIN', 'BARBERO', 'CAJA', 'ASESOR']) {
      expect(esRolMarca(r)).toBe(false);
    }
  });

  it.each(['COMERCIO', 'CARNICERIA', 'BARBERIA', 'RESTAURANTE'])(
    'un rol de marca NO se puede asignar en una empresa %s',
    async (type) => {
      const prisma: any = makePrisma(type);
      await expect(
        assertRolAsignableEnEmpresa(prisma, 1, 'MARCA_ALIADA', 2),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        assertRolAsignableEnEmpresa(prisma, 1, 'OPERADOR_MARCA', 2),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it('en el marketplace, el rol de marca exige local (su marca)', async () => {
    const prisma: any = makePrisma('CAFE_MARKETPLACE');
    await expect(
      assertRolAsignableEnEmpresa(prisma, 9, 'MARCA_ALIADA', null),
    ).rejects.toThrow('marca (local)');
    await expect(
      assertRolAsignableEnEmpresa(prisma, 9, 'MARCA_ALIADA', 4),
    ).resolves.toBeUndefined();
  });

  it('en el marketplace no se asigna ADMIN; en los demás tipos sí', async () => {
    await expect(
      assertRolAsignableEnEmpresa(
        makePrisma('CAFE_MARKETPLACE') as any,
        9,
        'ADMIN',
        4,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      assertRolAsignableEnEmpresa(makePrisma('COMERCIO') as any, 1, 'ADMIN', 4),
    ).resolves.toBeUndefined();
  });

  it('los demás roles no consultan la BD ni cambian el comportamiento', async () => {
    const prisma: any = makePrisma('COMERCIO');
    for (const r of ['SUPER_ADMIN', 'CAJA', 'BARBERO', 'MESERO', undefined]) {
      await expect(
        assertRolAsignableEnEmpresa(prisma, 1, r as any, null),
      ).resolves.toBeUndefined();
    }
    expect(prisma.company.findUnique).not.toHaveBeenCalled();
  });
});
