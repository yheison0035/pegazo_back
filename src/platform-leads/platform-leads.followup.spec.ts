import { PlatformLeadsService } from './platform-leads.service';
import {
  ACCOUNT_FOLLOWUP_TEXT,
  HANDOFF_PENDING_TEXT,
} from './conversation-engine';

// Anti-repeticion del acuse cuando un lead YA FINALIZADO (DONE) vuelve a
// escribir: una sola vez por tanda de actividad; si sigue escribiendo seguido el
// bot calla; tras un lapso de inactividad, acusa de nuevo.
function makeService(leadOverrides: Record<string, any> = {}) {
  const updateMock = jest.fn().mockResolvedValue({ id: 7 });
  const lead = {
    id: 7,
    phone: '573001112233',
    status: 'CALIFICADO',
    step: 'DONE',
    escalated: false,
    escalationReason: null,
    profile: { companyId: 999 },
    lastInboundAt: new Date(),
    remindedAt: null,
    ...leadOverrides,
  };
  const prisma = {
    platformLead: {
      findUnique: jest.fn().mockResolvedValue(lead),
      update: updateMock,
    },
  };
  const svc = new PlatformLeadsService(
    prisma as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { svc, updateMock };
}

/** Mensajes OUT creados en la llamada a update (el acuse, si lo hubo). */
function outTexts(updateMock: jest.Mock): string[] {
  const create = updateMock.mock.calls[0]?.[0]?.data?.messages?.create ?? [];
  return create.filter((m: any) => m.direction === 'OUT').map((m: any) => m.text);
}

describe('PlatformLeadsService · acuse post-finalizacion (anti-repeticion)', () => {
  const minsAgo = (m: number) => new Date(Date.now() - m * 60_000);

  it('primer mensaje tras crear la cuenta (remindedAt null): acusa y marca remindedAt', async () => {
    const { svc, updateMock } = makeService({ remindedAt: null });
    const out = await svc.handleInbound('573001112233', { text: 'Hola' });

    expect(out.reply?.text).toBe(ACCOUNT_FOLLOWUP_TEXT);
    expect(updateMock.mock.calls[0][0].data.remindedAt).toBeInstanceOf(Date);
    expect(outTexts(updateMock)).toEqual([ACCOUNT_FOLLOWUP_TEXT]);
  });

  it('mensaje seguido en la misma tanda (ya acusado, sin lapso): el bot CALLA', async () => {
    const { svc, updateMock } = makeService({
      remindedAt: minsAgo(1),
      lastInboundAt: minsAgo(1),
    });
    const out = await svc.handleInbound('573001112233', { text: 'otra cosa' });

    expect(out.reply).toBeNull();
    // No vuelve a tocar remindedAt ni crea un OUT: solo guarda el entrante.
    expect(updateMock.mock.calls[0][0].data.remindedAt).toBeUndefined();
    expect(outTexts(updateMock)).toEqual([]);
  });

  it('vuelve a escribir tras un lapso de inactividad (> umbral): acusa de nuevo', async () => {
    const { svc, updateMock } = makeService({
      remindedAt: minsAgo(180),
      lastInboundAt: minsAgo(180),
    });
    const out = await svc.handleInbound('573001112233', { text: 'sigo aqui' });

    expect(out.reply?.text).toBe(ACCOUNT_FOLLOWUP_TEXT);
    expect(updateMock.mock.calls[0][0].data.remindedAt).toBeInstanceOf(Date);
    expect(outTexts(updateMock)).toEqual([ACCOUNT_FOLLOWUP_TEXT]);
  });

  it('DONE sin cuenta (aprovisionamiento fallo): primer acuse usa el texto de "una persona te atiende"', async () => {
    const { svc } = makeService({ profile: {}, remindedAt: null });
    const out = await svc.handleInbound('573001112233', { text: 'Hola' });
    expect(out.reply?.text).toBe(HANDOFF_PENDING_TEXT);
  });
});
