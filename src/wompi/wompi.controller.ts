import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Public } from '@/auth/decorators/public.decorator';
import { WompiService } from './wompi.service';
import { CreateSignatureDto } from './dto/create-signature.dto';
import { PrismaService } from '@/prisma.service';
import { MailService } from '@/mail/mail.service';
import { EcommerceService } from '@/ecommerce/ecommerce.service';
import { RealtimeService } from '@/realtime/realtime.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { PushService } from '@/push/push.service';
import { WebsiteGuard } from '@/common/guards/website.guard';
import { Website } from '@/common/decorators/website.decorator';
import { WebsiteContext } from '@/modules/website/interfaces/website-context.interface';

@Controller('wompi')
export class WompiController {
  constructor(
    private readonly wompiService: WompiService,
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly realtime: RealtimeService,
    private readonly notifications: NotificationsService,
    private readonly push: PushService,
    private readonly ecommerce: EcommerceService,
  ) {}

  // Firma de integridad para el checkout de la TIENDA. Usa el secreto de la
  // empresa dueña del dominio (WebsiteGuard resuelve la empresa por el host).
  @Public()
  @UseGuards(WebsiteGuard)
  @Post('signature')
  async createSignature(
    @Body() dto: CreateSignatureDto,
    @Website() website: WebsiteContext,
  ) {
    const company: any = await this.prisma.company.findUnique({
      where: { id: website.companyId },
      omit: { wompiIntegritySecret: false },
    });
    if (!company?.wompiEnabled || !company?.wompiIntegritySecret) {
      throw new BadRequestException(
        'Esta tienda no tiene pagos en línea configurados.',
      );
    }
    const { signature } = this.wompiService.generateSignature({
      ...dto,
      integritySecret: company.wompiIntegritySecret,
    });
    // Devolvemos también la llave pública desde el SERVIDOR: así el checkout de
    // la tienda no depende de datos cacheados en el navegador (evita redirigir a
    // Wompi con una llave vieja/vacía si el config cambió sin recargar).
    return { signature, publicKey: company.wompiPublicKey };
  }

  @Public()
  @Get('transaction/:id')
  async getTransaction(@Param('id') id: string) {
    return this.wompiService.getTransaction(id);
  }

  // Webhook de confirmación de pago que Wompi llama directamente. La firma se
  // verifica con el secreto de eventos que corresponda: el de la empresa (venta
  // de tienda) o el global de Pegazo (suscripción SUB-*).
  @Public()
  @Post('webhook')
  async webhook(@Body() event: any) {
    const tx = event?.data?.transaction;
    const reference = tx?.reference;
    const status = tx?.status; // APPROVED | DECLINED | VOIDED | ERROR

    if (!reference || !status) {
      return { received: true, valid: false };
    }

    // Pago de SUSCRIPCIÓN de Pegazo: secreto de eventos global.
    if (reference.startsWith('SUB-')) {
      if (!this.wompiService.verifyEventChecksum(event)) {
        return { received: true, valid: false };
      }
      await this.applySubscription(reference, status, tx?.id);
      return { received: true, valid: true };
    }

    // Pago de una VENTA de la tienda. La REFERENCIA de Wompi es el código del
    // pedido, así que se busca por `code` (o `wompiReference` por compatibilidad).
    const sale = await this.findSaleByReference(reference);
    if (!sale) {
      return { received: true, valid: false };
    }
    const company: any = await this.prisma.company.findUnique({
      where: { id: sale.local.companyId },
      omit: { wompiEventsSecret: false },
    });
    if (
      !this.wompiService.verifyEventChecksum(
        event,
        company?.wompiEventsSecret || undefined,
      )
    ) {
      return { received: true, valid: false };
    }

    if (status === 'APPROVED') {
      await this.finalizeApprovedSale(sale.id, sale.local.companyId, tx?.id);
    } else {
      await this.cancelPendingSale(sale.id, status);
    }

    return { received: true, valid: true };
  }

  // Diagnóstico de SOLO LECTURA: ¿hay envío de correo central disponible? No
  // envía correos ni expone secretos.
  @Public()
  @Get('diag/mail')
  mailDiag() {
    return this.mail.transportStatus();
  }

  // CONFIRMACIÓN AL VOLVER DEL PAGO (respaldo del webhook). La tienda llama a
  // este endpoint con el id de la transacción de Wompi; se consulta el estado
  // REAL en Wompi y, si está aprobado, se finaliza el pedido (descontar stock,
  // marcar PAGADA, correo) de forma idempotente. Así el pedido aparece aunque el
  // webhook no llegue o el secreto de eventos esté mal.
  @Public()
  @Get('confirm/:transactionId')
  async confirm(@Param('transactionId') transactionId: string) {
    let status: string | undefined;
    let reference: string | undefined;
    try {
      // Consulta en el ambiente correcto (pruebas o producción) según exista.
      const res: any =
        await this.wompiService.getTransactionAnyEnv(transactionId);
      status = res?.data?.status;
      reference = res?.data?.reference;
    } catch {
      return { status: 'PENDING' };
    }
    if (!reference || !status) return { status: 'PENDING' };

    const sale = await this.findSaleByReference(reference);
    if (!sale) return { status };

    if (status === 'APPROVED') {
      await this.finalizeApprovedSale(
        sale.id,
        sale.local.companyId,
        transactionId,
      );
    } else if (['DECLINED', 'VOIDED', 'ERROR'].includes(status)) {
      await this.cancelPendingSale(sale.id, status);
    }
    return { status };
  }

