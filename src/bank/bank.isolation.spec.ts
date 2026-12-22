import { Test } from '@nestjs/testing';
import { BankService } from './bank.service';
import { PrismaService } from '@/prisma.service';
import { PushService } from '@/push/push.service';
import { NotificationsService } from '@/notifications/notifications.service';

// Consignaciones por local: el token del SMS enruta la consignación a su sede;
// cada local solo ve/oye las suyas; el admin configura el token de su local.
describe('BankService · consignaciones por local', () => {
  const make = async (prisma: any): Promise<BankService> => {
    const mod = await Test.createTestingModule({
      providers: [
        BankService,
        { provide: PrismaService, useValue: prisma },
        { provide: PushService, useValue: { sendToCompanyRoles: jest.fn().mockResolvedValue(null) } },
        {
          provide: NotificationsService,
          useValue: { createForRoles: jest.fn().mockResolvedValue(null) },
        },
      ],
    }).compile();
    return mod.get(BankService);
  };

  it('el SMS con token de un local crea la consignación en ESA sede', async () => {
    const prisma: any = {
      localBankNotify: {
        findFirst: jest.fn().mockResolvedValue({
          localId: 2,
          company: { id: 1, name: 'Negocio', bankIdentifier: null },
        }),
      },
      bankProcessedEmail: { create: jest.fn().mockResolvedValue({}) },
      bankDeposit: { create: jest.fn().mockResolvedValue({ id: 9, amount: 50000 }) },
    };
    const svc = await make(prisma);
    await svc.receiveSms('tok-local-2', {
      text: 'Bancolombia: recibiste un pago de JUAN por $50.000',
      amount: 50000,
    });
    const data = prisma.bankDeposit.create.mock.calls[0][0].data;
    expect(data.localId).toBe(2);
    expect(data.companyId).toBe(1);
  });

  it('con LLAVE configurada, IGNORA el correo de Bancolombia que no la contiene', async () => {
    const prisma: any = {
      localBankNotify: { findFirst: jest.fn().mockResolvedValue(null) },
      company: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, name: 'EUROPEATVSTORE', bankIdentifier: '@europeatvstore' },
        ]),
      },
      bankProcessedEmail: { create: jest.fn().mockResolvedValue({}) },
      bankDeposit: { create: jest.fn().mockResolvedValue({ id: 9, amount: 50000 }) },
    };
    const svc = await make(prisma);
    const res = await svc.receiveSms('tok-empresa', {
      text: 'Bancolombia: OTRA EMPRESA, recibiste un pago de JUAN por $50.000 conectado a la llave @otraempresa el 01/01',
    });
    // No coincide con la llave: no se crea la consignación.
    expect(prisma.bankDeposit.create).not.toHaveBeenCalled();
    expect((res as any)?.data?.ignored).toBeTruthy();
  });

  it('con LLAVE configurada, ACEPTA el correo que sí la contiene', async () => {
    const prisma: any = {
      localBankNotify: { findFirst: jest.fn().mockResolvedValue(null) },
      company: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, name: 'EUROPEATVSTORE', bankIdentifier: '@europeatvstore' },
        ]),
      },
      bankProcessedEmail: { create: jest.fn().mockResolvedValue({}) },
      bankDeposit: { create: jest.fn().mockResolvedValue({ id: 9, amount: 50000 }) },
    };
    const svc = await make(prisma);
    await svc.receiveSms('tok-empresa', {
      text: 'Bancolombia: EUROPEATVSTORE, recibiste un pago de JUAN por $50.000 conectado a la llave @europeatvstore el 01/01',
    });
    expect(prisma.bankDeposit.create).toHaveBeenCalledTimes(1);
    expect(prisma.bankDeposit.create.mock.calls[0][0].data.companyId).toBe(1);
  });

  it('sin LLAVE configurada, mantiene el ruteo solo por token (acepta)', async () => {
    const prisma: any = {
      localBankNotify: { findFirst: jest.fn().mockResolvedValue(null) },
      company: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, name: 'Negocio', bankIdentifier: null },
        ]),
      },
      bankProcessedEmail: { create: jest.fn().mockResolvedValue({}) },
      bankDeposit: { create: jest.fn().mockResolvedValue({ id: 9, amount: 50000 }) },
    };
    const svc = await make(prisma);
    await svc.receiveSms('tok-empresa', {
      text: 'Bancolombia: recibiste un pago de JUAN por $50.000',
    });
    expect(prisma.bankDeposit.create).toHaveBeenCalledTimes(1);
  });

  it('un rol de sede solo lista las consignaciones de su local', async () => {
    const prisma: any = {
      local: { findFirst: jest.fn().mockResolvedValue({ id: 2, companyId: 1 }) },
      bankDeposit: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const svc = await make(prisma);
    await svc.list({ companyId: 1, id: 7, role: 'ADMIN', localId: 2 }, {});
    const where = prisma.bankDeposit.findMany.mock.calls[0][0].where;
    expect(where.localId).toEqual({ in: [2] });
  });

  it('el dueño ve las consignaciones de toda la empresa', async () => {
    const prisma: any = {
      bankDeposit: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const svc = await make(prisma);
    await svc.list({ companyId: 1, id: 1, role: 'SUPER_ADMIN' }, {});
    const where = prisma.bankDeposit.findMany.mock.calls[0][0].where;
    expect(where.localId).toBeUndefined();
  });

  it('el admin activa/ajusta el token de SU local', async () => {
    const prisma: any = {
      local: { findFirst: jest.fn().mockResolvedValue({ id: 2, companyId: 1 }) },
      localBankNotify: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
    };
    const svc = await make(prisma);
    const res = await svc.enable({ companyId: 1, id: 7, role: 'ADMIN', localId: 2 }, {});
    expect(prisma.localBankNotify.upsert).toHaveBeenCalled();
    const arg = prisma.localBankNotify.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ localId: 2 });
    expect((res.data as any).scope).toBe('local');
  });

  // ── Estado de SALUD (Fase 1): no solo activo/inactivo, sino si ENTRA algo ──
  const owner = { companyId: 1, id: 1, role: 'SUPER_ADMIN' };
  const healthPrisma = ({ enabled, lastDepositAt, invalid }: any): any => ({
    company: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ bankNotifyEnabled: enabled, bankNotifyToken: 'tok' }),
    },
    bankDeposit: {
      findFirst: jest
        .fn()
        .mockResolvedValue(lastDepositAt ? { createdAt: lastDepositAt } : null),
    },
    bankInvalidHit: {
      findFirst: jest
        .fn()
        .mockResolvedValue(invalid ? { hits: invalid, lastSeenAt: new Date() } : null),
    },
  });

  it('salud: activo y con consignación reciente → ok', async () => {
    const svc = await make(healthPrisma({ enabled: true, lastDepositAt: new Date() }));
    const res = await svc.health(owner);
    expect((res.data as any).status).toBe('ok');
  });

  it('salud: activo pero sin recibir hace semanas → en_riesgo', async () => {
    const old = new Date(Date.now() - 27 * 86400000);
    const svc = await make(healthPrisma({ enabled: true, lastDepositAt: old }));
    const res = await svc.health(owner);
    expect((res.data as any).status).toBe('en_riesgo');
    expect((res.data as any).daysSinceLast).toBeGreaterThanOrEqual(3);
  });

  it('salud: el ayudante sigue pegándole a la llave vieja → roto', async () => {
    const svc = await make(
      healthPrisma({ enabled: true, lastDepositAt: new Date(), invalid: 5 }),
    );
    const res = await svc.health(owner);
    expect((res.data as any).status).toBe('roto');
  });

  it('salud: activo pero nunca ha recibido → nunca', async () => {
    const svc = await make(healthPrisma({ enabled: true, lastDepositAt: null }));
    const res = await svc.health(owner);
    expect((res.data as any).status).toBe('nunca');
  });

  it('salud: desactivado → off', async () => {
    const svc = await make(healthPrisma({ enabled: false, lastDepositAt: null }));
    const res = await svc.health(owner);
    expect((res.data as any).status).toBe('off');
  });

  // ── Verificación REAL del enlace (Fase 5): ¿entró algo con el token actual? ──
  const verifyPrisma = (deposit: any): any => ({
    bankDeposit: { findFirst: jest.fn().mockResolvedValue(deposit) },
  });

  it('verify: hay una consignación real después de "since" → verificado', async () => {
    const svc = await make(
      verifyPrisma({ id: 9, amount: 1000, senderName: 'ANA', createdAt: new Date() }),
    );
    const res = await svc.verify(owner, { since: Date.now() - 1000 });
    expect((res.data as any).verified).toBe(true);
    expect((res.data as any).deposit.id).toBe(9);
  });

  it('verify: no ha entrado nada aún → pendiente', async () => {
    const svc = await make(verifyPrisma(null));
    const res = await svc.verify(owner, { since: String(Date.now()) });
    expect((res.data as any).verified).toBe(false);
    expect((res.data as any).deposit).toBeNull();
  });

  it('verify: sin "since" válido → error', async () => {
    const svc = await make(verifyPrisma(null));
    await expect(svc.verify(owner, {})).rejects.toThrow();
    await expect(svc.verify(owner, { since: 'abc' })).rejects.toThrow();
  });

  it('verify: la consulta excluye la consignación de prueba y filtra por fecha', async () => {
    const prisma = verifyPrisma(null);
    const svc = await make(prisma);
    await svc.verify(owner, { since: Date.now() });
    const where = prisma.bankDeposit.findFirst.mock.calls[0][0].where;
    expect(where.NOT.raw.startsWith).toContain('prueba');
    expect(where.createdAt.gt).toBeInstanceOf(Date);
  });
});
