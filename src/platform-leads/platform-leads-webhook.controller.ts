import {
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Logger,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { PlatformLeadsService } from './platform-leads.service';
import { WhatsappBotService } from './whatsapp-bot.service';
import { UserInput } from './conversation-engine';

// Webhook PÚBLICO de la WhatsApp Cloud API (Meta). Sin guard: Meta no manda JWT;
// se protege con el verify token (GET) y la firma HMAC (POST). Ruta propia para
// no colisionar con /platform-leads/:id del controlador protegido.
@Controller('webhooks/platform-leads')
export class PlatformLeadsWebhookController {
  private readonly logger = new Logger(PlatformLeadsWebhookController.name);

  constructor(
    private readonly leads: PlatformLeadsService,
    private readonly wa: WhatsappBotService,
  ) {}

  // Verificación del webhook al configurarlo en Meta.
  @Get()
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ): string {
    if (mode === 'subscribe' && token && token === this.wa.verifyToken) {
      return challenge;
    }
    throw new ForbiddenException('Verificación fallida');
  }

  // Recepción de mensajes. Siempre responde 200 (Meta reintenta si no).
  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-hub-signature-256') signature: string,
  ): Promise<{ received: boolean }> {
    try {
      if (!this.wa.verifySignature(req.rawBody, signature)) {
        this.logger.warn('Firma de webhook inválida: ignorado');
        return { received: true };
      }
      await this.process(req.body);
    } catch (e) {
      // Nunca propagar: un 500 haría que Meta reintente en bucle.
      this.logger.error(`Error procesando webhook: ${String(e)}`);
    }
    return { received: true };
  }

  private async process(payload: any): Promise<void> {
    const entries = Array.isArray(payload?.entry) ? payload.entry : [];
    const botPhoneId = this.wa.botPhoneId;
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value;
        // Ignorar mensajes dirigidos a OTRO número de la misma cuenta (p. ej. el
        // de pedidos): el bot solo atiende su propio número.
        const toPhoneId = value?.metadata?.phone_number_id;
        if (botPhoneId && toPhoneId && toPhoneId !== botPhoneId) continue;
        const messages = value?.messages;
        if (!Array.isArray(messages)) continue; // estados de entrega, etc.
        for (const msg of messages) {
          await this.handleOne(msg);
        }
      }
    }
  }

  private async handleOne(msg: any): Promise<void> {
    const from: string = msg?.from;
    const providerMessageId: string = msg?.id;
    if (!from) return;
    if (await this.leads.isDuplicate(providerMessageId)) return;

    const input = this.toInput(msg);
    let res: Awaited<ReturnType<PlatformLeadsService['handleInbound']>>;
    try {
      res = await this.leads.handleInbound(from, input, providerMessageId);
    } catch (e) {
      // Carrera con otro reintento de Meta: isDuplicate() no alcanzó a ver la
      // fila gemela, pero el índice @unique de providerMessageId sí la bloqueó
      // (P2002). El mensaje ya quedó procesado por el otro reintento → no-op.
      if ((e as { code?: string })?.code === 'P2002') return;
      throw e;
    }

    // Responder al cliente solo si el bot generó respuesta (en modo humano no).
    if (res.reply) {
      const sent = await this.wa.sendReply(from, res.reply);
      if (!sent) {
        // El estado ya avanzó y la respuesta quedó guardada: si Meta la rechazó,
        // el cliente no la recibió. Lo dejamos VISIBLE (no silencioso) para que el
        // equipo pueda retomar desde el panel; el re-enganche por inactividad
        // también lo recupera al no haber nuevo inbound.
        this.logger.error(
          `Respuesta del bot NO entregada a wa.me/${from.replace(/\D/g, '')} ` +
            `(lead ${res.leadId}, estado ${res.status}).`,
        );
      }
      // Mensajes sueltos tras el principal (p. ej. la contraseña sola para
      // copiarla de un toque). Best-effort: no rompe el flujo si alguno falla.
      for (const extra of res.extraMessages || []) {
        if (extra?.trim()) await this.wa.sendText(from, extra);
      }
    }

    // Avisar al equipo cuando el lead se pone caliente o hay que crear vertical.
    if (res.terminal || ['NUEVO_TIPO', 'HUMANO'].includes(res.status)) {
      await this.notifyTeam(from, res.status);
    }
  }

  /** Traduce el mensaje de Meta a la entrada del motor. */
  private toInput(msg: any): UserInput {
    if (msg?.type === 'interactive') {
      const i = msg.interactive;
      if (i?.type === 'button_reply')
        return { optionId: i.button_reply?.id, text: i.button_reply?.title };
      if (i?.type === 'list_reply')
        return { optionId: i.list_reply?.id, text: i.list_reply?.title };
    }
    if (msg?.type === 'text') return { text: msg.text?.body || '' };
    // Otros tipos (audio, imagen, video, sticker, ubicación…): el motor pide que
    // escriban en texto o usen los botones, sin avanzar ni perder el paso.
    return { text: '', unsupported: true };
  }

  private async notifyTeam(phone: string, status: string): Promise<void> {
    const to = await this.leads.getNotifyNumber();
    if (!to) return;
    const labels: Record<string, string> = {
      NUEVO_TIPO:
        '🆕 Negocio nuevo por crear (vertical) — con datos de registro',
      HUMANO: '🙋 Quiere hablar con una persona',
      CALIFICADO: '✅ Registro completo — crea credenciales y coordina el pago',
    };
    const title = labels[status] || `Lead: ${status}`;
    const body =
      `${title}\n\n` +
      `Cliente: wa.me/${phone.replace(/\D/g, '')}\n` +
      `Míralo en el panel de Pegazo → Prospectos.`;
    await this.wa.sendText(to, body);
  }
}
