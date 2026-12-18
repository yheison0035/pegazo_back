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
  accountReadyReply,
  finishedReply,
} from './conversation-engine';
import { WhatsappBotService } from './whatsapp-bot.service';
import { MailService } from '@/mail/mail.service';
import { AuthService } from '@/auth/auth.service';
import { recommendSetupFromProfile } from './onboarding-recommend';
import { randomBytes } from 'crypto';

// El bot deja de responder (modo humano) SOLO cuando la conversación llegó a
// 'HANDOFF' (pidió una persona o alguien del equipo tomó el chat) o el negocio
// se cerró (GANADO/PERDIDO). En el resto de pasos (incl. NUEVO_TIPO atípico y el
// submenú de dudas) el bot sigue guiando, para no dejar al cliente sin respuesta.
function botSilent(lead: {
  step: string;
  status: PlatformLeadStatus;
}): boolean {
  return (
    lead.step === 'HANDOFF' ||
    lead.status === 'GANADO' ||
    lead.status === 'PERDIDO'
  );
}

/**
 * Embudo comercial de Pegazo. Persiste la conversación del bot de captación y
 * la hace avanzar con el motor (conversation-engine). El transporte (WhatsApp
 * Cloud API) solo tiene que llamar a `handleInbound` y enviar `reply`.
 */
