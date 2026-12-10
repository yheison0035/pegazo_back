import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@/prisma.service';
import { MarcasService } from './marcas.service';
import { faltantesParaActivarMarca } from './marca.rules';

// Alta de marca: el local debe ser de la empresa, el slug es único POR EMPRESA
// y no se activa una marca sin comisión.
describe('MarcasService', () => {
  const superAdmin = { id: 1, role: 'SUPER_ADMIN', companyId: 9 };

  const build = (over: any = {}) => ({
    local: { findFirst: jest.fn().mockResolvedValue({ id: 4 }) },
    marcaPerfil: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: any) => ({ id: 30, ...data })),
      update: jest.fn(async ({ data }: any) => ({ id: 30, ...data })),
      delete: jest.fn(),
      ...over.marcaPerfil,
    },
  });

  const make = async (prisma: any) => {
    const mod = await Test.createTestingModule({
      providers: [MarcasService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    return mod.get(MarcasService);
  };

  it('crea el perfil en BORRADOR con slug generado del nombre', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    await svc.create(superAdmin, { localId: 4, nombrePublico: 'Café Pitayó' });
    const data = prisma.marcaPerfil.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      slug: 'cafe-pitayo',
      estadoMarca: 'BORRADOR',
      companyId: 9,
      localId: 4,
    });
    // El chequeo de slug se hace dentro de la empresa.
    expect(prisma.marcaPerfil.findFirst.mock.calls[0][0].where).toEqual({
      companyId: 9,
      slug: 'cafe-pitayo',
    });
  });

  it('slug repetido en la MISMA empresa → 409', async () => {
    const prisma: any = build({
      marcaPerfil: { findFirst: jest.fn().mockResolvedValue({ id: 2 }) },
    });
    const svc = await make(prisma);
    await expect(
      svc.create(superAdmin, { localId: 4, nombrePublico: 'Café Pitayó' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.marcaPerfil.create).not.toHaveBeenCalled();
  });

  it('local que no es de la empresa → 404', async () => {
    const prisma: any = build();
    prisma.local.findFirst.mockResolvedValue(null);
    const svc = await make(prisma);
    await expect(
      svc.create(superAdmin, { localId: 77, nombrePublico: 'Otra' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.local.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 77,
      companyId: 9,
    });
  });

  it('un local solo tiene un perfil de marca', async () => {
    const prisma: any = build({
      marcaPerfil: { findUnique: jest.fn().mockResolvedValue({ id: 30 }) },
    });
    const svc = await make(prisma);
    await expect(
      svc.create(superAdmin, { localId: 4, nombrePublico: 'Café Pitayó' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('no se activa sin comisión', async () => {
    const prisma: any = build({
      marcaPerfil: {
        findFirst: jest.fn().mockResolvedValue({
          id: 30,
          slug: 'cafe-pitayo',
          nombrePublico: 'Café Pitayó',
          estadoMarca: 'BORRADOR',
          comisionPct: null,
        }),
      },
    });
    const svc = await make(prisma);
    await expect(
      svc.update(superAdmin, 4, { estadoMarca: 'ACTIVA' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await svc.update(superAdmin, 4, { estadoMarca: 'ACTIVA', comisionPct: 25 });
    expect(prisma.marcaPerfil.update).toHaveBeenCalledTimes(1);
  });

  it('solo se elimina una marca en borrador', async () => {
    const prisma: any = build({
      marcaPerfil: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 30, estadoMarca: 'ACTIVA' }),
      },
    });
    const svc = await make(prisma);
    await expect(svc.remove(superAdmin, 4)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.marcaPerfil.delete).not.toHaveBeenCalled();
  });

  it('faltantesParaActivarMarca lista lo que falta', () => {
    expect(faltantesParaActivarMarca({})).toEqual([
      'nombrePublico',
      'slug',
      'comisionPct',
    ]);
    expect(
      faltantesParaActivarMarca({
        nombrePublico: 'Pitayó',
        slug: 'pitayo',
        comisionPct: 0,
      }),
    ).toEqual([]);
  });
});
