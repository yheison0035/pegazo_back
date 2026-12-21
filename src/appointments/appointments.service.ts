import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Logger,
  Optional,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AppointmentStatus } from '@prisma/client';
import { PrismaService } from '@/prisma.service';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { PublicBookingDto } from './dto/public-booking.dto';
import { applyLocalFilter } from '@/common/local-filter.util';
import { resolveBranding } from '@/common/branding.util';
import { PlanLimitsService } from '@/common/plan-limits.service';
import {
  getAccessibleLocalIds,
  assertLocalAccess,
  resolveScopedLocalId,
} from '@/common/access-locals.util';
import { minutesToColombiaHour, timeToMinutes } from '@/utils/format';
import { AuditService } from '@/audit/audit.service';
import { PushService } from '@/push/push.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { MailService } from '@/mail/mail.service';
import { RealtimeService } from '@/realtime/realtime.service';
import { WhatsappService } from '@/mail/whatsapp.service';
import { resolveLocalNotify } from '@/common/notify-config.util';
import { randomBytes } from 'crypto';

// Colombia es UTC-5 fijo (sin horario de verano).
const COLOMBIA_OFFSET_MIN = 300;
// Estados "activos" que pueden avanzar automáticamente con el tiempo.
const ACTIVE_STATUSES: AppointmentStatus[] = [
  AppointmentStatus.PENDIENTE,
  AppointmentStatus.CONFIRMADA,
  AppointmentStatus.EN_PROCESO,
];

