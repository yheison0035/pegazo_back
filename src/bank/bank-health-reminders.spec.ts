import { Test } from '@nestjs/testing';
import { BankHealthRemindersService } from './bank-health-reminders.service';
import { PrismaService } from '@/prisma.service';
import { MailService } from '@/mail/mail.service';
import { NotificationsService } from '@/notifications/notifications.service';

// Aviso proactivo de salud de consignaciones: debe avisar cuando el canal se
// rompe (enlace viejo) o lleva días sin recibir, UNA sola vez por empresa, y
// callarse si ya se avisó hace poco o si todo va bien.
describe('BankHealthRemindersService · checkAll', () => {
  const DAY = 86400000;

  const build = async (prisma: any) => {
    const notifications = { createForRoles: jest.fn().mockResolvedValue(null) };
    const mail = { sendBankHealthAlert: jest.fn().mockResolvedValue(null) };
    const mod = await Test.createTestingModule({
      providers: [
        BankHealthRemindersService,
        { provide: PrismaService, useValue: prisma },
        { provide: MailService, useValue: mail },
        { provide: NotificationsService, useValue: notifications },
      ],
    }).compile();
    return { svc: mod.get(BankHealthRemindersService), notifications, mail };
  };

  // Prisma falso: una empresa con token de empresa activo y sin sedes.
  const prismaFor = (opts: {
    email?: string | null;
    invalidHit?: boolean;
    lastDepositDaysAgo?: number | null;
    alertedDaysAgo?: number | null;
  }) => ({
    company: {
      findMany: jest.fn().mockResolvedValue([
        { id: 1, name: 'Negocio', email: opts.email === undefined ? 'd@example.com' : opts.email },
      ]),
    },
    localBankNotify: { findMany: jest.fn().mockResolvedValue([]) },
    bankInvalidHit: {
      findFirst: jest.fn().mockResolvedValue(opts.invalidHit ? { id: 1 } : null),
    },
    bankDeposit: {
      findFirst: jest.fn().mockResolvedValue(
        opts.lastDepositDaysAgo == null
          ? null
          : { createdAt: new Date(Date.now() - opts.lastDepositDaysAgo * DAY) },
      ),
    },
    notification: {
      findFirst: jest.fn().mockResolvedValue(
        opts.alertedDaysAgo == null
          ? null
          : { createdAt: new Date(Date.now() - opts.alertedDaysAgo * DAY) },
      ),
    },
  });

  it('avisa (campana + correo) cuando el canal está roto (enlace viejo)', async () => {
    const prisma = prismaFor({ invalidHit: true });
    const { svc, notifications, mail } = await build(prisma);
    const res = await svc.checkAll();
    expect(res.alerted).toBe(1);
    expect(notifications.createForRoles).toHaveBeenCalledTimes(1);
    const payload = notifications.createForRoles.mock.calls[0][2];
    expect(payload.type).toBe('BANK_HEALTH');
    expect(mail.sendBankHealthAlert).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'd@example.com', problem: 'roto' }),
    );
  });

  it('avisa en_riesgo cuando lleva varios días sin recibir', async () => {
    const prisma = prismaFor({ lastDepositDaysAgo: 10 });
    const { svc, notifications, mail } = await build(prisma);
    const res = await svc.checkAll();
    expect(res.alerted).toBe(1);
    expect(mail.sendBankHealthAlert).toHaveBeenCalledWith(
      expect.objectContaining({ problem: 'en_riesgo', daysSinceLast: 10 }),
    );
    expect(notifications.createForRoles).toHaveBeenCalledTimes(1);
  });

  it('NO avisa cuando todo va bien (consignación reciente)', async () => {
    const prisma = prismaFor({ lastDepositDaysAgo: 0 });
    const { svc, notifications, mail } = await build(prisma);
    const res = await svc.checkAll();
    expect(res.alerted).toBe(0);
    expect(notifications.createForRoles).not.toHaveBeenCalled();
    expect(mail.sendBankHealthAlert).not.toHaveBeenCalled();
  });

  it('NO repite el aviso si ya se avisó hace pocos días (anti-spam)', async () => {
    const prisma = prismaFor({ invalidHit: true, alertedDaysAgo: 2 });
    const { svc, notifications } = await build(prisma);
    const res = await svc.checkAll();
    expect(res.alerted).toBe(0);
    expect(notifications.createForRoles).not.toHaveBeenCalled();
  });

  it('vuelve a avisar si el último aviso ya es viejo (pasó el throttle)', async () => {
    const prisma = prismaFor({ invalidHit: true, alertedDaysAgo: 30 });
    const { svc, notifications } = await build(prisma);
    const res = await svc.checkAll();
    expect(res.alerted).toBe(1);
    expect(notifications.createForRoles).toHaveBeenCalledTimes(1);
  });

  it('avisa por campana aunque la empresa no tenga correo', async () => {
    const prisma = prismaFor({ invalidHit: true, email: null });
    const { svc, notifications, mail } = await build(prisma);
    const res = await svc.checkAll();
    expect(res.alerted).toBe(1);
    expect(notifications.createForRoles).toHaveBeenCalledTimes(1);
    expect(mail.sendBankHealthAlert).not.toHaveBeenCalled();
  });
});
