import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { PlatformLeadStatus, Prisma } from '@prisma/client';
import {
  startConversation,
  handleMessage,
  BotReply,
  ConversationState,
  UserInput,
  LeadProfile,
} from './conversation-engine';

/**
 * Embudo comercial de Pegazo. Persiste la conversación del bot de captación y
 * la hace avanzar con el motor (conversation-engine). El transporte (WhatsApp
 * Cloud API) solo tiene que llamar a `handleInbound` y enviar `reply`.
 */
@Injectable()
export class PlatformLeadsService {
  constructor(private readonly prisma: PrismaService) {}

  private normPhone(phone: string): string {
    return (phone || '').replace(/\D/g, '');
  }

  private replyMeta(r: BotReply): Prisma.InputJsonValue | undefined {
    if (!r.options?.length) return undefined;
    return {
      options: r.options.map((o) => ({ id: o.id, label: o.label })),
      style: r.optionsStyle || 'buttons',
    };
  }

  /** Deriva el estado del embudo a partir del resultado del motor. No degrada
   * un cierre manual (GANADO/PERDIDO) puesto desde el panel. */
  private statusFrom(
    state: ConversationState,
    terminal: boolean,
    current: PlatformLeadStatus,
  ): PlatformLeadStatus {
    if (current === 'GANADO' || current === 'PERDIDO') return current;
    const reason = state.escalationReason || '';
    // Negocio no listado → hay que crear el vertical antes de montarlo (aunque
    // igual complete el registro, prima esta marca para que una persona lo arme).
    if (reason.startsWith('Crear vertical nuevo')) return 'NUEVO_TIPO';
    // Cierre con datos completos (registro terminado) → listo para crear accesos.
    if (terminal && state.step === 'DONE') return 'CALIFICADO';
    // Pidió una persona, o tiene dudas antes de registrarse.
    if (state.escalated) return 'HUMANO';
    if (terminal) return 'CALIFICADO';
    return 'EN_CURSO';
  }

  /**
   * Procesa un mensaje entrante del cliente y devuelve lo que el bot responde.
   * Punto único de entrada para WhatsApp y para la simulación del panel.
   */
  async handleInbound(
    phoneRaw: string,
    input: UserInput,
    providerMessageId?: string,
  ): Promise<{ leadId: number; reply: BotReply; terminal: boolean; status: PlatformLeadStatus }> {
    const phone = this.normPhone(phoneRaw);
    if (!phone) throw new BadRequestException('Teléfono inválido');

    const lead = await this.prisma.platformLead.findUnique({ where: { phone } });

    // Primer contacto → crear el lead y saludar (el texto inicial no importa).
    if (!lead) {
      const start = startConversation();
      const created = await this.prisma.platformLead.create({
        data: {
          phone,
          status: PlatformLeadStatus.EN_CURSO,
          step: start.state.step,
          profile: start.state.profile as Prisma.InputJsonValue,
          lastInboundAt: new Date(),
          lastOutboundAt: new Date(),
          messages: {
            create: [
              {
                direction: 'IN',
                text: input.text || '(inició conversación)',
                providerMessageId: providerMessageId || null,
              },
              {
                direction: 'OUT',
                text: start.reply.text,
                meta: this.replyMeta(start.reply),
              },
            ],
          },
        },
      });
      return {
        leadId: created.id,
        reply: start.reply,
        terminal: false,
        status: created.status,
      };
    }

    // Conversación en curso → avanzar la máquina de estados.
    const prevState: ConversationState = {
      step: lead.step as ConversationState['step'],
      profile: (lead.profile as LeadProfile) || {},
      escalated: lead.escalated,
      escalationReason: lead.escalationReason || undefined,
    };
    const res = handleMessage(prevState, input);
    const status = this.statusFrom(res.state, res.terminal, lead.status);
    const p = res.state.profile;

    const updated = await this.prisma.platformLead.update({
      where: { id: lead.id },
      data: {
        step: res.state.step,
        profile: res.state.profile as Prisma.InputJsonValue,
        escalated: res.state.escalated ?? false,
        escalationReason: res.state.escalationReason || null,
        status,
        name: p.name ?? lead.name,
        city: p.city ?? lead.city,
        businessTypeLabel: p.businessTypeLabel ?? lead.businessTypeLabel,
        vertical: p.vertical ?? lead.vertical,
        lastInboundAt: new Date(),
        lastOutboundAt: new Date(),
        messages: {
          create: [
            {
              direction: 'IN',
              text: input.optionId ? `(elige) ${input.optionId}` : input.text || '',
              providerMessageId: providerMessageId || null,
            },
            {
              direction: 'OUT',
              text: res.reply.text,
              meta: this.replyMeta(res.reply),
            },
          ],
        },
      },
    });

    return {
      leadId: updated.id,
      reply: res.reply,
      terminal: res.terminal,
      status: updated.status,
    };
  }

