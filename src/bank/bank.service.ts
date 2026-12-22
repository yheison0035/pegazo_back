import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { randomBytes, createHash } from 'crypto';
import { PrismaService } from '@/prisma.service';
import { parseBankSms } from './bank-sms.parser';
import { PushService } from '@/push/push.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { RealtimeService } from '@/realtime/realtime.service';
import {
  getAccessibleLocalIds,
  resolveScopedLocalId,
} from '@/common/access-locals.util';

@Injectable()
export class BankService {
  constructor(
    private prisma: PrismaService,
    private push: PushService,
    private notifications: NotificationsService,
    // Opcional: en producción lo provee el RealtimeModule (global); en tests
    // unitarios no se inyecta y los avisos en vivo simplemente no se emiten.
    @Optional() private realtime?: RealtimeService,
  ) {}

  // Sede sobre la que se configura/consulta: un rol de sede queda forzado a su
  // local; el dueño usa la que indique (?localId) o la EMPRESA (null) para el
  // token compartido heredado.
  private async resolveConfigLocal(
    user: any,
    localId?: any,
  ): Promise<number | null> {
    const ids = await getAccessibleLocalIds(this.prisma, user);
    if (ids === null) {
      if (localId && /^\d+$/.test(String(localId))) {
        const l = await this.prisma.local.findFirst({
          where: { id: Number(localId), companyId: user.companyId },
          select: { id: true },
        });
        return l ? l.id : null;
      }
      return null;
    }
    return ids.length ? ids[0] : null;
  }

  // Filtro de consignaciones por local accesible (para listados/avisos).
  private async depositLocalWhere(user: any, localIdRaw?: any): Promise<any> {
    const ids = await getAccessibleLocalIds(this.prisma, user);
    // Sede activa del selector global (si se eligió una accesible).
    const scoped = resolveScopedLocalId(ids, localIdRaw);
    if (scoped) return { localId: scoped };
    if (ids === null) return {}; // dueño: todas (incluye las del token de empresa)
    return { localId: ids.length ? { in: ids } : -1 };
  }

