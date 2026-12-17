import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { BotReply } from './conversation-engine';

/**
 * Transporte del bot de captación sobre la WhatsApp Cloud API de Meta.
 *
 * Usa credenciales DEDICADAS (número aparte del OTP/pedidos), por env:
 *   WHATSAPP_BOT_TOKEN        token permanente (System User)
 *   WHATSAPP_BOT_PHONE_ID     phone_number_id del número del bot
 *   WHATSAPP_BOT_VERIFY_TOKEN cadena propia para verificar el webhook (GET)
 *   WHATSAPP_BOT_APP_SECRET   secreto de la app, para validar la firma (POST)
 *   WHATSAPP_BOT_NOTIFY_TO    (opcional) número al que avisar leads calientes
 *   WHATSAPP_API_VERSION      (opcional) por defecto v20.0
 *
 * El bot responde dentro de la ventana de 24h de atención al cliente (el cliente
 * inició), así que envía mensajes libres (texto/interactivos), no plantillas.
 */
/** Arma el cuerpo del mensaje de WhatsApp a partir de un BotReply. Pura y
 * exportada para poder probarla sin red. Aplica los límites de Meta:
 * título de botón <=20, título de fila de lista <=24, hasta 3 botones / 10 filas. */
export function buildWhatsappMessage(
  to: string,
  reply: BotReply,
): Record<string, unknown> {
  const base = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
  };
  const opts = reply.options || [];
  if (!opts.length) {
    return {
      ...base,
      type: 'text',
      text: { preview_url: false, body: reply.text },
    };
  }
  const asList = reply.optionsStyle === 'list' || opts.length > 3;
  if (!asList) {
    return {
      ...base,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: reply.text },
        action: {
          buttons: opts.slice(0, 3).map((o) => ({
            type: 'reply',
            reply: { id: o.id, title: o.label.slice(0, 20) },
          })),
        },
      },
    };
  }
  return {
    ...base,
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: reply.text },
      action: {
        button: 'Ver opciones',
        sections: [
          {
            title: 'Opciones',
            rows: opts.slice(0, 10).map((o) => ({
              id: o.id,
              title: o.label.slice(0, 24),
              ...(o.label.length > 24
                ? { description: o.label.slice(0, 72) }
                : {}),
            })),
          },
        ],
      },
    },
  };
}

@Injectable()
export class WhatsappBotService {
  private readonly logger = new Logger(WhatsappBotService.name);

  get configured(): boolean {
    return !!(
      process.env.WHATSAPP_BOT_TOKEN && process.env.WHATSAPP_BOT_PHONE_ID
    );
  }
  get verifyToken(): string {
    return process.env.WHATSAPP_BOT_VERIFY_TOKEN || '';
  }
  /** Phone number ID del número del bot. Se usa para que el webhook ignore
   * mensajes dirigidos a OTROS números de la misma cuenta (p. ej. pedidos). */
  get botPhoneId(): string {
    return process.env.WHATSAPP_BOT_PHONE_ID || '';
  }
  private get apiVersion(): string {
    return process.env.WHATSAPP_API_VERSION || 'v20.0';
  }

  /** Valida la firma HMAC-SHA256 que Meta envía en X-Hub-Signature-256.
   *
   * Sin secreto configurado: en PRODUCCION se RECHAZA (fail-closed), porque un
   * webhook publico sin firma lo puede invocar cualquiera. Fuera de produccion
   * (o con WHATSAPP_BOT_ALLOW_UNSIGNED=1 como escape hatch temporal) se permite,
   * para poder probar en local sin el secreto. */
  verifySignature(rawBody: Buffer | undefined, header?: string): boolean {
    const secret = process.env.WHATSAPP_BOT_APP_SECRET;
    if (!secret) {
      const allowUnsigned =
        process.env.NODE_ENV !== 'production' ||
        ['1', 'true', 'yes'].includes(
          String(process.env.WHATSAPP_BOT_ALLOW_UNSIGNED || '').toLowerCase(),
        );
      if (allowUnsigned) {
        this.logger.warn(
          'WHATSAPP_BOT_APP_SECRET sin configurar: firma NO validada (permitido fuera de produccion o por WHATSAPP_BOT_ALLOW_UNSIGNED).',
        );
        return true;
      }
      this.logger.error(
        'WHATSAPP_BOT_APP_SECRET sin configurar en produccion: se RECHAZA el webhook. Configura el secreto o WHATSAPP_BOT_ALLOW_UNSIGNED=1 de forma temporal.',
      );
      return false;
    }
    if (!header || !rawBody) return false;
    const expected =
      'sha256=' +
      crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    try {
      return crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
    } catch {
      return false;
    }
  }

  /** Envía una respuesta del bot. Nunca lanza; devuelve true si Meta la aceptó. */
  async sendReply(to: string, reply: BotReply): Promise<boolean> {
    // Meta rechaza textos vacíos; evitamos un envío que parecería "bot caído".
    if (!reply?.text?.trim()) {
      this.logger.warn('Respuesta del bot sin texto: no se envía');
      return false;
    }
    return this.post(buildWhatsappMessage(to, reply));
  }

  /** Envía un texto simple (p. ej. aviso interno al equipo). */
  async sendText(to: string, body: string): Promise<boolean> {
    return this.post({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: false, body },
    });
  }

  private async post(body: Record<string, unknown>): Promise<boolean> {
    const token = process.env.WHATSAPP_BOT_TOKEN;
    const phoneId = process.env.WHATSAPP_BOT_PHONE_ID;
    if (!token || !phoneId) {
      this.logger.warn(
        '[SIN WHATSAPP BOT] respuesta no enviada (faltan credenciales)',
      );
      return false;
    }
    try {
      const res = await fetch(
        `https://graph.facebook.com/${this.apiVersion}/${phoneId}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        this.logger.error(
          `Error WhatsApp bot ${res.status}: ${txt.slice(0, 300)}`,
        );
        return false;
      }
      return true;
    } catch (e) {
      this.logger.error(`Fallo al enviar WhatsApp bot: ${String(e)}`);
      return false;
    }
  }
}