  // Busca la venta de la tienda por la referencia de Wompi (= código del pedido).
  private async findSaleByReference(reference: string) {
    return this.prisma.sale.findFirst({
      where: {
        source: 'ECOMMERCE' as any,
        OR: [{ code: reference }, { wompiReference: reference }],
      },
      select: {
        id: true,
        paymentStatus: true,
        local: { select: { companyId: true } },
      },
    });
  }

  // Finaliza un pedido pagado: descuenta stock (atómico), lo marca PAGADA/NUEVA y
  // envía el correo de confirmación. Idempotente (no hace nada si ya está PAGADA).
  private async finalizeApprovedSale(
    saleId: number,
    companyId: number,
    txId?: string,
  ) {
    const processed = await this.prisma.$transaction(async (db) => {
      const fresh = await db.sale.findUnique({
        where: { id: saleId },
        select: { paymentStatus: true },
      });
      if (fresh?.paymentStatus === 'PAGADA') return false;

      const items = await db.saleItem.findMany({
        where: { saleId },
        select: {
          inventoryVariantId: true,
          quantity: true,
          variant: {
            select: {
              id: true,
              color: true,
              // Bucket virtual POR COLOR (ver InventoryVariant.onlineStock).
              onlineStock: true,
              inventory: {
                select: {
                  id: true,
                  trackStock: true,
                  name: true,
                  // Bucket virtual de la tienda online (ver Inventory.onlineStock).
                  onlineStock: true,
                  // "Seguir vendiendo sin stock" (backorder).
                  allowBackorder: true,
                },
              },
            },
          },
        },
      });

      // Interruptor global "Cantidad tienda online": si está APAGADO, se ignora
      // el bucket virtual y se descuenta el STOCK REAL (igual que el checkout).
      const company = await db.company.findUnique({
        where: { id: companyId },
        select: { ecommerceUseOnlineStock: true },
      });
      const useBucket = company?.ecommerceUseOnlineStock !== false;

      const sinStock: string[] = [];
      for (const it of items) {
        if (!it.inventoryVariantId) continue;
        const inv = it.variant?.inventory;
        if (inv?.trackStock === false) continue;
        // Precedencia del bucket virtual: color (variante) → producto → stock
        // real. Nunca se toca el stock real cuando hay bucket.
        if (useBucket && it.variant?.onlineStock != null) {
          const dec = await db.inventoryVariant.updateMany({
            where: {
              id: it.inventoryVariantId,
              onlineStock: { gte: it.quantity },
            },
            data: { onlineStock: { decrement: it.quantity } },
          });
          if (dec.count === 0) {
            sinStock.push(inv?.name || 'producto');
          }
          continue;
        }
        if (useBucket && inv?.onlineStock != null) {
          const dec = await db.inventory.updateMany({
            where: { id: inv.id, onlineStock: { gte: it.quantity } },
            data: { onlineStock: { decrement: it.quantity } },
          });
          if (dec.count === 0) {
            sinStock.push(inv?.name || 'producto');
          }
          continue;
        }
        // Sin bucket: stock REAL. Con backorder se descuenta SIN tope (puede
        // quedar negativo = lo que falta surtir) y nunca se marca sin stock; el
        // pago ya está aprobado, así que la venta no se bloquea.
        if (inv?.allowBackorder === true) {
          await db.inventoryVariant.update({
            where: { id: it.inventoryVariantId },
            data: { stock: { decrement: it.quantity } },
          });
          continue;
        }
        const dec = await db.inventoryVariant.updateMany({
          where: { id: it.inventoryVariantId, stock: { gte: it.quantity } },
          data: { stock: { decrement: it.quantity } },
        });
        if (dec.count === 0) {
          sinStock.push(inv?.name || 'producto');
        }
      }

      await db.sale.update({
        where: { id: saleId },
        data: {
          wompiStatus: 'APPROVED',
          wompiTransactionId: txId ?? undefined,
          paymentStatus: 'PAGADA' as any,
          saleStatus: 'NUEVA' as any,
          ...(sinStock.length && {
            notes: `⚠ Pago aprobado pero SIN STOCK de: ${sinStock.join(
              ', ',
            )}. Revisar manualmente.`,
          }),
        },
      });
      return true;
    });

    if (processed) {
      // Pago aprobado → el pedido pasa a NUEVA/PAGADA y debe aparecer en el CRM
      // en tiempo real (sin recargar). Avisamos a los clientes de la empresa.
      this.realtime.emit(companyId, 'orders', 'paid');
      this.sendPaymentConfirmation(saleId, companyId).catch(() => undefined);
      // Pedido pagado = pedido real: avisamos al negocio (campana + push).
      void this.notifyNewOrder(saleId, companyId);
    }
    return processed;
  }

