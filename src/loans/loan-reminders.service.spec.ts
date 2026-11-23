import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { LoanRemindersService } from './loan-reminders.service';
import { LoansService, dateOnlyUTC } from './loans.service';
import { PrismaService } from '@/prisma.service';
import { MailService } from '@/mail/mail.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { PushService } from '@/push/push.service';

// Recordatorios y alertas de préstamos con todo simulado (sin BD ni correo real).
describe('LoanRemindersService', () => {
  const OWNER = { id: 1, name: 'Dueña', role: 'SUPER_ADMIN', companyId: 10 };
  const d = (days: number) => { const x = dateOnlyUTC(); x.setUTCDate(x.getUTCDate() + days); return x; };
  const loan = (over: any = {}) => ({
    id: 100, code: 'PR-000001', status: 'DESEMBOLSADO', companyId: 10, collectorId: 7, moraRate: 3, graceDays: 0, reminderSentAt: null,
    customer: { id: 5, name: 'Laura', email: 'laura@example.com' },
    installments: [
      { id: 1, number: 1, dueDate: d(-30), capital: 100000, interest: 10000, capitalPaid: 100000, interestPaid: 10000, moraPaid: 0 },
      { id: 2, number: 2, dueDate: d(-5), capital: 100000, interest: 10000, capitalPaid: 90000, interestPaid: 10000, moraPaid: 0 }, // vencida, le faltan 10.000 + mora
      { id: 3, number: 3, dueDate: d(0), capital: 100000, interest: 10000, capitalPaid: 0, interestPaid: 0, moraPaid: 0 }, // vence HOY: 110.000
    ],
    ...over,
  });

  const make = async (over: any = {}) => {
    const prisma: any = {
      company: { findUnique: jest.fn().mockResolvedValue({ id: 10, name: 'Financiera', type: 'FINANCIERA', enabledModules: [], loanSettings: null, status: 'ACTIVO' }), findMany: jest.fn().mockResolvedValue([{ id: 10, name: 'Financiera', status: 'ACTIVO' }]) },
      businessTypeConfig: { findUnique: jest.fn().mockResolvedValue({ active: true, modules: ['prestamos'] }) },
      loan: { findFirst: jest.fn().mockResolvedValue(loan()), findMany: jest.fn().mockResolvedValue([loan()]), groupBy: jest.fn().mockResolvedValue([{ companyId: 10 }]), update: jest.fn().mockResolvedValue({}) },
      ...over.prisma,
    };
    const mail = { sendCreditReminder: jest.fn().mockResolvedValue({ ok: true, via: 'resend' }), ...over.mail };
    const notifications = { create: jest.fn().mockResolvedValue({}), createForRoles: jest.fn().mockResolvedValue({ count: 1 }) };
    const push = { sendToUsers: jest.fn().mockResolvedValue(undefined), sendToCompanyRoles: jest.fn().mockResolvedValue(undefined) };
    const mod = await Test.createTestingModule({
      providers: [
        LoanRemindersService,
        { provide: PrismaService, useValue: prisma },
        { provide: MailService, useValue: mail },
        { provide: NotificationsService, useValue: notifications },
        { provide: PushService, useValue: push },
        { provide: LoansService, useValue: { assertLoansEnabled: jest.fn(), getSettings: jest.fn().mockResolvedValue({ remindersEnabled: true, reminderDaysBefore: 1, alertsEnabled: true }) } },
      ],
    }).compile();
    return { svc: mod.get(LoanRemindersService), prisma, mail, notifications, push };
  };

  it('"Recordar ahora" envía el correo como préstamo y marca reminderSentAt', async () => {
    const { svc, mail, prisma } = await make();
    const r = await svc.sendNow(OWNER, 100);
    expect(r.data.to).toBe('laura@example.com');
    expect(mail.sendCreditReminder.mock.calls[0][0]).toMatchObject({ kind: 'préstamo', saleCode: 'PR-000001', overdue: true });
    expect(prisma.loan.update).toHaveBeenCalled();
  });

  it('si el proveedor de correo falla responde 400 con el motivo (no 500) y no marca enviado', async () => {
    const { svc, prisma } = await make({ mail: { sendCreditReminder: jest.fn().mockRejectedValue(new Error('dominio inválido')) } });
    await expect(svc.sendNow(OWNER, 100)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.sendNow(OWNER, 100)).rejects.toThrow(/dominio inválido/);
    expect(prisma.loan.update).not.toHaveBeenCalled();
  });

  it('sin correo del cliente no intenta enviar', async () => {
    const { svc, mail } = await make({ prisma: { loan: { findFirst: jest.fn().mockResolvedValue(loan({ customer: { id: 5, name: 'Laura', email: null } })), update: jest.fn() } } });
    await expect(svc.sendNow(OWNER, 100)).rejects.toThrow(/no tiene correo/);
    expect(mail.sendCreditReminder).not.toHaveBeenCalled();
  });

  it('alerta interna: avisa al dueño y al cobrador con lo vencido y la cuota de HOY (no la más vieja)', async () => {
    const { svc, notifications, push } = await make();
    await svc.runInternalAlerts();
    const owner = notifications.createForRoles.mock.calls[0];
    expect(owner[1]).toEqual(['SUPER_ADMIN', 'ADMIN']);
    expect(owner[2].body).toMatch(/1 en mora/);
    expect(owner[2].body).toMatch(/1 cuota vence hoy \(\$110\.000\)/);
    const col = notifications.create.mock.calls[0];
    expect(col[1]).toBe(7);
    expect(col[2].body).toMatch(/1 por cobrar hoy \(\$110\.000\)/);
    expect(push.sendToUsers).toHaveBeenCalledWith([7], expect.objectContaining({ tag: 'loans-route' }));
  });

  it('recordatorio diario: envía a la cuota vencida y respeta el antispam', async () => {
    const { svc, mail, prisma } = await make();
    await svc.runCustomerReminders();
    expect(mail.sendCreditReminder).toHaveBeenCalledTimes(1);
    expect(prisma.loan.update.mock.calls[0][0].data.reminderSentAt).toBeInstanceOf(Date);
    // Ya enviado hace 1 día → no repite.
    const recent = await make({ prisma: { loan: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([loan({ reminderSentAt: new Date() })]), groupBy: jest.fn().mockResolvedValue([{ companyId: 10 }]), update: jest.fn() } } });
    await recent.svc.runCustomerReminders();
    expect(recent.mail.sendCreditReminder).not.toHaveBeenCalled();
  });
});