  // ¿La notificación coincide con la LLAVE/identificador que configuró la empresa?
  //  - Si la empresa NO configuró identificador (null/vacío): se acepta (ruteo
  //    solo por token, como antes).
  //  - Si SÍ lo configuró: la notificación DEBE contener alguno de sus
  //    identificadores (separados por coma), buscándolo en el texto crudo + el
  //    nombre de empresa que da el banco + la llave del QR. Así no entran las
  //    consignaciones de OTRA cuenta que llegan al mismo buzón/token.
  private matchesConfiguredKey(
    bankIdentifier: string | null | undefined,
    p: { raw?: string | null; business?: string | null; llave?: string | null },
  ): boolean {
    const ids = (bankIdentifier || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (ids.length === 0) return true; // sin llave configurada: no se filtra
    const haystack =
      `${p.raw || ''} ${p.business || ''} ${p.llave || ''}`.toLowerCase();
    return ids.some((id) => haystack.includes(id));
  }

  // Webhook PÚBLICO: el reenviador (SMS/correo) manda aquí cada notificación
  // del banco. Un mismo buzón puede tener VARIAS empresas (mismo token): se
  // enruta a la empresa correcta según su identificador (nombre/llave). Las
  // salidas (transferencias enviadas) se ignoran.
  async receiveSms(token: string, body: any) {
    if (!token) throw new NotFoundException();

    const p = parseBankSms(body);

    // No es un pago recibido → no es una consignación, se ignora.
    if (p.direction === 'out') {
      return { success: true, data: { ignored: 'no es un pago recibido' } };
    }

    // 1) ¿El token es de un LOCAL concreto? Entonces la consignación es de esa
    // sede y solo ese local la verá/escuchará.
    let targetLocalId: number | null = null;
    let target: { id: number; name: string; bankIdentifier: string | null };
    const localCfg = await this.prisma.localBankNotify.findFirst({
      where: { token, enabled: true },
      select: {
        localId: true,
        company: { select: { id: true, name: true, bankIdentifier: true } },
      },
    });
    if (localCfg) {
      targetLocalId = localCfg.localId;
      target = {
        id: localCfg.company.id,
        name: localCfg.company.name,
        bankIdentifier: localCfg.company.bankIdentifier,
      };
    } else {
      // 2) Fallback: token de EMPRESA (sin sede; lo ve el dueño).
      const companies = await this.prisma.company.findMany({
        where: { bankNotifyToken: token, bankNotifyEnabled: true },
        select: { id: true, name: true, bankIdentifier: true },
      });
      if (companies.length === 0) {
        // Token que no corresponde a ninguna empresa/sede activa: casi siempre
        // es un cliente que regeneró el enlace pero NO actualizó el ayudante y
        // sigue enviando al token viejo. Lo registramos para que la plataforma
        // lo detecte y le avise. No debe tumbar el webhook.
        await this.recordInvalidToken(token, p?.raw).catch(() => null);
        throw new NotFoundException('Token no válido');
      }

      target = companies[0];
      if (companies.length > 1) {
        // Buzón compartido: elegir la empresa cuyo identificador aparezca en la
        // notificación (por nombre o por llave).
        const haystack = `${p.raw || ''} ${p.business || ''} ${p.llave || ''}`.toLowerCase();
        const match = companies.find((c) => {
          const ids = (c.bankIdentifier || '')
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean);
          return ids.some((id) => haystack.includes(id));
        });
        if (!match) {
          return {
            success: true,
            data: { ignored: 'ninguna empresa coincide con la notificación' },
          };
        }
        target = match;
      }
    }

    // Validación por LLAVE/identificador: si la empresa configuró su
    // identificador, la notificación DEBE contenerlo. Antes esto solo se
    // comprobaba cuando VARIAS empresas compartían el token; ahora se aplica
    // también a la empresa/sede única, para que no entre CUALQUIER correo de
    // Bancolombia que llegue al buzón, solo el que coincide con la llave.
    if (!this.matchesConfiguredKey(target.bankIdentifier, p)) {
      return {
        success: true,
        data: { ignored: 'la notificación no coincide con la llave configurada' },
      };
    }

    // Anti-duplicados PERSISTENTE: cada correo se procesa UNA sola vez por
    // empresa, para siempre. La clave es el id del correo (si el reenviador lo
    // manda) o el hash del texto. Aunque el usuario borre la consignación y el
    // reenviador mande el mismo correo otra vez, NO se vuelve a crear.
    const rawText = p.raw || '';
    const sourceKey =
      String(body?.sourceId || body?.id || '').trim() ||
      (rawText
        ? createHash('sha256').update(rawText).digest('hex')
        : '');
    if (sourceKey) {
      try {
        await this.prisma.bankProcessedEmail.create({
          data: { companyId: target.id, sourceKey },
        });
      } catch {
        // Violación de índice único → este correo ya se procesó antes.
        return { success: true, data: { duplicate: true } };
      }
    }

    const deposit = await this.prisma.bankDeposit.create({
      data: {
        companyId: target.id,
        localId: targetLocalId,
        amount: p.amount,
        senderName: p.senderName,
        reference: p.llave || p.reference,
        raw: p.raw,
      },
    });

    // Aviso en TIEMPO REAL por SSE: el front reacciona al instante (sin esperar
    // el sondeo) y anuncia la consignación con voz y notificación.
    this.realtime?.emit(target.id, 'bank', 'create');

    // Aviso push al dueño/administrador: entró una consignación.
    const monto = new Intl.NumberFormat('es-CO', {
      style: 'currency',
      currency: 'COP',
      maximumFractionDigits: 0,
    }).format(deposit.amount || 0);
    const depositBody = `${monto}${p.senderName ? ' de ' + p.senderName : ''}`;
    void this.push
      .sendToCompanyRoles(target.id, ['SUPER_ADMIN', 'ADMIN'], {
        title: '💰 Consignación recibida',
        body: depositBody,
        url: '/dashboard/bank',
        tag: `deposit-${deposit.id}`,
      })
      .catch(() => null);
    // Notificación in-app (campana) para dueño/administrador.
    void this.notifications
      .createForRoles(target.id, ['SUPER_ADMIN', 'ADMIN'], {
        type: 'BANK_DEPOSIT',
        title: 'Consignación recibida',
        body: depositBody,
        url: '/dashboard/bank',
        data: { depositId: deposit.id },
      })
      .catch(() => null);

    return { success: true, data: { id: deposit.id, amount: deposit.amount } };
  }

