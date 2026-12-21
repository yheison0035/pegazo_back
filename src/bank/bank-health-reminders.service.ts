import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '@/prisma.service';
import { MailService } from '@/mail/mail.service';
import { NotificationsService } from '@/notifications/notifications.service';

const DAY = 86400000;
// Días sin recibir una consignación (estando activo) antes de avisar.
const STALE_DAYS = 3;
// No repetir el aviso a la misma empresa en menos de estos días (anti-spam).
const THROTTLE_DAYS = 7;

type Problem = 'roto' | 'en_riesgo';

// Aviso PROACTIVO cuando el canal de consignaciones deja de recibir o el
// ayudante quedó con el enlace viejo. Es justo lo que le faltó a quien cambió
// la llave y se quedó semanas sin avisos sin que nadie se lo dijera.
@Injectable()
export class BankHealthRemindersService {
  private readonly logger = new Logger(BankHealthRemindersService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private notifications: NotificationsService,
  ) {}

  // Diario a las 08:00 Colombia (13:00 UTC), como el resto de recordatorios.
  @Cron('0 13 * * *')
  async run() {
    try {
      await this.checkAll();
    } catch (e) {
      this.logger.warn(`BankHealthReminders falló: ${e}`);
    }
  }

  // Estado de un scope (empresa o sede): roto > nunca > en_riesgo > ok.
  private async scopeStatus(
    companyId: number,
    localId: number | null,
  ): Promise<{ status: 'ok' | 'en_riesgo' | 'roto' | 'nunca'; daysSinceLast: number | null }> {
    const invalid = await this.prisma.bankInvalidHit.findFirst({
      where: { companyId, ...(localId ? { localId } : {}) },
      select: { id: true },
    });
    if (invalid) return { status: 'roto', daysSinceLast: null };

    const last = await this.prisma.bankDeposit.findFirst({
      where: { companyId, ...(localId ? { localId } : {}) },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (!last) return { status: 'nunca', daysSinceLast: null };
    const days = Math.floor((Date.now() - last.createdAt.getTime()) / DAY);
    if (days >= STALE_DAYS) return { status: 'en_riesgo', daysSinceLast: days };
    return { status: 'ok', daysSinceLast: days };
  }

  // ¿Ya se le avisó a esta empresa hace poco? (anti-spam, sin migración: usa el
  // historial de notificaciones in-app tipo BANK_HEALTH).
  private async recentlyAlerted(companyId: number): Promise<boolean> {
    const last = await this.prisma.notification.findFirst({
      where: { companyId, type: 'BANK_HEALTH' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (!last) return false;
    return Date.now() - last.createdAt.getTime() < THROTTLE_DAYS * DAY;
  }

  async checkAll() {
    // Scopes a revisar: empresas con token de empresa activo + sedes con token
    // propio activo. Se agrupan por empresa para enviar UN solo aviso por empresa.
    const companies = await this.prisma.company.findMany({
      where: { bankNotifyEnabled: true },
      select: { id: true, name: true, email: true },
    });
    const locals = await this.prisma.localBankNotify.findMany({
      where: { enabled: true },
      select: {
        companyId: true,
        localId: true,
        company: { select: { name: true, email: true } },
      },
    });

    // companyId -> { name, email, scopes:[{localId|null}] }
    const byCompany = new Map<
      number,
      { name: string; email: string | null; scopes: (number | null)[] }
    >();
    for (const c of companies) {
      byCompany.set(c.id, { name: c.name, email: c.email, scopes: [null] });
    }
    for (const l of locals) {
      const entry =
        byCompany.get(l.companyId) ||
        { name: l.company?.name || '', email: l.company?.email || null, scopes: [] };
      entry.scopes.push(l.localId);
      byCompany.set(l.companyId, entry);
    }

    let alerted = 0;
    for (const [companyId, info] of byCompany) {
      // Peor problema entre todos los scopes de la empresa.
      let problem: Problem | null = null;
      let worstDays: number | null = null;
      for (const localId of info.scopes) {
        const { status, daysSinceLast } = await this.scopeStatus(companyId, localId);
        if (status === 'roto') {
          problem = 'roto';
          break; // roto es lo más grave, no hace falta seguir
        }
        if (status === 'en_riesgo') {
          problem = 'en_riesgo';
          if (daysSinceLast != null && (worstDays == null || daysSinceLast > worstDays)) {
            worstDays = daysSinceLast;
          }
        }
      }
      if (!problem) continue;
      if (await this.recentlyAlerted(companyId)) continue;

      await this.alert(companyId, info.name, info.email, problem, worstDays);
      alerted += 1;
    }

    if (alerted) this.logger.log(`Avisos de salud del banco enviados: ${alerted}`);
    return { alerted };
  }

  private async alert(
    companyId: number,
    companyName: string,
    email: string | null,
    problem: Problem,
    daysSinceLast: number | null,
  ) {
    const body =
      problem === 'roto'
        ? 'Tu ayudante usa el enlace viejo: las consignaciones no están llegando. Entra y actualízalo.'
        : `${
            daysSinceLast != null ? `Hace ${daysSinceLast} día(s) ` : ''
          }no entra ninguna consignación, aunque el aviso está activo. Revisa la conexión.`;

    // Campana (dueño/administrador). Esto también sirve de marca anti-spam.
    await this.notifications
      .createForRoles(companyId, ['SUPER_ADMIN', 'ADMIN'], {
        type: 'BANK_HEALTH',
        title: 'Revisa tus consignaciones',
        body,
        url: '/dashboard/bank',
        data: { problem },
      })
      .catch(() => null);

    // Correo al negocio (si tiene correo de contacto).
    if (email) {
      await this.mail
        .sendBankHealthAlert({ to: email, companyName, problem, daysSinceLast })
        .catch(() => null);
    }
  }
}
