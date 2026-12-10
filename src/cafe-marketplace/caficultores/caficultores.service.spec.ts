import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@/prisma.service';
import { CaficultoresService } from './caficultores.service';

// El servicio aplica la regla de autorización sobre el estado FINAL del
// caficultor y nunca toca caficultores de otra empresa.
describe('CaficultoresService · publicación con autorización', () => {
  const superAdmin = { id: 1, role: 'SUPER_ADMIN', companyId: 9 };

  const build = (actual: any = null) => ({
    marcaPerfil: {
      findFirst: jest.fn().mockResolvedValue({ id: 30, localId: 4 }),
    },
    caficultor: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(async ({ data }: any) => ({ id: 1, ...data })),
      update: jest.fn(async ({ data }: any) => ({ id: actual?.id, ...data })),
      findFirst: jest.fn().mockResolvedValue(actual),
    },
  });

  const make = async (prisma: any) => {
    const mod = await Test.createTestingModule({
      providers: [
        CaficultoresService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    return mod.get(CaficultoresService);
  };

  it('no crea un caficultor publicado sin autorización', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    await expect(
      svc.create(superAdmin, 4, { nombre: 'Don Arley', publicado: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.caficultor.create).not.toHaveBeenCalled();
  });

  it('crea publicado si trae documento y fecha de firma', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    await svc.create(superAdmin, 4, {
      nombre: 'Don Arley',
      publicado: true,
      autorizacionUrl: 'https://x/autorizacion.pdf',
      autorizacionFecha: '2026-11-20',
    });
    const data = prisma.caficultor.create.mock.calls[0][0].data;
    expect(data.publicado).toBe(true);
    expect(data.marcaId).toBe(30);
    expect(data.autorizacionFecha).toBeInstanceOf(Date);
  });

  it('crea en borrador (no publicado) sin autorización', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    await svc.create(superAdmin, 4, { nombre: 'Doña Luz' });
    expect(prisma.caficultor.create).toHaveBeenCalled();
  });

  it('no publica uno existente que no tiene autorización', async () => {
    const prisma: any = build({
      id: 5,
      marcaId: 30,
      publicado: false,
      autorizacionUrl: null,
      autorizacionFecha: null,
    });
    const svc = await make(prisma);
    await expect(
      svc.update(superAdmin, 5, { publicado: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.caficultor.update).not.toHaveBeenCalled();
  });

  it('no deja quitar la autorización a uno ya publicado', async () => {
    const prisma: any = build({
      id: 5,
      marcaId: 30,
      publicado: true,
      autorizacionUrl: 'https://x/a.pdf',
      autorizacionFecha: new Date('2026-11-20'),
    });
    const svc = await make(prisma);
    await expect(
      svc.update(superAdmin, 5, { autorizacionUrl: null }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.caficultor.update).not.toHaveBeenCalled();
  });

  it('caficultor de otra empresa → 404', async () => {
    const prisma: any = build(null);
    const svc = await make(prisma);
    await expect(
      svc.update(superAdmin, 99, { nombre: 'X' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.caficultor.findFirst.mock.calls[0][0].where).toEqual({
      id: 99,
      marca: { companyId: 9 },
    });
  });
});