  // Activa las notificaciones. Si se pasa un token (compartir buzón con otra
  // empresa), se usa ese; si no, se reutiliza el existente o se genera uno.
  async enable(user: any, dto: any = {}) {
    const lid = await this.resolveConfigLocal(user, dto?.localId);

    // Config por LOCAL: cada sede tiene su token. El identificador/correo del
    // banco son de la empresa (compartidos) y solo los ajusta el dueño.
    if (lid) {
      const existing = await this.prisma.localBankNotify.findUnique({
        where: { localId: lid },
      });
      const shared = String(dto?.token || '').trim();
      const token = shared || existing?.token || randomBytes(24).toString('hex');
      await this.prisma.localBankNotify.upsert({
        where: { localId: lid },
        update: { token, enabled: true },
        create: { localId: lid, companyId: user.companyId, token, enabled: true },
      });
      if (dto?.identifier !== undefined || dto?.email !== undefined) {
        await this.prisma.company
          .update({
            where: { id: user.companyId },
            data: {
              ...(dto?.identifier !== undefined && {
                bankIdentifier: String(dto.identifier || '').trim() || null,
              }),
              ...(dto?.email !== undefined && {
                bankEmail: String(dto.email || '').trim() || null,
              }),
            },
          })
          .catch(() => null);
      }
      return {
        success: true,
        data: { enabled: true, token, scope: 'local', localId: lid },
      };
    }

    // Token de EMPRESA (dueño sin sede): respaldo heredado / buzón compartido.
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: { bankNotifyToken: true },
    });
    const shared = String(dto?.token || '').trim();
    const token =
      shared || company?.bankNotifyToken || randomBytes(24).toString('hex');
    await this.prisma.company.update({
      where: { id: user.companyId },
      data: {
        bankNotifyEnabled: true,
        bankNotifyToken: token,
        ...(dto?.identifier !== undefined && {
          bankIdentifier: String(dto.identifier || '').trim() || null,
        }),
        ...(dto?.email !== undefined && {
          bankEmail: String(dto.email || '').trim() || null,
        }),
      },
    });
    return { success: true, data: { enabled: true, token, scope: 'company' } };
  }

  // Guarda la configuración del banco: identificador (nombre/llave con que el
  // banco identifica a la empresa) y/o el correo donde llegan las confirmaciones.
  async setConfig(user: any, dto: any = {}) {
    const data: any = {};
    if (dto?.identifier !== undefined)
      data.bankIdentifier = String(dto.identifier || '').trim() || null;
    if (dto?.email !== undefined)
      data.bankEmail = String(dto.email || '').trim() || null;
    if (Object.keys(data).length) {
      await this.prisma.company.update({
        where: { id: user.companyId },
        data,
      });
    }
    return { success: true };
  }

  async disable(user: any, dto: any = {}) {
    const lid = await this.resolveConfigLocal(user, dto?.localId);
    if (lid) {
      await this.prisma.localBankNotify
        .update({ where: { localId: lid }, data: { enabled: false } })
        .catch(() => null);
      return { success: true, data: { enabled: false, scope: 'local', localId: lid } };
    }
    await this.prisma.company.update({
      where: { id: user.companyId },
      data: { bankNotifyEnabled: false },
    });
    return { success: true, data: { enabled: false, scope: 'company' } };
  }

  // Genera un token NUEVO (si el anterior se filtró). Guarda el token ANTERIOR
  // como `prevToken` para poder detectar ayudantes/Apps Script desactualizados.
  async regenerate(user: any, dto: any = {}) {
    const token = randomBytes(24).toString('hex');
    const lid = await this.resolveConfigLocal(user, dto?.localId);
    if (lid) {
      const existing = await this.prisma.localBankNotify.findUnique({
        where: { localId: lid },
        select: { token: true },
      });
      const prev = existing?.token && existing.token !== token ? existing.token : undefined;
      // Si el token anterior quedó atribuido en un registro de inválidos, se
      // limpia esa atribución (ya no es un enlace vivo que apunta a esta sede).
      if (prev) await this.clearInvalidHit(prev);
      await this.prisma.localBankNotify.upsert({
        where: { localId: lid },
        update: { token, enabled: true, ...(prev ? { prevToken: prev } : {}) },
        create: { localId: lid, companyId: user.companyId, token, enabled: true },
      });
      return { success: true, data: { enabled: true, token, scope: 'local', localId: lid } };
    }
    const company = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: { bankNotifyToken: true },
    });
    const prev =
      company?.bankNotifyToken && company.bankNotifyToken !== token
        ? company.bankNotifyToken
        : undefined;
    if (prev) await this.clearInvalidHit(prev);
    await this.prisma.company.update({
      where: { id: user.companyId },
      data: {
        bankNotifyToken: token,
        bankNotifyEnabled: true,
        ...(prev ? { bankNotifyPrevToken: prev } : {}),
      },
    });
    return { success: true, data: { enabled: true, token, scope: 'company' } };
  }

  // Registra (o incrementa) un golpe al webhook con token inválido. Intenta
  // atribuirlo a la empresa/sede cuyo token ANTERIOR coincide (enlace viejo).
  private async recordInvalidToken(token: string, raw?: string | null) {
    if (!token) return;

    // Atribución: ¿de quién era este token antes de regenerar?
    let companyId: number | null = null;
    let localId: number | null = null;
    const local = await this.prisma.localBankNotify.findFirst({
      where: { prevToken: token },
      select: { localId: true, companyId: true },
    });
    if (local) {
      companyId = local.companyId;
      localId = local.localId;
    } else {
      const company = await this.prisma.company.findFirst({
        where: { bankNotifyPrevToken: token },
        select: { id: true },
      });
      if (company) companyId = company.id;
    }

    const lastRaw = raw ? String(raw).slice(0, 500) : null;
    const now = new Date();
    await this.prisma.bankInvalidHit.upsert({
      where: { token },
      update: {
        hits: { increment: 1 },
        lastSeenAt: now,
        ...(companyId != null ? { companyId } : {}),
        ...(localId != null ? { localId } : {}),
        ...(lastRaw ? { lastRaw } : {}),
      },
      create: { token, companyId, localId, lastRaw },
    });
  }

  // Al regenerar, el token viejo ya no apunta a nadie: si tenía un registro de
  // inválidos, se borra (el cliente ya lo resolvió o va a resolverlo).
  private async clearInvalidHit(token: string) {
    if (!token) return;
    await this.prisma.bankInvalidHit
      .deleteMany({ where: { token } })
      .catch(() => null);
  }

  // SOLO plataforma: lista los enlaces desactualizados detectados, con el nombre
  // de la empresa cuando se pudo atribuir, para avisarle al cliente.
  async platformInvalidHits() {
    const hits = await this.prisma.bankInvalidHit.findMany({
      orderBy: { lastSeenAt: 'desc' },
      take: 200,
    });
    const ids = Array.from(
      new Set(hits.map((h) => h.companyId).filter((x): x is number => x != null)),
    );
    const companies = ids.length
      ? await this.prisma.company.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true, phone: true, email: true },
        })
      : [];
    const byId = new Map(companies.map((c) => [c.id, c]));
    return {
      success: true,
      data: hits.map((h) => ({
        id: h.id,
        token: h.token,
        hits: h.hits,
        firstSeenAt: h.firstSeenAt,
        lastSeenAt: h.lastSeenAt,
        company: h.companyId != null ? byId.get(h.companyId) || null : null,
        lastRaw: h.lastRaw,
      })),
    };
  }

  async status(user: any, localId?: any) {
    const c = await this.prisma.company.findUnique({
      where: { id: user.companyId },
      select: {
        bankNotifyEnabled: true,
        bankNotifyToken: true,
        bankIdentifier: true,
        bankEmail: true,
        name: true,
      },
    });
    const lid = await this.resolveConfigLocal(user, localId);
    if (lid) {
      const cfg = await this.prisma.localBankNotify.findUnique({
        where: { localId: lid },
      });
      return {
        success: true,
        data: {
          scope: 'local',
          localId: lid,
          enabled: !!cfg?.enabled,
          token: cfg?.token || null,
          identifier: c?.bankIdentifier || '',
          email: c?.bankEmail || '',
          companyName: c?.name || '',
        },
      };
    }
    return {
      success: true,
      data: {
        scope: 'company',
        enabled: !!c?.bankNotifyEnabled,
        token: c?.bankNotifyToken || null,
        identifier: c?.bankIdentifier || '',
        email: c?.bankEmail || '',
        companyName: c?.name || '',
      },
    };
  }

  // ¿Cuántos días sin recibir una consignación antes de considerarlo "en riesgo"?
  private static readonly STALE_DAYS = 3;

  // Texto de la consignación de PRUEBA (botón "Probar voz y aviso"). Se crea en
  // el servidor sin pasar por el token, así que NO prueba que el ayudante esté
  // bien conectado: por eso la verificación real la excluye.
  private static readonly TEST_RAW = 'Consignación de prueba (Pegazo).';

  // Estado de SALUD real del canal (no solo activo/inactivo). Responde si de
  // verdad está entrando algo, hace cuánto, y si el ayudante sigue pegándole a
  // una llave vieja. Mismo scoping que `status` (sede del rol / sede elegida /
  // empresa). Sin migración: se calcula con BankDeposit + BankInvalidHit.
  async health(user: any, localId?: any) {
    const lid = await this.resolveConfigLocal(user, localId);

    // 1) Activo + token actual + token anterior, según el scope.
    let enabled = false;
    let token: string | null = null;
    let scope: 'local' | 'company' = 'company';
    if (lid) {
      scope = 'local';
      const cfg = await this.prisma.localBankNotify.findUnique({
        where: { localId: lid },
        select: { enabled: true, token: true },
      });
      enabled = !!cfg?.enabled;
      token = cfg?.token || null;
    } else {
      const c = await this.prisma.company.findUnique({
        where: { id: user.companyId },
        select: { bankNotifyEnabled: true, bankNotifyToken: true },
      });
      enabled = !!c?.bankNotifyEnabled;
      token = c?.bankNotifyToken || null;
    }

    // 2) Última consignación recibida en este scope.
    const last = await this.prisma.bankDeposit.findFirst({
      where: { companyId: user.companyId, ...(lid ? { localId: lid } : {}) },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, amount: true, senderName: true },
    });
    const lastDepositAt = last?.createdAt || null;
    const daysSinceLast = lastDepositAt
      ? Math.floor((Date.now() - lastDepositAt.getTime()) / 86400000)
      : null;

    // 3) ¿El ayudante sigue pegándole a la llave vieja? (golpes a token inválido
    // atribuidos a esta empresa/sede).
    const invalid = await this.prisma.bankInvalidHit.findFirst({
      where: { companyId: user.companyId, ...(lid ? { localId: lid } : {}) },
      orderBy: { lastSeenAt: 'desc' },
      select: { hits: true, lastSeenAt: true },
    });
    const hasInvalidHits = !!invalid;

    // 4) Semáforo.
    const staleDays = BankService.STALE_DAYS;
    let statusLabel: 'off' | 'roto' | 'nunca' | 'en_riesgo' | 'ok';
    if (!enabled) statusLabel = 'off';
    else if (hasInvalidHits) statusLabel = 'roto';
    else if (!lastDepositAt) statusLabel = 'nunca';
    else if ((daysSinceLast ?? 0) >= staleDays) statusLabel = 'en_riesgo';
    else statusLabel = 'ok';

    return {
      success: true,
      data: {
        scope,
        localId: lid,
        enabled,
        token,
        lastDepositAt,
        daysSinceLast,
        hasInvalidHits,
        invalidHits: invalid?.hits || 0,
        invalidLastSeenAt: invalid?.lastSeenAt || null,
        status: statusLabel,
        staleDays,
      },
    };
  }

  // Verificación REAL del enlace: ¿entró alguna consignación (de verdad, no la
  // de prueba) en este scope DESPUÉS del instante `since`? El asistente llama a
  // esto en bucle tras pedir una transferencia pequeña: si llega con el token
  // ACTUAL, la conexión queda confirmada. Como un depósito solo se crea cuando
  // el token coincide con el vigente, verlo aquí prueba que el ayudante apunta
  // bien. Mismo scoping que `status`/`health`.
  async verify(user: any, query: any = {}) {
    const lid = await this.resolveConfigLocal(user, query?.localId);

    // `since` puede venir como milisegundos (Date.now()) o ISO.
    const raw = query?.since;
    const n = Number(raw);
    const since = raw
      ? new Date(Number.isFinite(n) && String(raw).trim() !== '' ? n : raw)
      : null;
    if (!since || Number.isNaN(since.getTime())) {
      throw new BadRequestException('Falta el parámetro "since" válido.');
    }

    const deposit = await this.prisma.bankDeposit.findFirst({
      where: {
        companyId: user.companyId,
        ...(lid ? { localId: lid } : {}),
        createdAt: { gt: since },
        // Excluye la consignación de prueba del servidor (no prueba el ayudante).
        NOT: { raw: { startsWith: BankService.TEST_RAW } },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, amount: true, senderName: true, createdAt: true },
    });

    return {
      success: true,
      data: { verified: !!deposit, deposit: deposit || null },
    };
  }

  // Crea una consignación de PRUEBA (para comprobar la voz y la notificación
  // sin depender del celular). Va por el canal autenticado, sin problemas de
  // CORS del navegador.
  async sendTest(user: any) {
    // La prueba cae en el local del usuario (un admin la ve/escucha en su sede).
    const lid = await this.resolveConfigLocal(user);
    const deposit = await this.prisma.bankDeposit.create({
      data: {
        companyId: user.companyId,
        localId: lid,
        amount: 50000,
        senderName: 'JUAN DE PRUEBA',
        reference: '*1234',
        raw: BankService.TEST_RAW,
      },
    });
    return { success: true, data: { id: deposit.id } };
  }

  async list(user: any, query: any) {
    const limit = Math.min(Number(query.limit) || 50, 200);
    const deposits = await this.prisma.bankDeposit.findMany({
      where: {
        companyId: user.companyId,
        ...(await this.depositLocalWhere(user, query?.localId)),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return { success: true, data: deposits };
  }

  // Consignaciones nuevas (sin "ver") — las consulta el aviso en tiempo real.
  async pending(user: any) {
    const deposits = await this.prisma.bankDeposit.findMany({
      where: {
        companyId: user.companyId,
        seen: false,
        ...(await this.depositLocalWhere(user)),
      },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
    return { success: true, data: deposits };
  }

  async markSeen(user: any, id: number) {
    const dep = await this.prisma.bankDeposit.findFirst({
      where: { id, companyId: user.companyId, ...(await this.depositLocalWhere(user)) },
      select: { id: true },
    });
    if (!dep) throw new NotFoundException('No encontrada');
    await this.prisma.bankDeposit.update({
      where: { id },
      data: { seen: true },
    });
    return { success: true };
  }

  async remove(user: any, id: number) {
    const dep = await this.prisma.bankDeposit.findFirst({
      where: { id, companyId: user.companyId, ...(await this.depositLocalWhere(user)) },
      select: { id: true },
    });
    if (!dep) throw new NotFoundException('No encontrada');
    await this.prisma.bankDeposit.delete({ where: { id } });
    return { success: true };
  }

  async clearAll(user: any) {
    const res = await this.prisma.bankDeposit.deleteMany({
      where: { companyId: user.companyId, ...(await this.depositLocalWhere(user)) },
    });
    return { success: true, data: { deleted: res.count } };
  }

  async markAllSeen(user: any) {
    await this.prisma.bankDeposit.updateMany({
      where: {
        companyId: user.companyId,
        seen: false,
        ...(await this.depositLocalWhere(user)),
      },
      data: { seen: true },
    });
    return { success: true };
  }
}