  // Avisa al negocio (campana in-app + push al dispositivo) que entró un pedido
  // nuevo PAGADO EN LÍNEA. Nunca lanza: un fallo de aviso no afecta el pago.
  private async notifyNewOrder(saleId: number, companyId: number) {
    try {
      if (!companyId) return;
      const sale = await this.prisma.sale.findUnique({
        where: { id: saleId },
        select: {
          code: true,
          totalAmount: true,
          ecommerceCustomer: { select: { firstName: true, lastName: true } },
          items: {
            select: {
              quantity: true,
              variant: { select: { inventory: { select: { name: true } } } },
            },
          },
        },
      });
      if (!sale) return;
      const amount = `$${Math.round(
        Number(sale.totalAmount) || 0,
      ).toLocaleString('es-CO')}`;
      const name = `${sale.ecommerceCustomer?.firstName ?? ''} ${
        sale.ecommerceCustomer?.lastName ?? ''
      }`.trim();
      const who = name ? ` de ${name}` : '';
      // Productos del pedido (para que el aviso diga QUÉ compraron).
      let productsLine = '';
      const parts = (sale.items || []).map(
        (it: any) =>
          `${it.quantity || 1}x ${it.variant?.inventory?.name || 'Producto'}`,
      );
      if (parts.length) {
        let s = parts.join(' · ');
        if (s.length > 120) s = s.slice(0, 117).trimEnd() + '…';
        productsLine = `\n🛍 ${s}`;
      }
      const body = `Pedido ${sale.code}${who} por ${amount} (pago en línea).${productsLine}`;
      await this.notifications
        .createForRoles(companyId, ['SUPER_ADMIN', 'ADMIN'], {
          type: 'NEW_ORDER',
          title: '🛒 Nuevo pedido',
          body,
          url: '/dashboard/orders',
          data: { orderCode: sale.code, source: 'ECOMMERCE', online: true },
        })
        .catch(() => null);
      await this.push
        .sendToCompanyRoles(companyId, ['SUPER_ADMIN', 'ADMIN'], {
          title: '🛒 Nuevo pedido',
          body,
          url: '/dashboard/orders',
          tag: 'orders-new',
        })
        .catch(() => null);
    } catch {
      /* los avisos nunca deben tumbar el webhook de pago */
    }
  }

  // Cancela un pedido con pago fallido (solo si seguía EN_VALIDACION; no toca uno
  // ya pagado). No se había descontado stock.
  private async cancelPendingSale(saleId: number, status: string) {
    await this.prisma.sale.updateMany({
      where: { id: saleId, paymentStatus: 'EN_VALIDACION' as any },
      data: {
        wompiStatus: status,
        saleStatus: 'CANCELADA' as any,
        paymentStatus: 'RECHAZADA' as any,
      },
    });
  }

  // Pago aprobado: dispara el flujo de confirmación del pedido (estado
  // PENDIENTE_CONFIRMAR + token, correo con fotos + botón confirmar y WhatsApp si
  // la empresa lo tiene). Mismo flujo que contra entrega, pero tras el pago.
  private async sendPaymentConfirmation(saleId: number, companyId: number) {
    await this.ecommerce
      .sendCustomerConfirmation(saleId, companyId)
      .catch(() => undefined);
  }

  // Confirma un pago de suscripción y activa el plan de la empresa. Idempotente:
  // si ya estaba APPROVED, no vuelve a sumar días.
  private async applySubscription(
    reference: string,
    status: string,
    transactionId?: string,
  ) {
    const pay = await this.prisma.subscriptionPayment.findUnique({
      where: { reference },
    });
    if (!pay || pay.status === 'APPROVED') return;

    await this.prisma.subscriptionPayment.update({
      where: { reference },
      data: { status, transactionId: transactionId ?? pay.transactionId },
    });

    if (status !== 'APPROVED') return;

    const company = await this.prisma.company.findUnique({
      where: { id: pay.companyId },
      select: { paidUntil: true },
    });
    const now = new Date();
    const from =
      company?.paidUntil && new Date(company.paidUntil) > now
        ? new Date(company.paidUntil)
        : now;
    const paidUntil = new Date(from.getTime() + 30 * 24 * 60 * 60 * 1000);

    await this.prisma.company.update({
      where: { id: pay.companyId },
      data: { plan: pay.plan, monthlyPrice: pay.amount, paidUntil },
    });
  }
}
