import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '@/prisma.service';
import { WhatsappBotService } from './whatsapp-bot.service';

/**
 * Re-enganche por inactividad: si un prospecto dejó la conversación a medias y
 * lleva un rato sin escribir, el bot le pregunta si sigue interesado. Una sola
 * vez por tramo de silencio (al volver a escribir, vuelve a ser elegible).
 *
 * Solo dentro de la ventana de 24h de WhatsApp (el cliente inició), porque fuera
 * de ella no se pueden enviar mensajes libres sin plantilla aprobada.
 */
@Injectable()
export class PlatformLeadsReminderService {
  private readonly logger = new Logger(PlatformLeadsReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wa: WhatsappBotService,
  ) {}

  /** Minutos de silencio antes de re-preguntar (configurable). */
  private get idleMinutes(): number {
    const n = Number(process.env.WHATSAPP_BOT_IDLE_MINUTES);
    return Number.isFinite(n) && n > 0 ? n : 60;
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async remindIdleLeads(): Promise<void> {
    if (!this.wa.configured) return; // sin credenciales de WhatsApp, no hace nada

    const now = Date.now();
    const idleBefore = new Date(now - this.idleMinutes * 60_000);
    const windowStart = new Date(now - 23.5 * 60 * 60_000); // margen de la ventana 24h

    // Prospectos con el bot aún activo (no cerrados ni en manos de una persona),
    // sin escribir hace rato pero dentro de la ventana de 24h, a los que todavía
    // no se les ha preguntado si siguen interesados.
    const candidates = await this.prisma.platformLead.findMany({
      where: {
        step: { notIn: ['DONE', 'HANDOFF'] },
        status: { notIn: ['GANADO', 'PERDIDO'] },
        archived: false,
        remindedAt: null,
        lastInboundAt: { lt: idleBefore, gt: windowStart },
      },
      orderBy: { lastInboundAt: 'asc' },
      take: 50,
    });

    for (const lead of candidates) {
      const text =
        '¡Hola de nuevo! 👋 Quedamos a mitad de camino. ¿*Sigues interesado* en ' +
        'Pegazo? Si quieres, seguimos por aquí mismo y te dejo todo listo 🙌\n\n' +
        '_Escribe *menú* si prefieres empezar de nuevo._';
      const sent = await this.wa.sendText(lead.phone, text);
      await this.prisma.platformLead.update({
        where: { id: lead.id },
        data: {
          remindedAt: new Date(),
          lastOutboundAt: new Date(),
          messages: {
            create: [{ direction: 'OUT', text, meta: { reminder: true } }],
          },
        },
      });
      if (!sent) {
        this.logger.warn(`Re-enganche no entregado a ${lead.phone}`);
      }
    }

    if (candidates.length) {
      this.logger.log(`Re-enganche: ${candidates.length} prospecto(s) contactado(s).`);
    }
  }
}
