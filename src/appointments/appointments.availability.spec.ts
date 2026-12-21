import { Test } from '@nestjs/testing';
import { AppointmentsService } from './appointments.service';
import { PrismaService } from '@/prisma.service';
import { AuditService } from '@/audit/audit.service';
import { PlanLimitsService } from '@/common/plan-limits.service';
import { PushService } from '@/push/push.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { MailService } from '@/mail/mail.service';
import { RealtimeService } from '@/realtime/realtime.service';

// Horario de atención por DÍA de la semana (el negocio puede manejar horarios
// distintos de lunes a domingo, o cerrar un día). Se guarda en
// bookingConfig.weekHours (clave 0=Dom..6=Sáb) y getAvailability debe respetarlo.
describe('AppointmentsService · disponibilidad por día', () => {
  // 2027-01-04 es lunes (weekday 1), fecha futura para no chocar con el filtro
  // de "horas ya pasadas" que solo aplica al día de hoy.
  const MONDAY = '2027-01-04';

  const buildPrisma = (bookingConfig: any) => ({
    user: { findUnique: jest.fn().mockResolvedValue({ restWeekdays: [] }) },
    employeeTimeOff: { findFirst: jest.fn().mockResolvedValue(null) },
    service: {
      findUnique: jest.fn().mockResolvedValue({
        id: 5,
        companyId: 90,
        duration: 30,
      }),
    },
    company: {
      findUnique: jest.fn().mockResolvedValue({
        openHour: 9,
        closeHour: 20,
        bookingConfig,
      }),
    },
    appointment: { findMany: jest.fn().mockResolvedValue([]) },
  });

  const makeSvc = async (prisma: any): Promise<AppointmentsService> => {
    const mod = await Test.createTestingModule({
      providers: [
        AppointmentsService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: { log: jest.fn() } },
        { provide: PlanLimitsService, useValue: { assertModule: jest.fn() } },
        { provide: PushService, useValue: { sendToUser: jest.fn() } },
        { provide: NotificationsService, useValue: { create: jest.fn() } },
        { provide: MailService, useValue: { sendAppointmentEmail: jest.fn() } },
        { provide: RealtimeService, useValue: { emit: jest.fn() } },
      ],
    }).compile();
    return mod.get(AppointmentsService);
  };

  it('un día marcado como cerrado no ofrece horarios', async () => {
    const svc = await makeSvc(
      buildPrisma({ weekHours: { '1': { open: 10, close: 12, closed: true } } }),
    );
    const res = await svc.getAvailability({
      barberId: 1,
      serviceId: 5,
      date: MONDAY,
    });
    expect(res.off).toBe(true);
    expect(res.reason).toBe('Cerrado ese día');
    expect(res.slots).toEqual([]);
  });

  it('respeta el horario propio del día (10:00–12:00)', async () => {
    const svc = await makeSvc(
      buildPrisma({ weekHours: { '1': { open: 10, close: 12, closed: false } } }),
    );
    const res = await svc.getAvailability({
      barberId: 1,
      serviceId: 5,
      date: MONDAY,
    });
    expect(res.off).toBe(false);
    // Rango 10–12, intervalos visibles cada 30 min con servicio de 30 min:
    // 10:00, 10:30, 11:00, 11:30 (la de 12:00 no cabe). → 4 franjas.
    expect(res.slots).toHaveLength(4);
  });

  it('sin horario por día usa el rango general open/close', async () => {
    const svc = await makeSvc(buildPrisma({}));
    const res = await svc.getAvailability({
      barberId: 1,
      serviceId: 5,
      date: MONDAY,
    });
    expect(res.off).toBe(false);
    // Rango general 9–20: hay muchas franjas disponibles.
    expect(res.slots.length).toBeGreaterThan(4);
  });

  // resolveBusinessHours es la fuente ÚNICA que comparten la disponibilidad y la
  // reserva pública: si se desconectara, las citas dejarían de respetar el
  // horario. Se prueba directamente para blindar esa conexión.
  describe('resolveBusinessHours (fuente compartida)', () => {
    let svc: AppointmentsService;
    beforeEach(async () => {
      svc = await makeSvc(buildPrisma({}));
    });

    it('usa el horario del día cuando está configurado', () => {
      const r = svc.resolveBusinessHours(
        { openHour: 9, closeHour: 20, bookingConfig: { weekHours: { '1': { open: 10, close: 14, closed: false } } } },
        MONDAY,
      );
      expect(r).toEqual({ closed: false, startHour: 10, endHour: 14 });
    });

    it('marca cerrado el día cerrado', () => {
      const r = svc.resolveBusinessHours(
        { bookingConfig: { weekHours: { '1': { open: 10, close: 14, closed: true } } } },
        MONDAY,
      );
      expect(r.closed).toBe(true);
    });

    it('cae al rango general cuando el día no está configurado', () => {
      const r = svc.resolveBusinessHours(
        { openHour: 8, closeHour: 19, bookingConfig: {} },
        MONDAY,
      );
      expect(r).toEqual({ closed: false, startHour: 8, endHour: 19 });
    });

    // Excepciones por fecha (días especiales): mandan sobre el horario semanal
    // solo ese día exacto, sin afectar a los demás.
    it('una excepción por fecha manda sobre el horario semanal ese día', () => {
      const r = svc.resolveBusinessHours(
        {
          bookingConfig: {
            weekHours: { '1': { open: 10, close: 14, closed: false } },
            dateOverrides: { [MONDAY]: { open: 8, close: 12, closed: false } },
          },
        },
        MONDAY,
      );
      expect(r).toEqual({ closed: false, startHour: 8, endHour: 12 });
    });

    it('una excepción por fecha puede cerrar un día que normalmente abre', () => {
      const r = svc.resolveBusinessHours(
        {
          bookingConfig: {
            weekHours: { '1': { open: 10, close: 14, closed: false } },
            dateOverrides: { [MONDAY]: { closed: true } },
          },
        },
        MONDAY,
      );
      expect(r.closed).toBe(true);
    });

    it('la excepción NO afecta a otras fechas (otro lunes sigue con el semanal)', () => {
      const r = svc.resolveBusinessHours(
        {
          bookingConfig: {
            weekHours: { '1': { open: 10, close: 14, closed: false } },
            dateOverrides: { '2027-01-11': { closed: true } },
          },
        },
        MONDAY, // 2027-01-04, distinto al de la excepción
      );
      expect(r).toEqual({ closed: false, startHour: 10, endHour: 14 });
    });

    it('la excepción de la SEDE manda sobre la general del mismo día', () => {
      const r = svc.resolveBusinessHours(
        {
          bookingConfig: {
            dateOverrides: { [MONDAY]: { closed: true } },
            localHours: {
              '5': {
                dateOverrides: { [MONDAY]: { open: 9, close: 13, closed: false } },
              },
            },
          },
        },
        MONDAY,
        5,
      );
      expect(r).toEqual({ closed: false, startHour: 9, endHour: 13 });
    });

    // Herencia General → sede: una sede SIN horario semanal propio usa el
    // general; una sede CON el suyo propio manda sobre el general.
    it('una sede sin horario propio HEREDA el horario general', () => {
      const r = svc.resolveBusinessHours(
        {
          bookingConfig: {
            weekHours: { '1': { open: 7, close: 20, closed: false } }, // general
            localHours: {
              // La sede 96 solo tiene días especiales, no horario semanal propio.
              '96': { dateOverrides: { '2027-02-01': { closed: true } } },
            },
          },
        },
        MONDAY,
        96,
      );
      expect(r).toEqual({ closed: false, startHour: 7, endHour: 20 });
    });

    it('una sede con horario propio MANDA sobre el general', () => {
      const r = svc.resolveBusinessHours(
        {
          bookingConfig: {
            weekHours: { '1': { open: 7, close: 20, closed: false } }, // general
            localHours: {
              '5': { weekHours: { '1': { open: 10, close: 20, closed: false } } },
            },
          },
        },
        MONDAY,
        5,
      );
      expect(r).toEqual({ closed: false, startHour: 10, endHour: 20 });
    });
  });
});
