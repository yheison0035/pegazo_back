import * as crypto from 'crypto';
import {
  WhatsappBotService,
  buildWhatsappMessage,
} from './whatsapp-bot.service';

// Firma del webhook (seguridad) y armado del mensaje de Meta. Puro, sin red.

describe('WhatsappBotService · verifySignature', () => {
  const OLD = process.env;
  let svc: WhatsappBotService;

  beforeEach(() => {
    process.env = { ...OLD };
    svc = new WhatsappBotService();
  });
  afterEach(() => {
    process.env = OLD;
  });

  function sign(body: Buffer, secret: string): string {
    return (
      'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex')
    );
  }

  it('acepta una firma valida y rechaza una invalida', () => {
    process.env.WHATSAPP_BOT_APP_SECRET = 'shh';
    const body = Buffer.from('{"a":1}');
    expect(svc.verifySignature(body, sign(body, 'shh'))).toBe(true);
    expect(svc.verifySignature(body, sign(body, 'otra'))).toBe(false);
    expect(svc.verifySignature(body, undefined)).toBe(false);
  });

  it('sin secreto en PRODUCCION: rechaza (fail-closed)', () => {
    delete process.env.WHATSAPP_BOT_APP_SECRET;
    process.env.NODE_ENV = 'production';
    delete process.env.WHATSAPP_BOT_ALLOW_UNSIGNED;
    expect(svc.verifySignature(Buffer.from('x'), 'sha256=lo-que-sea')).toBe(
      false,
    );
  });

  it('sin secreto en produccion pero con WHATSAPP_BOT_ALLOW_UNSIGNED=1: permite', () => {
    delete process.env.WHATSAPP_BOT_APP_SECRET;
    process.env.NODE_ENV = 'production';
    process.env.WHATSAPP_BOT_ALLOW_UNSIGNED = '1';
    expect(svc.verifySignature(Buffer.from('x'), undefined)).toBe(true);
  });

  it('sin secreto fuera de produccion: permite (para pruebas locales)', () => {
    delete process.env.WHATSAPP_BOT_APP_SECRET;
    process.env.NODE_ENV = 'test';
    expect(svc.verifySignature(Buffer.from('x'), undefined)).toBe(true);
  });
});

describe('buildWhatsappMessage', () => {
  it('sin opciones arma un texto plano', () => {
    const m = buildWhatsappMessage('573001112233', { text: 'hola' }) as any;
    expect(m.type).toBe('text');
    expect(m.text.body).toBe('hola');
  });

  it('<=3 opciones arma botones; >3 u opcion lista arma lista', () => {
    const btn = buildWhatsappMessage('57300', {
      text: 't',
      options: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
    }) as any;
    expect(btn.interactive.type).toBe('button');

    const list = buildWhatsappMessage('57300', {
      text: 't',
      options: Array.from({ length: 5 }, (_, i) => ({
        id: `o${i}`,
        label: `Op ${i}`,
      })),
    }) as any;
    expect(list.interactive.type).toBe('list');
  });
});