  /** Meta reintenta el webhook: evita procesar dos veces el mismo mensaje. */
  async isDuplicate(providerMessageId?: string): Promise<boolean> {
    if (!providerMessageId) return false;
    const found = await this.prisma.platformLeadMessage.findFirst({
      where: { providerMessageId },
      select: { id: true },
    });
    return !!found;
  }

  /** Número al que avisar leads calientes: env o, en su defecto, el de la landing. */
  async getNotifyNumber(): Promise<string | null> {
    const env = (process.env.WHATSAPP_BOT_NOTIFY_TO || '').replace(/\D/g, '');
    if (env) return env;
    const s = await this.prisma.platformSettings.findUnique({ where: { id: 1 } });
    return s?.landingPhone?.replace(/\D/g, '') || null;
  }

  // ───────────────────────── Panel super-admin ─────────────────────────

  async list(query: {
    status?: string;
    vertical?: string;
    escalated?: string;
    q?: string;
    page?: string;
    pageSize?: string;
  }) {
    const where: Prisma.PlatformLeadWhereInput = {};
    if (query.status) where.status = query.status as PlatformLeadStatus;
    if (query.vertical) where.vertical = query.vertical;
    if (query.escalated === 'true') where.escalated = true;
    if (query.escalated === 'false') where.escalated = false;
    if (query.q) {
      const q = query.q.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q.replace(/\D/g, '') } },
        { businessTypeLabel: { contains: q, mode: 'insensitive' } },
        { city: { contains: q, mode: 'insensitive' } },
      ];
    }

    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));

    const [total, data] = await this.prisma.$transaction([
      this.prisma.platformLead.count({ where }),
      this.prisma.platformLead.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { _count: { select: { messages: true } } },
      }),
    ]);

    return { success: true, data, total, page, pageSize };
  }

  async getOne(id: number) {
    const lead = await this.prisma.platformLead.findUnique({
      where: { id },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!lead) throw new NotFoundException('Prospecto no encontrado');
    return { success: true, data: lead };
  }

  async updateStatus(id: number, dto: { status?: string; notes?: string }) {
    const lead = await this.prisma.platformLead.findUnique({ where: { id } });
    if (!lead) throw new NotFoundException('Prospecto no encontrado');
    const data: Prisma.PlatformLeadUpdateInput = {};
    if (dto.status) data.status = dto.status as PlatformLeadStatus;
    if (dto.notes !== undefined) data.notes = dto.notes;
    const updated = await this.prisma.platformLead.update({ where: { id }, data });
    return { success: true, data: updated };
  }

  /**
   * Simulador para el panel: permite probar el bot end-to-end sin WhatsApp.
   * `reset` borra la conversación de ese teléfono para empezar de cero.
   */
  async simulate(dto: {
    phone: string;
    optionId?: string;
    text?: string;
    reset?: boolean;
  }) {
    const phone = this.normPhone(dto.phone);
    if (!phone) throw new BadRequestException('Teléfono inválido');
    if (dto.reset) {
      await this.prisma.platformLead.deleteMany({ where: { phone } });
    }
    const out = await this.handleInbound(phone, {
      optionId: dto.optionId,
      text: dto.text,
    });
    return { success: true, data: out };
  }
}
