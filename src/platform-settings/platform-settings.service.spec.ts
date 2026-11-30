import { Test } from '@nestjs/testing';
import { PlatformSettingsService } from './platform-settings.service';
import { PrismaService } from '@/prisma.service';

describe('PlatformSettingsService', () => {
  const build = () => {
    const row = { id: 1, landingPhone: '573133274389' };
    return {
      platformSettings: {
        findUnique: jest.fn().mockResolvedValue(row),
        create: jest.fn().mockResolvedValue(row),
        upsert: jest.fn().mockImplementation(({ update }) => ({
          ...row,
          ...update,
        })),
      },
    };
  };

  const make = async (prisma: any): Promise<PlatformSettingsService> => {
    const mod = await Test.createTestingModule({
      providers: [
        PlatformSettingsService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    return mod.get(PlatformSettingsService);
  };

  it('el endpoint público devuelve solo el teléfono', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    const res = await svc.getPublic();
    expect(res).toEqual({ landingPhone: '573133274389' });
  });

  it('normaliza 10 dígitos anteponiendo el indicativo 57', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    await svc.update({ landingPhone: '3133274389' });
    const data = prisma.platformSettings.upsert.mock.calls[0][0].update;
    expect(data.landingPhone).toBe('573133274389');
  });

  it('limpia espacios/guiones y respeta el indicativo si ya viene', async () => {
    const prisma: any = build();
    const svc = await make(prisma);
    await svc.update({ landingPhone: '+57 313-327 4389' });
    const data = prisma.platformSettings.upsert.mock.calls[0][0].update;
    expect(data.landingPhone).toBe('573133274389');
  });
});
