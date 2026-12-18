import { PlatformLeadsWebhookController } from './platform-leads-webhook.controller';

// Prueba el blindaje anti-duplicado del webhook: la comprobacion previa
// (isDuplicate) y la red de seguridad del indice @unique (P2002) ante los
// reintentos de Meta, mas el flujo normal (reply + mensajes sueltos).
describe('PlatformLeadsWebhookController (dedup)', () => {
  function build(overrides: { leads?: any; wa?: any } = {}) {
    const leads = {
      isDuplicate: jest.fn().mockResolvedValue(false),
      handleInbound: jest.fn(),
      getNotifyNumber: jest.fn().mockResolvedValue(null),
      ...overrides.leads,
    };
    const wa = {
      sendReply: jest.fn().mockResolvedValue(true),
      sendText: jest.fn().mockResolvedValue(true),
      ...overrides.wa,
    };
    const controller = new PlatformLeadsWebhookController(
      leads as any,
      wa as any,
    );
    return { controller, leads, wa };
  }

  const inbound = { from: '573001112233', id: 'wamid.ABC', type: 'text', text: { body: 'hola' } };

  it('ignora el mensaje si isDuplicate lo detecta (no procesa ni responde)', async () => {
    const { controller, leads, wa } = build({
      leads: { isDuplicate: jest.fn().mockResolvedValue(true) },
    });
    await (controller as any).handleOne(inbound);
    expect(leads.handleInbound).not.toHaveBeenCalled();
    expect(wa.sendReply).not.toHaveBeenCalled();
  });

  it('traga el P2002 de la carrera (otro reintento ya insertó) sin responder ni lanzar', async () => {
    const { controller, leads, wa } = build({
      leads: {
        handleInbound: jest.fn().mockRejectedValue({ code: 'P2002' }),
      },
    });
    await expect((controller as any).handleOne(inbound)).resolves.toBeUndefined();
    expect(wa.sendReply).not.toHaveBeenCalled();
    expect(wa.sendText).not.toHaveBeenCalled();
  });

  it('propaga cualquier otro error (no es un duplicado)', async () => {
    const { controller } = build({
      leads: {
        handleInbound: jest.fn().mockRejectedValue({ code: 'P2003' }),
      },
    });
    await expect((controller as any).handleOne(inbound)).rejects.toMatchObject({
      code: 'P2003',
    });
  });

  it('flujo normal: envía la respuesta del bot y los mensajes sueltos (contraseña)', async () => {
    const { controller, leads, wa } = build({
      leads: {
        handleInbound: jest.fn().mockResolvedValue({
          leadId: 1,
          reply: { text: 'Listo, tu cuenta quedó creada' },
          terminal: false,
          status: 'EN_CURSO',
          extraMessages: ['claveSuperSecreta'],
        }),
      },
    });
    await (controller as any).handleOne(inbound);
    expect(leads.handleInbound).toHaveBeenCalledWith(
      inbound.from,
      { text: 'hola' },
      inbound.id,
    );
    expect(wa.sendReply).toHaveBeenCalledWith(inbound.from, {
      text: 'Listo, tu cuenta quedó creada',
    });
    expect(wa.sendText).toHaveBeenCalledWith(inbound.from, 'claveSuperSecreta');
  });
});
