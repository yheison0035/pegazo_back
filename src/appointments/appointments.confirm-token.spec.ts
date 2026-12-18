import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AppointmentsService } from './appointments.service';

// Flujo público de confirmación de cita por token (el cliente abre el enlace del
// WhatsApp). No requiere Nest DI: se instancia el servicio con dobles.
function makeService(prisma: any) {
  const realtime = { emit: jest.fn() };
  const svc = new AppointmentsService(
    prisma,
    { log: jest.fn(), diff: jest.fn() } as any,
    { assertModule: jest.fn() } as any,
    { sendToUser: jest.fn() } as any,
    { create: jest.fn() } as any,
    { sendAppointmentEmail: jest.fn() } as any,
    realtime as any,
    undefined,
  );
  return { svc, realtime };
}

describe('AppointmentsService · confirmación por token', () => {
  it('token vacío → BadRequest', async () => {
    const { svc } = makeService({});
    await expect(svc.confirmAppointmentByToken('')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('token desconocido → NotFound', async () => {
    const prisma: any = {
      appointment: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const { svc } = makeService(prisma);
    await expect(svc.confirmAppointmentByToken('abc')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('cita PENDIENTE: confirma, pasa a CONFIRMADA y avisa en tiempo real', async () => {
    const prisma: any = {
      appointment: {
        findUnique: jest.fn().mockResolvedValue({
          id: 5,
          clientConfirmed: false,
          status: 'PENDIENTE',
          companyId: 90,
        }),
        update: jest.fn().mockResolvedValue({ id: 5 }),
      },
    };
    const { svc, realtime } = makeService(prisma);
    const r = await svc.confirmAppointmentByToken('tok');
    expect(prisma.appointment.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: { clientConfirmed: true, status: 'CONFIRMADA' },
    });
    expect(realtime.emit).toHaveBeenCalledWith(90, 'appointments', 'update');
    expect(r).toEqual({ success: true, alreadyConfirmed: false });
  });

  it('cita ya confirmada: idempotente, no vuelve a actualizar', async () => {
    const prisma: any = {
      appointment: {
        findUnique: jest.fn().mockResolvedValue({
          id: 5,
          clientConfirmed: true,
          status: 'CONFIRMADA',
          companyId: 90,
        }),
        update: jest.fn(),
      },
    };
    const { svc, realtime } = makeService(prisma);
    const r = await svc.confirmAppointmentByToken('tok');
    expect(prisma.appointment.update).not.toHaveBeenCalled();
    expect(realtime.emit).not.toHaveBeenCalled();
    expect(r).toEqual({ success: true, alreadyConfirmed: true });
  });

  it('cita CONFIRMADA sin clientConfirmed: marca confirmado sin tocar el estado', async () => {
    const prisma: any = {
      appointment: {
        findUnique: jest.fn().mockResolvedValue({
          id: 5,
          clientConfirmed: false,
          status: 'CONFIRMADA',
          companyId: 90,
        }),
        update: jest.fn().mockResolvedValue({ id: 5 }),
      },
    };
    const { svc } = makeService(prisma);
    await svc.confirmAppointmentByToken('tok');
    expect(prisma.appointment.update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: { clientConfirmed: true },
    });
  });

  it('resumen por token arma nombre de negocio y lugar', async () => {
    const prisma: any = {
      appointment: {
        findUnique: jest.fn().mockResolvedValue({
          id: 5,
          clientConfirmed: false,
          status: 'PENDIENTE',
          companyId: 90,
          startTime: '10:00 a. m.',
          date: new Date('2026-12-20T00:00:00Z'),
          service: { name: 'Corte' },
          barber: { name: 'Luis' },
          local: { name: 'Centro', address: 'Cra 1 #2-3' },
          customer: { name: 'Ana' },
          company: { name: 'Barbería X', logo: null, primaryColor: '#111' },
        }),
      },
      local: { count: jest.fn().mockResolvedValue(2) },
    };
    const { svc } = makeService(prisma);
    const r: any = await svc.getAppointmentSummaryByToken('tok');
    // 2 sedes → usa el nombre del LOCAL como negocio.
    expect(r.business.name).toBe('Centro');
    expect(r.appointment.place).toBe('Centro · Cra 1 #2-3');
    expect(r.appointment.service).toBe('Corte');
    expect(r.alreadyConfirmed).toBe(false);
  });
});
