import { Test } from '@nestjs/testing';
import { CompaniesService } from './companies.service';
import { PrismaService } from '@/prisma.service';
import { MailService } from '@/mail/mail.service';
import { PlansConfigService } from '@/common/plans-config.service';

// Horario de atención por DÍA de la semana: se sanea y se guarda en
// bookingConfig.weekHours sin pisar el resto de la config de la página de citas,
// y se sincronizan openHour/closeHour como respaldo.
describe('CompaniesService · updateHours (por día)', () => {
  const user = { companyId: 90 };
  let prisma: any;
  let svc: CompaniesService;

  beforeEach(async () => {
    prisma = {
      company: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ bookingConfig: { skin: 'dark', foo: 1 } }),
        update: jest.fn(async ({ data }: any) => ({
          openHour: data.openHour ?? 9,
          closeHour: data.closeHour ?? 20,
          bookingConfig: data.bookingConfig ?? null,
        })),
      },
    };
    const mod = await Test.createTestingModule({
      providers: [
        CompaniesService,
        { provide: PrismaService, useValue: prisma },
        { provide: MailService, useValue: { sendMail: jest.fn() } },
        {
          provide: PlansConfigService,
          useValue: { priceOf: jest.fn(), planName: jest.fn() },
        },
      ],
    }).compile();
    svc = mod.get(CompaniesService);
  });

  it('guarda weekHours sin borrar el resto de bookingConfig y sincroniza open/close', async () => {
    await svc.updateHours(user, {
      weekHours: {
        '1': { open: 10, close: 14, closed: false }, // lunes
        '2': { open: 8, close: 20, closed: false }, // martes (más amplio)
        '0': { open: 9, close: 12, closed: true }, // domingo cerrado
      },
    });
    const data = prisma.company.update.mock.calls[0][0].data;
    // No pisa otras claves de la config de la página de citas.
    expect(data.bookingConfig.skin).toBe('dark');
    expect(data.bookingConfig.foo).toBe(1);
    // Guarda el horario saneado por día.
    expect(data.bookingConfig.weekHours['1']).toEqual({
      open: 10,
      close: 14,
      closed: false,
    });
    expect(data.bookingConfig.weekHours['0'].closed).toBe(true);
    // Respaldo: open = mínimo de días abiertos, close = máximo de días abiertos
    // (el domingo cerrado no cuenta).
    expect(data.openHour).toBe(8);
    expect(data.closeHour).toBe(20);
  });

  it('corrige un cierre que no es posterior a la apertura', async () => {
    await svc.updateHours(user, {
      weekHours: { '3': { open: 15, close: 15, closed: false } },
    });
    const data = prisma.company.update.mock.calls[0][0].data;
    expect(data.bookingConfig.weekHours['3'].close).toBeGreaterThan(
      data.bookingConfig.weekHours['3'].open,
    );
  });

  it('devuelve weekHours en la respuesta', async () => {
    const res = await svc.updateHours(user, {
      weekHours: { '5': { open: 9, close: 18, closed: false } },
    });
    expect(res.success).toBe(true);
    expect(res.data.weekHours['5']).toEqual({
      open: 9,
      close: 18,
      closed: false,
    });
  });

  // ── Horario POR SEDE y herencia del general ──
  // El dueño (SUPER_ADMIN) edita la sede que elige (dto.localId).
  const owner = { companyId: 90, role: 'SUPER_ADMIN' };

  it('guardar el horario de una sede NO toca el horario general', async () => {
    prisma.company.findUnique.mockResolvedValue({
      bookingConfig: {
        skin: 'dark',
        weekHours: { '1': { open: 7, close: 20, closed: false } }, // general
      },
    });
    const res = await svc.updateHours(owner, {
      localId: 5,
      weekHours: { '1': { open: 10, close: 20, closed: false } },
    });
    const data = prisma.company.update.mock.calls[0][0].data;
    // El general queda intacto; lo propio va a localHours[5].
    expect(data.bookingConfig.weekHours['1'].open).toBe(7);
    expect(data.bookingConfig.localHours['5'].weekHours['1'].open).toBe(10);
    // Para una sede concreta NO se tocan open/close de la empresa.
    expect(data.openHour).toBeUndefined();
    expect(res.data.hoursOwn).toBe(true);
    expect(res.data.weekHours['1'].open).toBe(10);
  });

  it('un día especial en una sede NO crea horario semanal propio (no congela)', async () => {
    prisma.company.findUnique.mockResolvedValue({
      bookingConfig: {
        weekHours: { '1': { open: 7, close: 20, closed: false } }, // general
      },
    });
    const res = await svc.updateHours(owner, {
      localId: 5,
      dateOverrides: { '2027-02-01': { open: 8, close: 12, closed: false } },
    });
    const data = prisma.company.update.mock.calls[0][0].data;
    expect(data.bookingConfig.localHours['5'].dateOverrides['2027-02-01']).toBeDefined();
    // Clave: NO se escribe weekHours de la sede → sigue heredando el general.
    expect(data.bookingConfig.localHours['5'].weekHours).toBeUndefined();
    expect(res.data.hoursOwn).toBe(false);
    expect(res.data.weekHours['1'].open).toBe(7); // efectivo = general
  });

  it('resetWeekHours hace que la sede vuelva a heredar el general', async () => {
    prisma.company.findUnique.mockResolvedValue({
      bookingConfig: {
        weekHours: { '1': { open: 7, close: 20, closed: false } }, // general
        localHours: {
          '5': {
            openHour: 10,
            closeHour: 20,
            weekHours: { '1': { open: 10, close: 20, closed: false } },
          },
        },
      },
    });
    const res = await svc.updateHours(owner, { localId: 5, resetWeekHours: true });
    const data = prisma.company.update.mock.calls[0][0].data;
    // La entrada queda vacía → se elimina por completo.
    expect(data.bookingConfig.localHours['5']).toBeUndefined();
    expect(res.data.hoursOwn).toBe(false);
    expect(res.data.weekHours['1'].open).toBe(7); // hereda el general
  });

  it('resetWeekHours conserva los días especiales de la sede', async () => {
    prisma.company.findUnique.mockResolvedValue({
      bookingConfig: {
        weekHours: { '1': { open: 7, close: 20, closed: false } },
        localHours: {
          '5': {
            weekHours: { '1': { open: 10, close: 20, closed: false } },
            dateOverrides: { '2027-02-01': { open: 8, close: 12, closed: false } },
          },
        },
      },
    });
    await svc.updateHours(owner, { localId: 5, resetWeekHours: true });
    const data = prisma.company.update.mock.calls[0][0].data;
    expect(data.bookingConfig.localHours['5'].weekHours).toBeUndefined();
    expect(
      data.bookingConfig.localHours['5'].dateOverrides['2027-02-01'],
    ).toBeDefined();
  });
});