@Injectable()
export class PlatformLeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wa: WhatsappBotService,
    private readonly mail: MailService,
    private readonly auth: AuthService,
  ) {}

  /** Base del CRM para armar los enlaces de acceso (igual que el reset de clave). */
  private get frontendBase(): string {
    return (process.env.FRONTEND_URL || 'https://pegazo.co').replace(/\/$/, '');
  }

  /** Minutos de inactividad tras los que, si un lead ya finalizado vuelve a
   *  escribir, el bot repite el acuse (mismo umbral que el re-enganche). */
  private get idleMinutes(): number {
    const n = Number(process.env.WHATSAPP_BOT_IDLE_MINUTES);
    return Number.isFinite(n) && n > 0 ? n : 60;
  }

  /**
   * Crea la cuenta del cliente (empresa + admin) con el MISMO camino que el
   * register web (AuthService.registerBusiness → selfRegistered, sin pagar).
   * El CRM se arma a su medida con el motor compartido. Igual que el register, al
   * terminar se le ENTREGAN los accesos (link + correo + contrasena generada) por
   * el mismo chat, para que pueda entrar ya. Devuelve esos accesos o null si
   * faltan datos o el correo ya existe (en ese caso lo toma una persona).
   */
  private async provisionFromLead(
    profile: LeadProfile,
  ): Promise<{ companyId: number; email: string; password: string } | null> {
    const email = (profile.companyEmail || '').trim().toLowerCase();
    const companyName = (profile.companyName || '').trim();
    const ownerName = (profile.fullName || profile.name || '').trim();
    // Datos minimos para crear la cuenta; si faltan, lo deja para una persona.
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return null;
    if (companyName.length < 2 || ownerName.length < 2) return null;

    const setup = recommendSetupFromProfile(profile);
    // Contrasena aleatoria fuerte: el cliente entra con ella y la cambia dentro.
    const password = randomBytes(18).toString('base64url');

    // La fecha del bot viene como DD/MM/YYYY; la pasamos a ISO (yyyy-mm-dd) para
    // que registerBusiness la parsee. Si no encaja, se omite sin romper.
    let ownerBirthdate: string | undefined;
    const bd = (profile.birthDate || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (bd) ownerBirthdate = `${bd[3]}-${bd[2]}-${bd[1]}`;

    try {
      const res = await this.auth.registerBusiness({
        companyName,
        ownerName,
        email,
        password,
        phone: profile.cellphone || undefined,
        // Datos del alta para precargar el perfil (el bot ya los capturó). La
        // ciudad NO se precarga: el perfil la maneja como departamento+ciudad
        // (selects) y un texto libre no lo lee; la completa el dueño en su perfil.
        ownerDocument: profile.idNumber || undefined,
        ownerBirthdate,
        nit: profile.nit || undefined,
        type: setup.type,
        // Mismo plan que el register web: hoy el UNICO plan disponible es ORBITA
        // (los demas son "proximamente"), asi que todo registro nuevo —web o
        // WhatsApp— nace en ORBITA. Si naciera en otro, al entrar veria "plan no
        // disponible". Debe coincidir con AVAILABLE_PLANS del front (lib/plans.js).
        plan: 'ORBITA',
        enabledModules: setup.modules,
        loyaltyEnabled: setup.config.loyaltyEnabled,
        requireCashOpen: setup.config.requireCashOpen,
        accountingEnabled: setup.config.accountingEnabled,
        websiteWanted: !!setup.config.websiteWanted,
      } as Parameters<AuthService['registerBusiness']>[0]);
      const companyId = res?.data?.user?.company?.id;
      if (!companyId) return null;
      return { companyId, email, password };
    } catch {
      // Correo ya registrado u otro problema -> lo atiende una persona.
      return null;
    }
  }

  /** Correo del equipo que recibe el aviso de prospectos nuevos. */
  private get alertEmail(): string {
    return process.env.PLATFORM_LEADS_ALERT_EMAIL || 'pegazo.crm@gmail.com';
  }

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
    opts: { provision?: boolean } = {},
  ): Promise<{
    leadId: number;
    reply: BotReply | null;
    terminal: boolean;
    status: PlatformLeadStatus;
    /** Mensajes sueltos que el transporte envía DESPUÉS del reply principal
     * (p. ej. la contraseña sola, para que el cliente la copie de un toque). */
    extraMessages?: string[];
  }> {
    const phone = this.normPhone(phoneRaw);
    if (!phone) throw new BadRequestException('Teléfono inválido');

    const lead = await this.prisma.platformLead.findUnique({
      where: { phone },
    });

    // Una persona ya tomó la conversación (o se cerró) → el bot no responde;
    // solo guarda el mensaje entrante para que se vea en el panel en vivo.
    if (lead && botSilent(lead)) {
      await this.prisma.platformLead.update({
        where: { id: lead.id },
        data: {
          lastInboundAt: new Date(),
          messages: {
            create: [
              {
                direction: 'IN',
                text: input.optionId
                  ? `(elige) ${input.optionId}`
                  : input.text || '',
                providerMessageId: providerMessageId || null,
              },
            ],
          },
        },
      });
      return {
        leadId: lead.id,
        reply: null,
        terminal: false,
        status: lead.status,
      };
    }

    // Lead YA FINALIZADO (DONE) que vuelve a escribir. El bot no sigue
    // conversando: deja UN acuse por tanda de actividad. Si el cliente escribe
    // varios mensajes seguidos, el bot CALLA (ya dejó su duda; la atenderá una
    // persona). Si pasa un lapso de inactividad y vuelve a escribir, se acusa de
    // nuevo. (Si alguien del equipo ya tomó el chat → HANDOFF → arriba, mudo.)
    if (lead && lead.step === 'DONE') {
      const profile = (lead.profile as LeadProfile) || {};
      const gapMs = lead.lastInboundAt
        ? Date.now() - new Date(lead.lastInboundAt).getTime()
        : Number.POSITIVE_INFINITY;
      // Acusar si es el primer mensaje tras finalizar (remindedAt null) o si el
      // cliente estuvo en silencio más que el umbral de inactividad. remindedAt
      // es seguro de reutilizar aquí: el cron de re-enganche ignora los DONE.
      const ack = !lead.remindedAt || gapMs >= this.idleMinutes * 60_000;
      const reply = ack ? finishedReply(!!profile.companyId) : null;
      const inboundText = input.optionId
        ? `(elige) ${input.optionId}`
        : input.text || '';

      await this.prisma.platformLead.update({
        where: { id: lead.id },
        data: {
          lastInboundAt: new Date(),
          ...(ack ? { remindedAt: new Date(), lastOutboundAt: new Date() } : {}),
          messages: {
            create: [
              {
                direction: 'IN',
                text: inboundText,
                providerMessageId: providerMessageId || null,
              },
              ...(reply ? [{ direction: 'OUT', text: reply.text }] : []),
            ],
          },
        },
      });

      return { leadId: lead.id, reply, terminal: true, status: lead.status };
    }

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
      // Aviso por correo al equipo: hay un prospecto nuevo (no bloquea la
      // respuesta al cliente; sendPlatformLeadAlert nunca lanza).
      void this.mail.sendPlatformLeadAlert(this.alertEmail, {
        phone,
        text: input.text || '',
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

    // UNIFICACION DE BOTS: al terminar el registro (DONE) creamos la cuenta del
    // cliente igual que el register web (selfRegistered). El motor es puro, asi
    // que el aprovisionamiento vive aqui. Solo en el canal real (no en la
    // simulacion del panel) y una sola vez por lead (guarda companyId en profile).
    // Igual que el register, al crearse se ENTREGAN los accesos (link + correo +
    // contrasena) por el chat, reemplazando el mensaje generico de cierre. Si el
    // aprovisionamiento no se da (p. ej. correo ya existe), queda el mensaje
    // generico (una persona ayuda).
    let extraMessages: string[] | undefined;
    if (opts.provision !== false && res.state.step === 'DONE' && !p.companyId) {
      const account = await this.provisionFromLead(p);
      if (account) {
        p.companyId = account.companyId;
        p.accountCreatedAt = new Date().toISOString();
        res.reply = accountReadyReply(p, {
          loginUrl: `${this.frontendBase}/login`,
          email: account.email,
          password: account.password,
        });
        // La contraseña, sola, como mensaje aparte: así el cliente la copia de un
        // toque (mantener pulsado → Copiar) sin arrastrar el resto del texto.
        extraMessages = [account.password];
      }
    }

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
        // El cliente volvio a escribir: vuelve a ser elegible para el re-enganche
        // por inactividad en el proximo tramo de silencio (si no, solo dispararia
        // una vez en la vida del lead).
        remindedAt: null,
        messages: {
          create: [
            {
              direction: 'IN',
              text: input.optionId
                ? `(elige) ${input.optionId}`
                : input.text || '',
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
      extraMessages,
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
    const s = await this.prisma.platformSettings.findUnique({
      where: { id: 1 },
    });
    return s?.landingPhone?.replace(/\D/g, '') || null;
  }

  // ───────────────────────── Panel super-admin ─────────────────────────

  async list(query: {
    status?: string;
    vertical?: string;
    escalated?: string;
    archived?: string;
    q?: string;
    page?: string;
    pageSize?: string;
  }) {
    const where: Prisma.PlatformLeadWhereInput = {};
    if (query.status) where.status = query.status as PlatformLeadStatus;
    if (query.vertical) where.vertical = query.vertical;
    if (query.escalated === 'true') where.escalated = true;
    if (query.escalated === 'false') where.escalated = false;
    // Por defecto se muestran los activos; 'true' solo archivados; 'all' ambos.
    if (query.archived === 'true') where.archived = true;
    else if (query.archived !== 'all') where.archived = false;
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
    const updated = await this.prisma.platformLead.update({
      where: { id },
      data,
    });
    return { success: true, data: updated };
  }

  /**
   * Respuesta MANUAL de una persona del equipo al cliente (desde el panel).
   * Envía el WhatsApp por la Cloud API, lo guarda y pasa el lead a modo humano
   * (el bot deja de responder automáticamente a partir de aquí).
   */
  async replyManual(id: number, text: string) {
    const body = (text || '').trim();
    if (!body) throw new BadRequestException('El mensaje está vacío');
    const lead = await this.prisma.platformLead.findUnique({ where: { id } });
    if (!lead) throw new NotFoundException('Prospecto no encontrado');

    const sent = await this.wa.sendText(lead.phone, body);

    // Una persona tomó el chat: el bot deja de responder (step HANDOFF). Si el
    // negocio ya estaba ganado/perdido se respeta ese estado.
    const status: PlatformLeadStatus =
      lead.status === 'GANADO' || lead.status === 'PERDIDO'
        ? lead.status
        : 'HUMANO';

    const updated = await this.prisma.platformLead.update({
      where: { id },
      data: {
        status,
        step: 'HANDOFF',
        escalated: true,
        lastOutboundAt: new Date(),
        messages: {
          create: [{ direction: 'OUT', text: body, meta: { manual: true } }],
        },
      },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    return { success: true, data: updated, sent };
  }

  /** Archiva o desarchiva un prospecto (lo oculta/recupera del listado activo). */
  async setArchived(id: number, archived: boolean) {
    const lead = await this.prisma.platformLead.findUnique({ where: { id } });
    if (!lead) throw new NotFoundException('Prospecto no encontrado');
    const updated = await this.prisma.platformLead.update({
      where: { id },
      data: { archived },
    });
    return { success: true, data: updated };
  }

  /** Elimina definitivamente un prospecto y toda su conversación (cascade). */
  async remove(id: number) {
    const lead = await this.prisma.platformLead.findUnique({ where: { id } });
    if (!lead) throw new NotFoundException('Prospecto no encontrado');
    await this.prisma.platformLead.delete({ where: { id } });
    return { success: true };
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
    // La simulacion del panel prueba la conversacion end-to-end SIN crear
    // cuentas reales (provision: false): solo el webhook real aprovisiona.
    const out = await this.handleInbound(
      phone,
      { optionId: dto.optionId, text: dto.text },
      undefined,
      { provision: false },
    );
    return { success: true, data: out };
  }
}
