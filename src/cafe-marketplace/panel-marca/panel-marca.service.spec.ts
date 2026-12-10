import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@/prisma.service';
import {
  ocultarDatosSensibles,
  PanelMarcaService,
} from './panel-marca.service';

// Panel de la marca: todo sale de SU local (req.user.localId) y no expone
// datos de clientes ni el número de cuenta completo.
describe('PanelMarcaService · aislamiento de la marca', () => {
  const marcaLocal4 = {
    id: 50,
    role: 'MARCA_ALIADA',
    companyId: 9,
    localId: 4,
  };

  const build = () => ({
    marcaPerfil: {
      findFirst: jest.fn().mockResolvedValue({ id: 30, localId: 4 }),
      findUnique: jest.fn().mockResolvedValue({
        id: 30,
        localId: 4,
        nombrePublico: 'Café Pitayó',
        numeroCuenta: '1234567890',
        pasos: [],
        colecciones: [],
        caficultores: [],
      }),
    },
    inventory: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 12,
          name: 'Pitayó 500 g',
          status: 'ACTIVO',
          productoCafe: { disponible: false, estadoAprobacion: 'APROBADO' },
        },
        { id: 13, name: 'Pitayó 250 g', status: 'ACTIVO', productoCafe: null },
      ]),
      findFirst: jest.fn().mockResolvedValue({ id: 12, name: 'x', localId: 4 }),
    },
    productoCafe: {
      upsert: jest.fn(async ({ update }: any) => ({
        inventoryId: 12,
        disponible: update.disponible,
      })),
    },
  });

  const make = async (prisma: any) => {
    const mod = await Test.createTestingModule({
      providers: [
        PanelMarcaService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    return mod.get(PanelMarcaService);
  };

  it('el perfil se busca por el local del usuario y enmascara la cuenta', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    const res = await svc.perfil(marcaLocal4);
    expect(prisma.marcaPerfil.findFirst.mock.calls[0][0].where).toEqual({
      localId: 4,
      companyId: 9,
    });
    expect(res.data.numeroCuenta).toBe('****7890');
  });

  it('los productos son solo los de su local y sin datos de clientes', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    const res = await svc.productos(marcaLocal4);
    const args = prisma.inventory.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({ companyId: 9, localId: 4 });
    expect(res.data).toEqual([
      {
        inventoryId: 12,
        nombre: 'Pitayó 500 g',
        estado: 'ACTIVO',
        disponible: false,
        estadoAprobacion: 'APROBADO',
      },
      {
        inventoryId: 13,
        nombre: 'Pitayó 250 g',
        estado: 'ACTIVO',
        disponible: true,
        estadoAprobacion: null,
      },
    ]);
    // Solo se piden campos del producto: nada de ventas ni clientes.
    expect(Object.keys(args.select).sort()).toEqual([
      'id',
      'name',
      'productoCafe',
      'status',
    ]);
  });

  it('marca agotado un producto propio', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    const res = await svc.marcarDisponibilidad(marcaLocal4, 12, false);
    expect(prisma.inventory.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 12,
      companyId: 9,
      localId: 4,
    });
    expect(res.data).toEqual({ inventoryId: 12, disponible: false });
  });

  it('un producto de OTRA marca → 404 y no se toca', async () => {
    const prisma: any = build();
    prisma.inventory.findFirst.mockResolvedValue(null);
    const svc = await make(prisma);
    await expect(
      svc.marcarDisponibilidad(marcaLocal4, 99, false),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.productoCafe.upsert).not.toHaveBeenCalled();
  });

  it('usuario de marca sin local asignado → 403', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    await expect(
      svc.productos({ ...marcaLocal4, localId: null }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('ocultarDatosSensibles deja solo los últimos 4 dígitos', () => {
    expect(ocultarDatosSensibles({ numeroCuenta: '001234' }).numeroCuenta).toBe(
      '****1234',
    );
    expect(ocultarDatosSensibles({ numeroCuenta: null }).numeroCuenta).toBe(
      null,
    );
  });
});