@Injectable()
export class AppointmentsService {
  private readonly logger = new Logger(AppointmentsService.name);

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private planLimits: PlanLimitsService,
    private push: PushService,
    private notifications: NotificationsService,
    private mail: MailService,
    private realtime: RealtimeService,
    @Optional() private whatsapp?: WhatsappService,
  ) {}

  // Instante UTC real de inicio de una cita. `date` se guarda como medianoche
  // UTC del día (calendario Colombia) y `startTime` es la hora local Colombia,
  // así que sumamos los minutos locales + el offset de Colombia.
  private startInstant(date: Date, startTime: string): Date {
    const localMin = timeToMinutes(startTime);
    return new Date(
      date.getTime() + (localMin + COLOMBIA_OFFSET_MIN) * 60000,
    );
  }

  // Medianoche UTC del día de hoy en calendario Colombia (base de `date`).
  private colombiaTodayMidnightUtc(): Date {
    const col = new Date(Date.now() - COLOMBIA_OFFSET_MIN * 60000);
    return new Date(
      Date.UTC(col.getUTCFullYear(), col.getUTCMonth(), col.getUTCDate()),
    );
  }

  // ---------------------------------------------------------------------------
  // Config pública de la página de citas (/booking/:slug). Resuelve la empresa
  // por su slug y devuelve la marca + el "skin" del diseño. El skin sale de:
  //   override por empresa (bookingConfig.skin)  ->  default del tipo de negocio
  //   (businessTypeConfig.storefront.bookingSkin)  ->  heurística por tipo.
  // NO expone datos privados; solo lo necesario para pintar la página.
  // ---------------------------------------------------------------------------
  private defaultSkinForType(type?: string | null): 'dark' | 'light' | 'classic' {
    const t = (type || '').toUpperCase();
    if (/BARBER|PELUQ|TATTOO|TATUA|GYM|GIMNAS|MOTO|MECAN/.test(t)) return 'dark';
    if (/SPA|ESTETIC|ESTÉTIC|BELLEZ|SALUD|CLINIC|CLÍNIC|MEDIC|DENTAL|UÑAS|NAIL|MASAJE|FACIAL/.test(t))
      return 'light';
    return 'classic';
  }

  async getBookingConfig(slug: string) {
    const clean = (slug || '').trim().toLowerCase();
    if (!clean) throw new NotFoundException('Negocio no encontrado.');

    const company = await this.prisma.company.findUnique({
      where: { slug: clean },
      select: {
        id: true,
        name: true,
        websiteName: true,
        logo: true,
        phone: true,
        primaryColor: true,
        type: true,
        bookingConfig: true,
        publicPageEnabled: true,
      },
    });
    if (!company) throw new NotFoundException('Negocio no encontrado.');

    const override: any = company.bookingConfig || {};

    // Default del skin por tipo de negocio + MODO de la página pública:
    // 'appointments' (agenda de citas) para verticales de servicios, o 'catalog'
    // (menú/catálogo solo lectura) para las de productos. Se decide por los
    // módulos del tipo (BusinessTypeConfig) y, si no hay, por una lista base.
    let typeSkin: string | null = null;
    let typeModules: string[] | null = null;
    if (company.type) {
      const tc = await this.prisma.businessTypeConfig.findUnique({
        where: { type: company.type },
        select: { storefront: true, active: true, modules: true },
      });
      if (tc?.active) {
        typeSkin = (tc.storefront as any)?.bookingSkin || null;
        if (Array.isArray(tc.modules)) typeModules = tc.modules as string[];
      }
    }
    const APPOINTMENT_TYPES = [
      'SERVICIOS',
      'BARBERIA',
      'ODONTOLOGIA',
      'LAVADO_VEHICULOS',
      'CANCHAS_SINTETICAS',
      'GIMNASIO',
      'TALLER_MECANICO',
      'VETERINARIA',
    ];
    const usesAppointments = typeModules
      ? typeModules.includes('appointments')
      : APPOINTMENT_TYPES.includes(String(company.type || '').toUpperCase());
    const mode = usesAppointments ? 'appointments' : 'catalog';

    const skin =
      override.skin || typeSkin || this.defaultSkinForType(company.type);
    const accent = override.accent || company.primaryColor || null;
    const whatsapp = String(override.whatsapp || company.phone || '').replace(
      /\D/g,
      '',
    );
    // Número al que llegan los PEDIDOS del catálogo. Si no hay uno dedicado, se
    // usa el WhatsApp de contacto (y, en última instancia, el teléfono).
    const orderWhatsapp = String(
      override.orderWhatsapp || override.whatsapp || company.phone || '',
    ).replace(/\D/g, '');

    return {
      success: true,
      data: {
        companyId: company.id,
        name: company.websiteName || company.name,
        logo: company.logo || null,
        whatsapp,
        accent,
        skin,
        tagline: override.tagline || null,
        subtitle: override.subtitle || null,
        heroImage: override.heroImage || null,
        ravenImage: override.ravenImage || null,
        musicUrl: override.musicUrl || null,
        // Tema visual del catálogo/menú (solo aplica a mode='catalog').
        catalogTheme: override.catalogTheme || null,
        // Tipografía del catálogo (id de fuente; null = por defecto).
        catalogFont: override.catalogFont || null,
        // WhatsApp para recibir pedidos del catálogo (carrito → pedido).
        orderWhatsapp,
        // Reglas de categorías para agrupar los servicios como un menú (orden
        // definido por la empresa). Cada grupo: { title, icon?, any?, all?, not? }
        // con palabras clave que se buscan en el nombre del servicio.
        serviceGroups: Array.isArray(override.serviceGroups)
          ? override.serviceGroups
          : null,
        // Texto de la "experiencia" (intro tipo portada) para el skin oscuro.
        intro: override.intro || null,
        type: company.type || null,
        // Modo de la página pública (servicios=citas / productos=catálogo).
        mode,
        // Interruptor de super platform: si está apagada, el front muestra
        // "página no disponible" en vez del contenido.
        enabled: company.publicPageEnabled !== false,
      },
    };
  }

  // Reserva de punta a punta desde la página pública /booking/:slug. Crea la
  // cita en el sistema (estado PENDIENTE = por confirmar) y, si hace falta, al
  // cliente por su celular. Sin usuario autenticado.
  async publicBook(slug: string, dto: PublicBookingDto) {
    const clean = (slug || '').trim().toLowerCase();
    if (!clean) throw new NotFoundException('Negocio no encontrado.');
    const company = await this.prisma.company.findUnique({
      where: { slug: clean },
      select: {
        id: true,
        publicPageEnabled: true,
        openHour: true,
        closeHour: true,
        bookingConfig: true,
      },
    });
    if (!company) throw new NotFoundException('Negocio no encontrado.');
    if (company.publicPageEnabled === false)
      throw new BadRequestException('La página de reservas no está disponible.');

    const name = String(dto.customerName || '').trim();
    const phone = String(dto.customerPhone || '').replace(/\D/g, '');
    if (name.length < 2) throw new BadRequestException('Escribe tu nombre.');
    if (phone.length < 7)
      throw new BadRequestException('Escribe un celular válido.');

    // Servicio, profesional y sede deben ser de la empresa.
    const [service, barber, local] = await Promise.all([
      this.prisma.service.findFirst({
        where: { id: dto.serviceId, companyId: company.id },
      }),
      this.prisma.user.findFirst({
        where: { id: dto.barberId, companyId: company.id },
        select: { id: true },
      }),
      this.prisma.local.findFirst({
        where: { id: dto.localId, companyId: company.id },
        select: { id: true },
      }),
    ]);
    if (!service) throw new NotFoundException('Servicio no encontrado.');
    if (!barber) throw new NotFoundException('Profesional no encontrado.');
    if (!local) throw new NotFoundException('Sede no encontrada.');

    // Descanso del profesional.
    const rest = await this.barberOff(dto.barberId, dto.date);
    if (rest.off)
      throw new BadRequestException(
        `El profesional no atiende ese día (${rest.reason}). Elige otra fecha.`,
      );

    // El horario de atención del negocio manda: aunque el cliente envíe una hora
    // de un formulario viejo, no se acepta un día cerrado ni una hora fuera de
    // rango. Misma fuente que la disponibilidad (resolveBusinessHours).
    const hours = this.resolveBusinessHours(company, dto.date, dto.localId);
    if (hours.closed)
      throw new BadRequestException(
        'El negocio no atiende ese día. Elige otra fecha.',
      );
    const reqStart = timeToMinutes(dto.startTime);
    const reqEnd = reqStart + service.duration;
    if (reqStart < hours.startHour * 60 || reqEnd > hours.endHour * 60)
      throw new BadRequestException(
        'Ese horario está fuera del horario de atención. Elige otro.',
      );

    const email = String(dto.customerEmail || '').trim().toLowerCase();

    // Cliente: buscar por celular; crear si no existe. Se guarda/actualiza el
    // correo para poder enviarle confirmación y recordatorios.
    let customer = await this.prisma.customer.findFirst({
      where: { companyId: company.id, phone },
      select: { id: true, email: true },
    });
    if (!customer) {
      customer = await this.prisma.customer.create({
        data: {
          name: name.toUpperCase(),
          phone,
          email,
          companyId: company.id,
          // Queda asociado al local de la cita (aislamiento por local): así el
          // personal de esa sede lo ve en el módulo de clientes.
          localId: dto.localId,
          type_document: 'CC',
        },
        select: { id: true, email: true },
      });
    } else if (email && customer.email !== email) {
      await this.prisma.customer.update({
        where: { id: customer.id },
        data: { email },
      });
    }

    const startMinutes = timeToMinutes(dto.startTime);
    const endMinutes = startMinutes + service.duration;
    const serviceDuration = service.duration;

    // Creación ATÓMICA con verificación de solapamiento dentro de una
    // transacción serializable: evita la doble reserva (dos clientes pidiendo
    // la misma hora al mismo tiempo). Las canceladas no cuentan como ocupadas.
    let created: { id: number; date: Date; startTime: string };
    try {
      created = await this.prisma.$transaction(
        async (tx) => {
          const sameDay = await tx.appointment.findMany({
            where: {
              barberId: dto.barberId,
              date: new Date(dto.date),
              companyId: company.id,
              status: {
                notIn: [
                  AppointmentStatus.CANCELADA,
                  AppointmentStatus.NO_ASISTIO,
                ],
              },
            },
            include: { service: { select: { duration: true } } },
          });
          const conflict = sameDay.some((a) => {
            const aStart = timeToMinutes(a.startTime);
            const aEnd = aStart + a.service.duration;
            return startMinutes < aEnd && endMinutes > aStart;
          });
          if (conflict) {
            throw new BadRequestException(
              'Ese horario ya no está disponible. Elige otro.',
            );
          }
          return tx.appointment.create({
            data: {
              date: new Date(dto.date),
              startTime: dto.startTime,
              startMinutes,
              notes: ['Reserva online', dto.notes?.trim()]
                .filter(Boolean)
                .join(' · '),
              serviceId: dto.serviceId,
              barberId: dto.barberId,
              customerId: customer.id,
              localId: dto.localId,
              companyId: company.id,
              // Confirmación AUTOMÁTICA: la reserva online queda confirmada sin
              // intervención del negocio (el cliente recibe registro + confirmación).
              status: AppointmentStatus.CONFIRMADA,
              clientConfirmed: true,
            },
            select: { id: true, date: true, startTime: true },
          });
        },
        { isolationLevel: 'Serializable' },
      );
    } catch (e: any) {
      if (e instanceof BadRequestException) throw e;
      // Fallo de serialización (P2034) por reserva simultánea: el horario se
      // tomó justo ahora. Se pide elegir otro.
      throw new BadRequestException(
        'Ese horario ya no está disponible. Elige otro.',
      );
    }

    // Tiempo real: la reserva online es pública (sin sesión), así que el
    // interceptor global NO emite. Lo emitimos a mano para que el calendario y
    // la tabla del panel se actualicen al instante, como el inventario.
    this.realtime.emit(company.id, 'appointments', 'create');

    // Avisa al PROFESIONAL asignado su nueva cita (push + campana). Él solo la
    // visualiza; no confirma (la confirmación es automática).
    void this.notifyBarberNewAppointment(
      {
        id: created.id,
        barberId: dto.barberId,
        serviceId: dto.serviceId,
        customerId: customer.id,
        date: created.date,
        startTime: created.startTime,
      },
      company.id,
    ).catch(() => null);

    // UN SOLO correo al cliente: la confirmación de la cita (la reserva queda
    // confirmada automáticamente). Best-effort: la reserva no falla si el correo
    // no está configurado o el envío falla.
    void this.sendAppointmentMail(created.id, 'confirmed').catch(() => null);

    return {
      success: true,
      data: {
        id: created.id,
        date: created.date,
        startTime: created.startTime,
        durationMinutes: serviceDuration,
      },
    };
  }

  // Formatea una cita a correo y lo envía (confirmación o recordatorio). Carga
  // todo lo necesario (empresa, servicio, profesional, sede, cliente) y usa el
  // SMTP de la empresa si lo tiene, o el global. Dinámico para cualquier negocio.
  private async sendAppointmentMail(
    appointmentId: number,
    kind: 'confirm' | 'confirmed' | 'reminder',
    daysLeft?: number,
  ): Promise<boolean> {
    const appt = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        service: { select: { name: true } },
        barber: { select: { name: true } },
        local: {
          select: {
            name: true,
            logo: true,
            nit: true,
            email: true,
            phone: true,
            address: true,
          },
        },
        customer: { select: { name: true, email: true } },
      },
    });
    if (!appt?.customer?.email) return false;

    const company: any = await this.prisma.company.findUnique({
      where: { id: appt.companyId },
      omit: { mailPassword: false },
    });
    if (!company) return false;

    // Nombre que ve el cliente en el correo: si la empresa tiene VARIAS sedes,
    // se usa el nombre del LOCAL de la cita; si solo hay una, el de la empresa.
    const localCount = await this.prisma.local.count({
      where: { companyId: appt.companyId, status: { not: 'ELIMINADO' as any } },
    });
    const brand = resolveBranding(company, appt.local, localCount > 1);
    const baseName =
      (localCount > 1 && appt.local?.name && appt.local.name) ||
      company.mailFromName ||
      company.websiteName ||
      company.name;
    const businessName = baseName;

    const smtp = company.mailHost
      ? {
          host: company.mailHost,
          port: company.mailPort,
          user: company.mailUser,
          pass: company.mailPassword,
          fromEmail: company.mailFromEmail,
          fromName: businessName,
        }
      : undefined;

    const override: any = company.bookingConfig || {};
    const whatsappPhone = String(
      override.whatsapp || company.phone || '',
    ).replace(/\D/g, '');

    // Fecha/hora en calendario Colombia.
    const dateLabel = new Date(appt.date).toLocaleDateString('es-CO', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });

    try {
      await this.mail.sendAppointmentEmail({
        to: appt.customer.email,
        companyName: businessName,
        smtp,
        brandColor: company.primaryColor,
        logo: brand.logo || null,
        whatsappPhone: whatsappPhone || null,
        customerName: appt.customer.name || null,
        serviceName: appt.service?.name || 'Servicio',
        professionalName: appt.barber?.name || 'Profesional',
        localName: appt.local?.name || null,
        dateLabel,
        timeLabel: appt.startTime,
        kind,
        daysLeft,
        supportEmail: company.mailFromEmail || null,
      });
      return true;
    } catch (e: any) {
      this.logger.warn(
        `No se pudo enviar el correo de cita ${appointmentId}: ${e?.message}`,
      );
      return false;
    }
  }

  async findAllPaginated(user: any, query: any) {
    // Antes de listar, actualiza estados vencidos de esta empresa para que la
    // tabla siempre refleje EN_PROCESO / COMPLETADA sin esperar al cron.
    await this.runAutoTransitions(user.companyId).catch(() => null);

    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    const localIds = await getAccessibleLocalIds(this.prisma, user);

    const where: any = {
      companyId: user.companyId,
    };

    applyLocalFilter(where, user, localIds);

    // Las columnas muestran nombres (barbero, servicio, cliente, local) y el
    // filtro es un input de texto, así que filtramos por el nombre de la
    // relación. Si llega un número puro, se filtra por id.
    const byRelationName = (value: string) => ({
      is: { name: { contains: value.trim(), mode: 'insensitive' } },
    });

    if (query.barberId) {
      const v = String(query.barberId).trim();
      if (/^\d+$/.test(v)) where.barberId = Number(v);
      else where.barber = byRelationName(v);
    }

    // BLINDAJE: el barbero/profesional SOLO puede ver SUS citas, pase lo que
    // pase por el filtro. Esto sobreescribe cualquier query.barberId.
    const isBarberRole = ['BARBERO', 'PROFESIONAL'].includes(user.role);
    if (isBarberRole) {
      where.barberId = user.id;
    }

    if (query.serviceId) {
      const v = String(query.serviceId).trim();
      if (/^\d+$/.test(v)) where.serviceId = Number(v);
      else where.service = byRelationName(v);
    }

    if (query.customerId) {
      const v = String(query.customerId).trim();
      if (/^\d+$/.test(v)) where.customerId = Number(v);
      else where.customer = byRelationName(v);
    }

    // Local: si llega un id (desplegable del dueño) se acota por ese local
    // respetando el acceso; si llega texto, se filtra por nombre de la relación.
    if (query.localId) {
      const v = String(query.localId).trim();
      if (/^\d+$/.test(v)) {
        const req = Number(v);
        where.AND = where.AND || [];
        where.AND.push({
          localId: localIds === null || localIds.includes(req) ? req : -1,
        });
      } else {
        where.local = byRelationName(v);
      }
    }

    if (query.status) {
      where.status = query.status;
    } else if (isBarberRole) {
      // Por defecto, al barbero le mostramos TODOS los estados menos las
      // completadas (y las canceladas). Si filtra por un estado, se respeta.
      where.status = {
        notIn: [AppointmentStatus.COMPLETADA, AppointmentStatus.CANCELADA],
      };
    }

    if (query.startTime) {
      where.startTime = { contains: query.startTime, mode: 'insensitive' };
    }

    if (query.notes) {
      where.notes = { contains: query.notes, mode: 'insensitive' };
    }

    if (query.date) {
      const raw = String(query.date).trim();
      let y: number | undefined;
      let m: number | undefined;
      let d: number | undefined;

      if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
        [y, m, d] = raw.slice(0, 10).split('-').map(Number);
      } else if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(raw)) {
        [d, m, y] = raw.split('/').map(Number);
      }

      if (y && m && d) {
        // date es solo fecha (medianoche UTC): rango del día en UTC.
        const start = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
        const end = new Date(Date.UTC(y, m - 1, d + 1, 0, 0, 0, 0));
        where.date = { gte: start, lt: end };
      }
    }

    // El barbero solo ve sus citas de HOY en adelante (nada de días pasados),
    // salvo que filtre una fecha puntual.
    if (isBarberRole && !query.date) {
      where.date = { gte: this.colombiaTodayMidnightUtc() };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.appointment.findMany({
        where,
        include: {
          service: true,
          barber: true,
          customer: true,
          local: true,
          // Ventas enlazadas (para mostrar "Cobrada" en la agenda).
          sales: { select: { id: true, code: true } },
        },
        skip,
        take: limit,
        // El barbero: en orden de reloj (fecha y hora ascendente, 9am→8pm). El
        // dueño/recepción: la más reciente primero.
        orderBy: isBarberRole
          ? [{ date: 'asc' }, { startMinutes: 'asc' }]
          : [{ date: 'desc' }, { startTime: 'desc' }],
      }),
      this.prisma.appointment.count({ where }),
    ]);

    const auditMap = await this.audit.latestFor(
      'appointment',
      items.map((a) => a.id),
      user.companyId,
    );

    return {
      success: true,
      data: items.map((a) => ({ ...a, lastAudit: auditMap[a.id] || null })),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: number, user: any) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id },
      include: {
        service: { include: { serviceLocals: true } }, // precio por sede (cobrar cita)
        barber: true,
        customer: true,
        local: true,
      },
    });

    if (!appointment) {
      throw new NotFoundException('Cita no encontrada');
    }

    // Aislamiento por local Y por empresa: para los roles globales verifica que
    // la cita sea de SU empresa (evita leer la de otra empresa por id); para los
    // roles de sede, que sea de un local accesible.
    await assertLocalAccess(this.prisma, user, appointment.localId);

    return {
      success: true,
      data: appointment,
    };
  }

  async create(dto: CreateAppointmentDto, user: any) {
    await this.planLimits.assertModule(user.companyId, 'appointments');

    // El servicio debe ser de la empresa del usuario.
    const service = await this.prisma.service.findFirst({
      where: { id: dto.serviceId, companyId: user.companyId },
    });

    if (!service) {
      throw new NotFoundException('Servicio no encontrado');
    }

    // El barbero, el cliente y el local también deben pertenecer a la empresa.
    const [barber, customer, local] = await Promise.all([
      this.prisma.user.findFirst({
        where: { id: dto.barberId, companyId: user.companyId },
        select: { id: true },
      }),
      dto.customerId
        ? this.prisma.customer.findFirst({
            where: { id: dto.customerId, companyId: user.companyId },
            select: { id: true },
          })
        : Promise.resolve(null),
      this.prisma.local.findFirst({
        where: { id: dto.localId, companyId: user.companyId },
        select: { id: true },
      }),
    ]);
    if (!barber) throw new NotFoundException('Profesional no encontrado');
    if (dto.customerId && !customer) {
      throw new NotFoundException('Cliente no encontrado');
    }
    if (!local) throw new NotFoundException('Local no encontrado');

    // Bloqueo por descanso: no se puede agendar en un día libre del profesional.
    const restCreate = await this.barberOff(dto.barberId, dto.date);
    if (restCreate.off) {
      throw new BadRequestException(
        `El profesional está de descanso ese día (${restCreate.reason}). Por favor elige otra fecha.`,
      );
    }

    const startMinutes = timeToMinutes(dto.startTime);
    const endMinutes = startMinutes + service.duration;

    // El conflicto de horario se busca solo dentro de la misma empresa. Las
    // citas canceladas / no asistió NO ocupan: su horario vuelve a estar libre.
    const appointments = await this.prisma.appointment.findMany({
      where: {
        barberId: dto.barberId,
        date: new Date(dto.date),
        companyId: user.companyId,
        status: {
          notIn: [AppointmentStatus.CANCELADA, AppointmentStatus.NO_ASISTIO],
        },
      },
      include: {
        service: true,
      },
    });

    const conflict = appointments.some((a) => {
      const aStart = timeToMinutes(a.startTime);
      const aEnd = aStart + a.service.duration;

      return startMinutes < aEnd && endMinutes > aStart;
    });

    if (conflict) {
      throw new BadRequestException('Horario no disponible');
    }

    const created = await this.prisma.appointment.create({
      data: {
        date: new Date(dto.date),
        startTime: dto.startTime,
        startMinutes: timeToMinutes(dto.startTime),
        notes: dto.notes,
        serviceId: dto.serviceId,
        barberId: dto.barberId,
        customerId: dto.customerId,
        localId: dto.localId,
        companyId: user.companyId,
        // Toda cita nace CONFIRMADA salvo que se elija otro estado en el form.
        status: dto.status || AppointmentStatus.CONFIRMADA,
      },
    });

    await this.audit.log({
      entity: 'appointment',
      entityId: created.id,
      action: 'CREATE',
      user,
    });

    // Aviso push al barbero de su nueva cita (si no la creó él mismo).
    if (dto.barberId && dto.barberId !== user.id) {
      void this.notifyBarberNewAppointment(created, user.companyId).catch(
        () => null,
      );
    }

    return created;
  }

  // Construye y envía la notificación "Nueva cita" al barbero asignado.
  private async notifyBarberNewAppointment(appt: any, companyId: number) {
    const [service, customer] = await Promise.all([
      appt.serviceId
        ? this.prisma.service.findUnique({
            where: { id: appt.serviceId },
            select: { name: true },
          })
        : null,
      appt.customerId
        ? this.prisma.customer.findUnique({
            where: { id: appt.customerId },
            select: { name: true },
          })
        : null,
    ]);
    const fecha = new Date(appt.date).toLocaleDateString('es-CO', {
      day: '2-digit',
      month: 'short',
    });
    const partes = [
      customer?.name,
      service?.name,
      `${fecha} ${appt.startTime || ''}`.trim(),
    ].filter(Boolean);
    const title = '✂️ Nueva cita asignada';
    const body = partes.join(' · ') || 'Tienes una nueva cita.';
    // Campana (in-app) SOLO al barbero asignado: así la ve aunque no tenga el
    // push del navegador activado. Es suya y de solo lectura.
    await this.notifications
      .create(companyId, appt.barberId, {
        type: 'APPOINTMENT_ASSIGNED',
        title,
        body,
        url: '/dashboard/appointments',
        data: { appointmentId: appt.id },
      })
      .catch(() => null);
    await this.push.sendToUser(appt.barberId, {
      title,
      body,
      url: '/dashboard/appointments',
      tag: `appt-${appt.id}`,
    });
  }

  async update(id: number, dto: any, user: any) {
    const appt = await this.prisma.appointment.findFirst({
      where: {
        id,
        companyId: user.companyId,
      },
      include: {
        service: true,
      },
    });

    if (!appt) {
      throw new NotFoundException('Cita no encontrada');
    }

    const serviceId = dto.serviceId ?? appt.serviceId;
    const barberId = dto.barberId ?? appt.barberId;

    const appointmentDate = dto.date ? new Date(dto.date) : appt.date;

    const startTime = dto.startTime ?? appt.startTime;

    // Bloqueo por descanso del profesional en la fecha (nueva o existente).
    const restDateStr = (dto.date ?? appt.date.toISOString()).slice(0, 10);
    const restUpdate = await this.barberOff(barberId, restDateStr);
    if (restUpdate.off) {
      throw new BadRequestException(
        `El profesional está de descanso ese día (${restUpdate.reason}). Por favor elige otra fecha.`,
      );
    }

    const service = await this.prisma.service.findUnique({
      where: {
        id: serviceId,
      },
    });

    if (!service) {
      throw new NotFoundException('Servicio no encontrado');
    }

    const startMinutes = timeToMinutes(startTime);
    const endMinutes = startMinutes + service.duration;

    const appointments = await this.prisma.appointment.findMany({
      where: {
        barberId,
        date: appointmentDate,
        NOT: {
          id,
        },
        // Las canceladas / no asistió no ocupan el horario.
        status: {
          notIn: [AppointmentStatus.CANCELADA, AppointmentStatus.NO_ASISTIO],
        },
      },
      include: {
        service: true,
      },
    });

    const conflict = appointments.some((a) => {
      const aStart = timeToMinutes(a.startTime);
      const aEnd = aStart + a.service.duration;

      return startMinutes < aEnd && endMinutes > aStart;
    });

    if (conflict) {
      throw new BadRequestException('Horario no disponible');
    }

    const updated = await this.prisma.appointment.update({
      where: {
        id,
      },
      data: {
        date: dto.date ? new Date(dto.date) : appt.date,

        startTime: dto.startTime ?? appt.startTime,
        startMinutes: timeToMinutes(dto.startTime ?? appt.startTime),

        notes: dto.notes ?? appt.notes,

        status: dto.status ?? appt.status,

        serviceId,
        barberId,

        customerId: dto.customerId ?? appt.customerId,

        localId: dto.localId ?? appt.localId,
      },
      include: {
        service: true,
        barber: true,
        customer: true,
        local: true,
      },
    });

    const changes = this.audit.diff(appt, dto, [
      'date',
      'startTime',
      'status',
      'notes',
      'serviceId',
      'barberId',
      'customerId',
      'localId',
    ]);
    await this.audit.log({
      entity: 'appointment',
      entityId: id,
      action: 'UPDATE',
      user,
      changes,
    });

    return updated;
  }

  // Marca (o desmarca) que la cita fue confirmada con el cliente.
  // Citas RECIENTES por confirmar (últimos 15 min, estado PENDIENTE) de la
  // empresa. Para el aviso por voz del panel (nueva reserva). Incluye los datos
  // para anunciarla y el botón de confirmar.
  async recentPending(user: any) {
    const since = new Date(Date.now() - 15 * 60 * 1000);
    const isBarber = ['BARBERO', 'PROFESIONAL'].includes(user.role);
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const rows = await this.prisma.appointment.findMany({
      where: {
        companyId: user.companyId,
        // Incluye las recién confirmadas (la confirmación online es automática).
        status: {
          notIn: [AppointmentStatus.CANCELADA, AppointmentStatus.NO_ASISTIO],
        },
        createdAt: { gte: since },
        // El profesional solo recibe SUS citas (a su nombre); solo visualiza.
        ...(isBarber ? { barberId: user.id } : {}),
        ...(localIds ? { localId: { in: localIds } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        date: true,
        startTime: true,
        createdAt: true,
        clientConfirmed: true,
        customer: { select: { name: true } },
        service: { select: { name: true } },
        barber: { select: { name: true } },
      },
    });
    return { success: true, data: rows };
  }

  // Confirma una cita (estado CONFIRMADA) y AVISA al cliente por correo que su
  // cita fue confirmada. Pensado para el botón "Confirmar" del aviso de nueva
  // cita.
  async confirmAppointment(id: number, user: any) {
    const appt = await this.prisma.appointment.findFirst({
      where: { id, companyId: user.companyId },
      select: { id: true, status: true },
    });
    if (!appt) throw new NotFoundException('Cita no encontrada');

    await this.prisma.appointment.update({
      where: { id },
      data: {
        status: AppointmentStatus.CONFIRMADA,
        clientConfirmed: true,
      },
    });

    await this.audit.log({
      entity: 'appointment',
      entityId: id,
      action: 'UPDATE',
      user,
      changes: { status: AppointmentStatus.CONFIRMADA, clientConfirmed: true },
    });

    // Avísale al cliente por correo que su cita quedó confirmada (best-effort).
    void this.sendAppointmentMail(id, 'confirmed').catch(() => null);

    return { success: true, data: { id, status: AppointmentStatus.CONFIRMADA } };
  }

  // Cambia el estado de una cita de forma RÁPIDA (select del calendario), sin
  // abrir el editor. Si pasa a CONFIRMADA, avisa al cliente por correo.
  async setAppointmentStatus(id: number, statusRaw: string, user: any) {
    const status = String(statusRaw || '').toUpperCase() as AppointmentStatus;
    if (!Object.values(AppointmentStatus).includes(status)) {
      throw new BadRequestException('Estado inválido');
    }
    const appt = await this.prisma.appointment.findFirst({
      where: { id, companyId: user.companyId },
      select: { id: true, status: true },
    });
    if (!appt) throw new NotFoundException('Cita no encontrada');

    const data: any = { status };
    // Confirmar con el cliente queda implícito al marcar CONFIRMADA.
    if (status === AppointmentStatus.CONFIRMADA) data.clientConfirmed = true;

    await this.prisma.appointment.update({ where: { id }, data });
    await this.audit.log({
      entity: 'appointment',
      entityId: id,
      action: 'UPDATE',
      user,
      changes: { status },
    });

    if (status === AppointmentStatus.CONFIRMADA) {
      void this.sendAppointmentMail(id, 'confirmed').catch(() => null);
    }

    return { success: true, data: { id, status } };
  }

  async setClientConfirmed(id: number, confirmed: boolean, user: any) {
    const appt = await this.prisma.appointment.findFirst({
      where: { id, companyId: user.companyId },
    });

    if (!appt) throw new NotFoundException('Cita no encontrada');

    const updated = await this.prisma.appointment.update({
      where: { id },
      data: { clientConfirmed: confirmed },
    });

    const changes = this.audit.diff(appt, { clientConfirmed: confirmed }, [
      'clientConfirmed',
    ]);
    await this.audit.log({
      entity: 'appointment',
      entityId: id,
      action: 'UPDATE',
      user,
      changes,
    });

    return {
      success: true,
      data: { id, clientConfirmed: updated.clientConfirmed },
    };
  }

  async remove(id: number, user: any) {
    const appt = await this.prisma.appointment.findFirst({
      where: { id, companyId: user.companyId },
    });

    if (!appt) throw new NotFoundException();

    await this.prisma.appointment.delete({ where: { id } });

    await this.audit.log({
      entity: 'appointment',
      entityId: id,
      action: 'DELETE',
      user,
    });

    return { success: true };
  }

  // Avanza automáticamente los estados de las citas según la hora actual:
  //   - Llegada su hora de inicio (y aún no termina) → EN_PROCESO
  //   - Pasada su hora de fin (inicio + duración del servicio) → COMPLETADA
  // Nunca toca estados manuales/terminales (CANCELADA, NO_ASISTIO). Si se pasa
  // companyId solo procesa esa empresa; sin él, todas (uso del cron).
  async runAutoTransitions(companyId?: number) {
    const now = new Date();

    const appointments = await this.prisma.appointment.findMany({
      where: {
        status: { in: ACTIVE_STATUSES },
        ...(companyId ? { companyId } : {}),
      },
      include: { service: { select: { duration: true } } },
    });

    const toEnProceso: number[] = [];
    const toCompletada: number[] = [];

    for (const a of appointments) {
      const start = this.startInstant(a.date, a.startTime);
      const end = new Date(
        start.getTime() + (a.service?.duration || 0) * 60000,
      );

      if (now >= end) {
        if (a.status !== AppointmentStatus.COMPLETADA) toCompletada.push(a.id);
      } else if (now >= start) {
        if (a.status !== AppointmentStatus.EN_PROCESO) toEnProceso.push(a.id);
      }
    }

    if (toEnProceso.length) {
      await this.prisma.appointment.updateMany({
        where: { id: { in: toEnProceso } },
        data: { status: AppointmentStatus.EN_PROCESO },
      });
    }

    if (toCompletada.length) {
      await this.prisma.appointment.updateMany({
        where: { id: { in: toCompletada } },
        data: { status: AppointmentStatus.COMPLETADA },
      });
    }

    return {
      enProceso: toEnProceso.length,
      completadas: toCompletada.length,
    };
  }

  // Recordatorios por CORREO al cliente: faltando 3, 2 y 1 día para su cita.
  // Corre una vez al día (08:00 Colombia = 13:00 UTC). Como selecciona por el
  // día exacto (+3/+2/+1), cada cita recibe un solo correo por cada marca sin
  // depender de ninguna columna nueva en la base de datos.
  async sendAppointmentDayReminders(): Promise<number> {
    const startDay = this.colombiaTodayMidnightUtc();
    let sent = 0;
    for (const daysLeft of [1, 2, 3]) {
      const dayStart = new Date(startDay.getTime() + daysLeft * 86400000);
      const dayEnd = new Date(dayStart.getTime() + 86400000);
      const appts = await this.prisma.appointment.findMany({
        where: {
          date: { gte: dayStart, lt: dayEnd },
          status: {
            in: [AppointmentStatus.PENDIENTE, AppointmentStatus.CONFIRMADA],
          },
          customer: { email: { not: null } },
        },
        select: {
          id: true,
          local: { select: { notifyConfig: true } },
        },
      });
      for (const a of appts) {
        // Recordatorio por correo: respeta el interruptor de ESTA sede (activo
        // por defecto).
        const notify = resolveLocalNotify(a.local?.notifyConfig);
        if (!notify.appointments.emailReminder) continue;
        const ok = await this.sendAppointmentMail(
          a.id,
          'reminder',
          daysLeft,
        ).catch(() => false);
        if (ok) sent++;
      }
    }
    return sent;
  }

  @Cron('0 13 * * *') // 13:00 UTC = 08:00 Colombia
  async handleAppointmentRemindersCron() {
    try {
      const n = await this.sendAppointmentDayReminders();
      if (n) this.logger.log(`Recordatorios de cita por correo enviados: ${n}`);
    } catch (e: any) {
      this.logger.error(`Recordatorios por correo fallaron: ${e?.message}`);
    }
  }

  // Cron global: mantiene los estados al día y envía los recordatorios de cita
  // al barbero (aunque nadie abra la app).
  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleAutoTransitionsCron() {
    try {
      const res = await this.runAutoTransitions();
      if (res.enProceso || res.completadas) {
        this.logger.log(
          `Auto-transición: ${res.enProceso} en proceso, ${res.completadas} completadas`,
        );
      }
    } catch (e: any) {
      this.logger.error(`Auto-transición falló: ${e?.message}`);
    }
    try {
      const n = await this.sendDueReminders();
      if (n) this.logger.log(`Recordatorios de cita enviados: ${n}`);
    } catch (e: any) {
      this.logger.error(`Recordatorios de cita fallaron: ${e?.message}`);
    }
    try {
      const n = await this.sendDueWhatsapp();
      if (n) this.logger.log(`WhatsApp de cita enviados al cliente: ${n}`);
    } catch (e: any) {
      this.logger.error(`WhatsApp de cita fallaron: ${e?.message}`);
    }
  }

  // Credenciales del WhatsApp CENTRAL de Pegazo (el número que ya está en Meta).
  // Los recordatorios/confirmaciones de cita SIEMPRE salen de este número, igual
  // que las confirmaciones de pedido, para que cada negocio siga usando su propia
  // app de WhatsApp Business con normalidad. El nombre del negocio viaja dentro
  // del mensaje (variable de la plantilla). Devuelve null si no está configurado.
  private resolvePegazoWhatsapp(): {
    token: string;
    phoneId: string;
    reminderTemplate: string | null;
    confirmTemplate: string | null;
    lang: string;
  } | null {
    const token = process.env.WA_PEGAZO_TOKEN;
    const phoneId = process.env.WA_PEGAZO_PHONE_ID;
    if (!token || !phoneId) return null;
    return {
      token,
      phoneId,
      reminderTemplate: process.env.WA_PEGAZO_APPT_REMINDER_TEMPLATE || null,
      confirmTemplate: process.env.WA_PEGAZO_APPT_CONFIRM_TEMPLATE || null,
      lang: process.env.WA_PEGAZO_LANG || 'es',
    };
  }

  // Asegura (y devuelve) el token del enlace de confirmación de una cita.
  private async ensureConfirmToken(
    appointmentId: number,
    current: string | null,
  ): Promise<string> {
    if (current) return current;
    const token = randomBytes(16).toString('hex');
    await this.prisma.appointment.update({
      where: { id: appointmentId },
      data: { confirmToken: token },
    });
    return token;
  }

  // Envía al CLIENTE por WhatsApp (desde el número central de Pegazo) el
  // recordatorio (24h antes) o la confirmación (1h antes, con enlace para
  // confirmar). Reutiliza la misma mecánica que las confirmaciones de pedido.
  // Devuelve true solo si Meta aceptó el envío. Nunca lanza.
  private async sendAppointmentWhatsapp(
    appointmentId: number,
    kind: 'reminder' | 'confirm',
  ): Promise<boolean> {
    const wa = this.resolvePegazoWhatsapp();
    const template =
      kind === 'reminder' ? wa?.reminderTemplate : wa?.confirmTemplate;
    if (!this.whatsapp || !wa || !template) return false;

    const appt = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        service: { select: { name: true } },
        barber: { select: { name: true } },
        local: { select: { name: true, address: true } },
        customer: { select: { name: true, phone: true } },
      },
    });
    const phone = String(appt?.customer?.phone || '').replace(/\D/g, '');
    if (!appt || !phone) return false;

    // Nombre del negocio que ve el cliente: el del LOCAL de la cita si la empresa
    // tiene varias sedes; si solo hay una, el de la empresa.
    const company: any = await this.prisma.company.findUnique({
      where: { id: appt.companyId },
      select: { name: true, mailFromName: true, websiteName: true },
    });
    const localCount = await this.prisma.local.count({
      where: { companyId: appt.companyId, status: { not: 'ELIMINADO' as any } },
    });
    const businessName =
      (localCount > 1 && appt.local?.name) ||
      company?.name ||
      company?.websiteName ||
      company?.mailFromName ||
      'tu negocio';

    const customerName = appt.customer?.name || 'Hola';
    const serviceName = appt.service?.name || 'tu servicio';
    const professionalName = appt.barber?.name || 'nuestro equipo';
    const placeName =
      [appt.local?.name, appt.local?.address].filter(Boolean).join(' · ') ||
      businessName;
    const timeLabel = appt.startTime || 'la hora acordada';
    const dateLabel = new Date(appt.date).toLocaleDateString('es-CO', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });

    if (kind === 'reminder') {
      // {{1}} cliente · {{2}} negocio · {{3}} fecha · {{4}} hora · {{5}} servicio
      // · {{6}} profesional · {{7}} lugar.
      return this.whatsapp.sendOrderTemplate({
        token: wa.token,
        phoneId: wa.phoneId,
        template,
        lang: wa.lang,
        to: phone,
        bodyParams: [
          customerName,
          businessName,
          dateLabel,
          timeLabel,
          serviceName,
          professionalName,
          placeName,
        ],
      });
    }

    // confirm: {{1}} cliente · {{2}} negocio · {{3}} hora · {{4}} servicio ·
    // {{5}} lugar. Botón URL dinámico = el token del enlace de confirmación
    // (base de la plantilla: https://pegazo.co/cita/confirmar?t=).
    const token = await this.ensureConfirmToken(appt.id, appt.confirmToken);
    return this.whatsapp.sendOrderTemplate({
      token: wa.token,
      phoneId: wa.phoneId,
      template,
      lang: wa.lang,
      to: phone,
      bodyParams: [
        customerName,
        businessName,
        timeLabel,
        serviceName,
        placeName,
      ],
      buttonUrlSuffix: token,
    });
  }

  // Pase del cron (cada 5 min): envía el recordatorio 24h antes y la confirmación
  // 1h antes a los clientes con teléfono, desde el número central de Pegazo. Usa
  // waReminderSentAt / waConfirmSentAt como dedup para no repetir. Activo por
  // defecto por sede; cada local puede apagar su recordatorio/confirmación desde
  // Configuración (Local.notifyConfig). Solo corre si el WhatsApp central está
  // configurado.
  private async sendDueWhatsapp(): Promise<number> {
    const wa = this.resolvePegazoWhatsapp();
    if (!this.whatsapp || !wa || (!wa.reminderTemplate && !wa.confirmTemplate)) {
      return 0;
    }

    const now = new Date();
    const startDay = this.colombiaTodayMidnightUtc();
    const appts = await this.prisma.appointment.findMany({
      where: {
        status: {
          in: [AppointmentStatus.CONFIRMADA, AppointmentStatus.PENDIENTE],
        },
        date: {
          gte: startDay,
          lt: new Date(startDay.getTime() + 3 * 86400000),
        },
        customer: { phone: { not: null } },
        OR: [{ waReminderSentAt: null }, { waConfirmSentAt: null }],
      },
      select: {
        id: true,
        date: true,
        startTime: true,
        localId: true,
        local: { select: { notifyConfig: true } },
        waReminderSentAt: true,
        waConfirmSentAt: true,
      },
    });

    let sent = 0;
    for (const a of appts) {
      const start = this.startInstant(a.date, a.startTime);
      const mins = Math.round((start.getTime() - now.getTime()) / 60000);
      if (mins <= 0) continue;

      // Config efectiva de ESTA sede (activo por defecto). Cada canal se gobierna
      // por separado.
      const notify = resolveLocalNotify(a.local?.notifyConfig);

      // Confirmación: dentro de la última hora antes de la cita.
      if (
        mins <= 60 &&
        !a.waConfirmSentAt &&
        wa.confirmTemplate &&
        notify.appointments.waConfirm
      ) {
        const ok = await this.sendAppointmentWhatsapp(a.id, 'confirm').catch(
          () => false,
        );
        if (ok) {
          await this.prisma.appointment.update({
            where: { id: a.id },
            data: { waConfirmSentAt: new Date() },
          });
          sent++;
        }
        continue;
      }

      // Recordatorio: al cruzar la marca de 24h antes (y por encima de 1h, para
      // no solaparse con la confirmación).
      if (
        mins > 60 &&
        mins <= 1440 &&
        !a.waReminderSentAt &&
        wa.reminderTemplate &&
        notify.appointments.waReminder
      ) {
        const ok = await this.sendAppointmentWhatsapp(a.id, 'reminder').catch(
          () => false,
        );
        if (ok) {
          await this.prisma.appointment.update({
            where: { id: a.id },
            data: { waReminderSentAt: new Date() },
          });
          sent++;
        }
      }
    }
    return sent;
  }

  // Envío MANUAL desde el módulo de citas: el negocio toca "Enviar recordatorio"
  // o "Enviar confirmación" en una cita concreta. Explícito, así que NO depende
  // del interruptor automático de la sede (pero sí necesita teléfono del cliente
  // y el WhatsApp central configurado). Respeta el acceso por local.
  async sendAppointmentWhatsappNow(
    appointmentId: number,
    kind: 'reminder' | 'confirm',
    user: any,
  ) {
    if (kind !== 'reminder' && kind !== 'confirm') {
      throw new BadRequestException('Tipo de mensaje no válido.');
    }
    const appt = await this.prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: {
        id: true,
        localId: true,
        companyId: true,
        customer: { select: { phone: true } },
      },
    });
    if (!appt) throw new NotFoundException('Cita no encontrada.');
    await assertLocalAccess(this.prisma, user, appt.localId);

    const phone = String(appt.customer?.phone || '').replace(/\D/g, '');
    if (!phone) {
      throw new BadRequestException(
        'El cliente no tiene un teléfono registrado. Agrégaselo en su ficha para poder enviarle el mensaje por WhatsApp.',
      );
    }

    const wa = this.resolvePegazoWhatsapp();
    const template =
      kind === 'reminder' ? wa?.reminderTemplate : wa?.confirmTemplate;
    if (!this.whatsapp || !wa || !template) {
      throw new BadRequestException(
        'El WhatsApp de recordatorios aún no está configurado. Contacta al soporte.',
      );
    }

    const ok = await this.sendAppointmentWhatsapp(appt.id, kind).catch(
      () => false,
    );
    if (!ok) {
      throw new BadRequestException(
        'No se pudo enviar el mensaje por WhatsApp. Intenta de nuevo en un momento.',
      );
    }

    // Marca el envío para que el automático no lo repita.
    await this.prisma.appointment.update({
      where: { id: appt.id },
      data:
        kind === 'confirm'
          ? { waConfirmSentAt: new Date() }
          : { waReminderSentAt: new Date() },
    });

    return {
      success: true,
      message:
        kind === 'confirm'
          ? 'Confirmación enviada por WhatsApp.'
          : 'Recordatorio enviado por WhatsApp.',
    };
  }

  // El CLIENTE confirma su cita tocando el enlace del WhatsApp. Público (el token
  // es único y secreto). Idempotente: no duplica el aviso ni cambia nada dos veces.
  async confirmAppointmentByToken(token: string) {
    const t = String(token || '').trim();
    if (!t) throw new BadRequestException('Falta el código de confirmación.');
    const appt = await this.prisma.appointment.findUnique({
      where: { confirmToken: t },
      select: { id: true, clientConfirmed: true, status: true, companyId: true },
    });
    if (!appt) throw new NotFoundException('No encontramos esa cita.');

    const already = appt.clientConfirmed;
    if (!already) {
      const data: any = { clientConfirmed: true };
      // Una cita pendiente pasa a confirmada; nunca pisa una completada/cancelada.
      if (appt.status === AppointmentStatus.PENDIENTE) {
        data.status = AppointmentStatus.CONFIRMADA;
      }
      await this.prisma.appointment.update({
        where: { id: appt.id },
        data,
      });
      this.realtime?.emit(appt.companyId, 'appointments', 'update');
    }
    return { success: true, alreadyConfirmed: already };
  }

  // Resumen de la cita para la página de confirmación (el cliente revisa sus
  // datos antes de confirmar). Se identifica SOLO por el token. No expone datos
  // sensibles más allá de lo necesario.
  async getAppointmentSummaryByToken(token: string) {
    const t = String(token || '').trim();
    if (!t) throw new BadRequestException('Falta el código de confirmación.');
    const appt = await this.prisma.appointment.findUnique({
      where: { confirmToken: t },
      include: {
        service: { select: { name: true } },
        barber: { select: { name: true } },
        local: { select: { name: true, address: true } },
        customer: { select: { name: true } },
        company: {
          select: { name: true, logo: true, primaryColor: true },
        },
      },
    });
    if (!appt) throw new NotFoundException('No encontramos esa cita.');

    const localCount = await this.prisma.local.count({
      where: { companyId: appt.companyId, status: { not: 'ELIMINADO' as any } },
    });
    const businessName =
      (localCount > 1 && appt.local?.name) || appt.company?.name || 'Tu negocio';
    const dateLabel = new Date(appt.date).toLocaleDateString('es-CO', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });

    return {
      alreadyConfirmed: appt.clientConfirmed,
      cancelled: appt.status === AppointmentStatus.CANCELADA,
      business: {
        name: businessName,
        logo: appt.company?.logo || null,
        color: appt.company?.primaryColor || null,
      },
      customer: { name: appt.customer?.name || null },
      appointment: {
        dateLabel,
        time: appt.startTime,
        service: appt.service?.name || null,
        professional: appt.barber?.name || null,
        place:
          [appt.local?.name, appt.local?.address].filter(Boolean).join(' · ') ||
          businessName,
      },
    };
  }

  // Envía al barbero un recordatorio push de las citas próximas (dentro de los
  // siguientes ~20 min) que aún no se hayan avisado. Marca reminderSent para no
  // repetir. El corte de aviso coincide con la frecuencia del cron (5 min).
  private async sendDueReminders() {
    const now = new Date();
    const REMIND_MIN = 20;
    const startDay = this.colombiaTodayMidnightUtc();
    const appts = await this.prisma.appointment.findMany({
      where: {
        reminderSent: false,
        status: {
          in: [AppointmentStatus.CONFIRMADA, AppointmentStatus.PENDIENTE],
        },
        date: {
          gte: startDay,
          lt: new Date(startDay.getTime() + 2 * 86400000),
        },
      },
      include: {
        service: { select: { name: true } },
        customer: { select: { name: true } },
      },
    });

    const dueIds: number[] = [];
    for (const a of appts) {
      const start = this.startInstant(a.date, a.startTime);
      const mins = Math.round((start.getTime() - now.getTime()) / 60000);
      if (mins <= 0 || mins > REMIND_MIN) continue;
      dueIds.push(a.id);
      const partes = [a.customer?.name, a.service?.name, a.startTime].filter(
        Boolean,
      );
      void this.push
        .sendToUser(a.barberId, {
          title: `⏰ Cita en ${mins} min`,
          body: partes.join(' · ') || 'Tienes una cita próxima.',
          url: '/dashboard/appointments',
          tag: `appt-reminder-${a.id}`,
        })
        .catch(() => null);
    }

    if (dueIds.length) {
      await this.prisma.appointment.updateMany({
        where: { id: { in: dueIds } },
        data: { reminderSent: true },
      });
    }
    return dueIds.length;
  }

  // Agenda para el modal de inicio de sesión y los recordatorios: citas de hoy
  // y mañana (calendario Colombia), excluyendo las canceladas. Solo empresas
  // con el módulo de citas habilitado por su plan.
  async getAgenda(user: any, query: any = {}) {
    await this.planLimits.assertModule(user.companyId, 'appointments');
    await this.runAutoTransitions(user.companyId).catch(() => null);

    const localIds = await getAccessibleLocalIds(this.prisma, user);
    // Sede activa del selector global (si se eligió una accesible).
    const scoped = resolveScopedLocalId(localIds, query?.localId);

    const today = this.colombiaTodayMidnightUtc();
    const tomorrow = new Date(today.getTime() + 24 * 3600 * 1000);
    const dayAfter = new Date(today.getTime() + 48 * 3600 * 1000);
    // Ventana de la semana: del día actual en adelante (7 días), nunca hacia atrás.
    const weekEnd = new Date(today.getTime() + 7 * 24 * 3600 * 1000);

    const isBarber = ['BARBERO', 'PROFESIONAL'].includes(user.role);

    const where: any = {
      companyId: user.companyId,
      date: { gte: today, lt: weekEnd },
      // Nunca canceladas. Al barbero se le muestran TODOS los estados menos las
      // completadas (confirmada, pendiente, en proceso, no asistió).
      status: isBarber
        ? {
            notIn: [
              AppointmentStatus.COMPLETADA,
              AppointmentStatus.CANCELADA,
            ],
          }
        : { not: AppointmentStatus.CANCELADA },
    };

    applyLocalFilter(where, user, localIds);
    if (scoped) where.localId = scoped;

    // El barbero/profesional solo ve SU agenda.
    if (isBarber) {
      where.barberId = user.id;
    }

    const items = await this.prisma.appointment.findMany({
      where,
      include: {
        service: { select: { id: true, name: true, duration: true } },
        barber: { select: { id: true, name: true } },
        customer: { select: { id: true, name: true, phone: true } },
        local: { select: { id: true, name: true } },
      },
      orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
    });

    const tomorrowMs = tomorrow.getTime();
    const dayAfterMs = dayAfter.getTime();
    const todayList: any[] = [];
    const tomorrowList: any[] = [];
    const weekList: any[] = []; // del día actual en adelante (toda la ventana)

    for (const a of items) {
      const start = this.startInstant(a.date, a.startTime);
      const end = new Date(
        start.getTime() + (a.service?.duration || 0) * 60000,
      );

      const item = {
        id: a.id,
        status: a.status,
        startTime: a.startTime,
        notes: a.notes,
        clientConfirmed: a.clientConfirmed,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        service: a.service,
        barber: a.barber,
        customer: a.customer,
        local: a.local,
      };

      const t = a.date.getTime();
      if (t < tomorrowMs) todayList.push(item);
      else if (t < dayAfterMs) tomorrowList.push(item);
      // "Semana" incluye todo lo próximo (hoy en adelante).
      weekList.push(item);
    }

    return {
      success: true,
      data: { today: todayList, tomorrow: tomorrowList, week: weekList },
    };
  }

  // Mis citas por rango: HOY / MAÑANA / SEMANA (dom→sáb) / MES (mes actual).
  // Para el barbero/profesional va forzada a SUS citas; para el resto respeta
  // el filtro de local. Excluye canceladas.
  async myAppointments(user: any, rangeRaw?: string) {
    await this.planLimits.assertModule(user.companyId, 'appointments');
    await this.runAutoTransitions(user.companyId).catch(() => null);

    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const today = this.colombiaTodayMidnightUtc();
    const DAY = 24 * 3600 * 1000;
    const range = ['today', 'tomorrow', 'week', 'month'].includes(rangeRaw || '')
      ? (rangeRaw as string)
      : 'today';

    let gte: Date;
    let lt: Date;
    if (range === 'tomorrow') {
      gte = new Date(today.getTime() + DAY);
      lt = new Date(today.getTime() + 2 * DAY);
    } else if (range === 'week') {
      const dow = today.getUTCDay(); // 0=domingo
      gte = new Date(today.getTime() - dow * DAY);
      lt = new Date(gte.getTime() + 7 * DAY);
    } else if (range === 'month') {
      gte = new Date(
        Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1),
      );
      lt = new Date(
        Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1),
      );
    } else {
      gte = today;
      lt = new Date(today.getTime() + DAY);
    }

    const where: any = {
      companyId: user.companyId,
      date: { gte, lt },
      status: { not: AppointmentStatus.CANCELADA },
    };
    applyLocalFilter(where, user, localIds);
    if (['BARBERO', 'PROFESIONAL'].includes(user.role)) {
      where.barberId = user.id;
    }

    const items = await this.prisma.appointment.findMany({
      where,
      include: {
        service: { select: { id: true, name: true, duration: true } },
        barber: { select: { id: true, name: true } },
        customer: { select: { id: true, name: true, phone: true } },
        local: { select: { id: true, name: true } },
      },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    });

    const data = items.map((a) => {
      const start = this.startInstant(a.date, a.startTime);
      const end = new Date(
        start.getTime() + (a.service?.duration || 0) * 60000,
      );
      return {
        id: a.id,
        status: a.status,
        startTime: a.startTime,
        notes: a.notes,
        clientConfirmed: a.clientConfirmed,
        date: a.date.toISOString().slice(0, 10),
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        service: a.service,
        barber: a.barber,
        customer: a.customer,
        local: a.local,
      };
    });

    return { success: true, data, range };
  }

  // Devuelve los horarios disponibles para un barbero, fecha y servicio dado
  // Citas de un mes (para la vista de calendario de la agenda). Respeta acceso
  // por sede y el blindaje del barbero (solo ve las suyas).
  async getMonth(user: any, query: any) {
    const year = Number(query.year) || new Date().getFullYear();
    const month = Number(query.month); // 0-11
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const where: any = { companyId: user.companyId };
    applyLocalFilter(where, user, localIds);
    if (query.barberId && /^\d+$/.test(String(query.barberId))) {
      where.barberId = Number(query.barberId);
    }
    // El dueño puede acotar el calendario a una sede (?localId por id).
    if (query.localId && /^\d+$/.test(String(query.localId))) {
      const req = Number(query.localId);
      where.AND = where.AND || [];
      where.AND.push({ localId: localIds === null || localIds.includes(req) ? req : -1 });
    }
    if (['BARBERO', 'PROFESIONAL'].includes(user.role)) {
      where.barberId = user.id;
    }
    where.date = {
      gte: new Date(Date.UTC(year, month, 1)),
      lt: new Date(Date.UTC(year, month + 1, 1)),
    };
    const appts = await this.prisma.appointment.findMany({
      where,
      orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
      select: {
        id: true,
        date: true,
        startTime: true,
        status: true,
        // clientConfirmed + telefono del cliente: para el boton "Confirmar por
        // WhatsApp" en las tarjetas del dia del calendario.
        clientConfirmed: true,
        barber: { select: { id: true, name: true } },
        service: { select: { name: true } },
        customer: { select: { name: true, phone: true } },
        local: { select: { id: true, name: true } },
      },
    });
    return { success: true, data: appts };
  }

  // ¿El profesional descansa ese día? (día de la semana recurrente o fecha
  // puntual de ausencia). Devuelve el motivo para mostrar un mensaje claro.
  // Horario de atención efectivo del negocio para una fecha concreta. Fuente
  // ÚNICA que usan tanto la disponibilidad como la reserva pública: respeta el
  // horario por DÍA de la semana (bookingConfig.weekHours, clave 0=Dom..6=Sáb) y,
  // si ese día no está configurado, cae al rango general openHour/closeHour.
  resolveBusinessHours(
    company: {
      openHour?: number | null;
      closeHour?: number | null;
      bookingConfig?: any;
    } | null,
    date: string,
    localId?: number | null,
  ): { closed: boolean; startHour: number; endHour: number } {
    const weekday = new Date(
      `${String(date).slice(0, 10)}T00:00:00Z`,
    ).getUTCDay();
    const cfg: any = company?.bookingConfig || {};
    // CADA LOCAL maneja su horario: se prefiere el de la sede; si no tiene, se
    // usa el horario general de la empresa.
    const localCfg =
      localId != null ? cfg.localHours?.[String(localId)] : null;

    // EXCEPCIONES POR FECHA (días especiales): si existe una excepción para ESTE
    // día exacto manda sobre el horario semanal, sin afectar a los demás días.
    // Precedencia: excepción de la sede → excepción general (p. ej. festivo de
    // toda la empresa). Clave 'YYYY-MM-DD'.
    const dateKey = String(date).slice(0, 10);
    const override =
      localCfg?.dateOverrides?.[dateKey] ?? cfg.dateOverrides?.[dateKey] ?? null;
    if (override) {
      if (override.closed) return { closed: true, startHour: 0, endHour: 0 };
      const startHour =
        override.open ?? localCfg?.openHour ?? company?.openHour ?? 9;
      const endHour =
        override.close ?? localCfg?.closeHour ?? company?.closeHour ?? 20;
      return { closed: false, startHour, endHour };
    }

    const weekHours: any = localCfg?.weekHours || cfg.weekHours || null;
    const dayCfg = weekHours ? weekHours[String(weekday)] : null;
    if (dayCfg?.closed) return { closed: true, startHour: 0, endHour: 0 };
    const startHour =
      dayCfg?.open ?? localCfg?.openHour ?? company?.openHour ?? 9;
    const endHour =
      dayCfg?.close ?? localCfg?.closeHour ?? company?.closeHour ?? 20;
    return { closed: false, startHour, endHour };
  }

  async barberOff(
    barberId: number | string,
    dateStr: string,
  ): Promise<{ off: boolean; reason: string | null }> {
    const id = Number(barberId);
    if (!id || !dateStr) return { off: false, reason: null };
    const day = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
    const weekday = day.getUTCDay(); // 0=Dom..6=Sáb

    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { restWeekdays: true },
    });
    if (user?.restWeekdays?.includes(weekday)) {
      return { off: true, reason: 'Descanso semanal' };
    }
    const specific = await this.prisma.employeeTimeOff.findFirst({
      where: { userId: id, date: day },
      select: { reason: true },
    });
    if (specific) {
      return { off: true, reason: specific.reason || 'Día libre' };
    }
    return { off: false, reason: null };
  }

  async getAvailability(query: any) {
    const {
      barberId,
      date,
      serviceId,
      localId, // sede: su horario manda (cada local el suyo)
      appointmentId, // opcional cuando se edita
    } = query;

    if (!barberId || !date || !serviceId) {
      throw new BadRequestException('Faltan datos');
    }

    // Si el profesional descansa ese día, no hay horarios disponibles.
    const rest = await this.barberOff(barberId, date);
    if (rest.off) {
      return { off: true, reason: rest.reason, slots: [] };
    }

    const service = await this.prisma.service.findUnique({
      where: {
        id: Number(serviceId),
      },
    });

    if (!service) {
      throw new NotFoundException('Servicio no encontrado');
    }

    const duration = service.duration;

    // Si la cita es para HOY (calendario Colombia), no ofrecer horas que ya
    // pasaron: solo de la hora actual en adelante.
    const colNow = new Date(Date.now() - COLOMBIA_OFFSET_MIN * 60000);
    const todayStr = `${colNow.getUTCFullYear()}-${String(
      colNow.getUTCMonth() + 1,
    ).padStart(2, '0')}-${String(colNow.getUTCDate()).padStart(2, '0')}`;
    const isToday = date === todayStr;
    const nowMinutes = colNow.getUTCHours() * 60 + colNow.getUTCMinutes();

    // Horario de atención configurable de la empresa. Puede ser por DÍA de la
    // semana (bookingConfig.weekHours, clave 0=Dom..6=Sáb) o, si no hay por-día,
    // el rango general (openHour/closeHour, por defecto 9–20).
    const company = await this.prisma.company.findUnique({
      where: { id: service.companyId },
      select: { openHour: true, closeHour: true, bookingConfig: true },
    });

    const { closed, startHour, endHour } = this.resolveBusinessHours(
      company,
      date,
      localId ? Number(localId) : null,
    );

    // Día marcado como cerrado: no hay horarios.
    if (closed) {
      return { off: true, reason: 'Cerrado ese día', slots: [] };
    }

    const interval = 10;

    const slots: number[] = [];

    for (
      let minutes = startHour * 60;
      minutes < endHour * 60;
      minutes += interval
    ) {
      slots.push(minutes);
    }

    const appointments = await this.prisma.appointment.findMany({
      where: {
        barberId: Number(barberId),
        // Las canceladas y las de "no asistió" NO ocupan la agenda: su hora
        // vuelve a quedar libre para ofrecerla.
        status: {
          notIn: [AppointmentStatus.CANCELADA, AppointmentStatus.NO_ASISTIO],
        },
        ...(appointmentId && {
          NOT: {
            id: Number(appointmentId),
          },
        }),
      },
      include: {
        service: true,
      },
    });

    const sameDayAppointments = appointments.filter((appointment) => {
      const appointmentDate = appointment.date.toISOString().split('T')[0];

      return appointmentDate === date;
    });

    const normalizedAppointments = sameDayAppointments.map((appointment) => {
      const start = timeToMinutes(appointment.startTime);
      const end = start + appointment.service.duration;

      return {
        start,
        end,
      };
    });

    const available = slots.filter((slotStart) => {
      const slotEnd = slotStart + duration;

      if (slotEnd > endHour * 60) {
        return false;
      }

      // Hoy: descartar las horas ya pasadas.
      if (isToday && slotStart < nowMinutes) {
        return false;
      }

      return !normalizedAppointments.some((appointment) => {
        return slotStart < appointment.end && slotEnd > appointment.start;
      });
    });

    const visibleSlots = available.filter((minutes) => minutes % 30 === 0);

    return {
      off: false,
      reason: null,
      slots: visibleSlots.map((minutes) => minutesToColombiaHour(minutes)),
    };
  }
}
