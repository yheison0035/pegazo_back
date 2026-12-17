import { SupportService } from './support.service';

// Verifica que cuando un negocio escribe a soporte, se avisa por push al
// SUPER_PLATFORM_ADMIN con el nombre y el tipo del negocio.
describe('SupportService · aviso al superplatform', () => {
  const flush = () => new Promise((r) => setImmediate(r));

  function build() {
    const prisma: any = {
      supportMessage: {
        create: jest.fn().mockResolvedValue({ id: 10 }),
      },
      company: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ name: 'La Maza de Samy', type: 'BARBERIA' }),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 1 }, { id: 2 }]),
      },
    };
    const notifications: any = { createForRoles: jest.fn() };
    const push: any = { sendToUsers: jest.fn().mockResolvedValue(undefined) };
    const service = new SupportService(prisma, notifications, push);
    return { service, prisma, push };
  }

  it('hace push a los SUPER_PLATFORM_ADMIN con nombre y tipo del negocio', async () => {
    const { service, prisma, push } = build();
    const res = await service.clientSend(
      { id: 5, companyId: 7, name: 'Samy' },
      'Hola, quiero activar mi negocio',
    );
    expect(res.success).toBe(true);
    await flush();

    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { role: 'SUPER_PLATFORM_ADMIN' },
      select: { id: true },
    });
    expect(push.sendToUsers).toHaveBeenCalledTimes(1);
    const [ids, payload] = push.sendToUsers.mock.calls[0];
    expect(ids).toEqual([1, 2]);
    expect(payload.title).toContain('La Maza de Samy');
    expect(payload.title).toContain('BARBERIA');
    expect(payload.body).toContain('Hola, quiero activar');
    expect(payload.url).toBe('/platform/support');
    expect(payload.tag).toBe('support-admin-7');
  });

  it('no rompe el mensaje del cliente si el push falla', async () => {
    const { service, push } = build();
    push.sendToUsers.mockRejectedValueOnce(new Error('sin suscripcion'));
    const res = await service.clientSend(
      { id: 5, companyId: 7, name: 'Samy' },
      'otra prueba',
    );
    expect(res.success).toBe(true);
    await flush();
    expect(push.sendToUsers).toHaveBeenCalled();
  });

  it('usas el preview de imagen cuando no hay texto', async () => {
    const { service, push } = build();
    const res = await service.clientSend(
      { id: 5, companyId: 7, name: 'Samy' },
      '',
      'https://img/x.png',
    );
    expect(res.success).toBe(true);
    await flush();
    const [, payload] = push.sendToUsers.mock.calls[0];
    expect(payload.body).toBe('📷 Imagen');
  });
});
