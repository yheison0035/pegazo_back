import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { EcommerceService } from './ecommerce.service';

// Reenvía la confirmación a los pedidos de contra entrega que el cliente aún no
// confirmó, pasado un tiempo (por WhatsApp + correo). Corre cada 5 minutos; la
// lógica (edad mínima, separación entre reenvíos, tope de reintentos) vive en
// EcommerceService.resendPendingConfirmations.
@Injectable()
export class OrderConfirmReminderService {
  private readonly logger = new Logger('OrderConfirmReminder');

  constructor(private readonly ecommerce: EcommerceService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async run() {
    try {
      const n = await this.ecommerce.resendPendingConfirmations();
      if (n > 0) this.logger.log(`Reenvío de confirmación: ${n} pedido(s).`);
    } catch (e) {
      this.logger.error(`Fallo en el reenvío de confirmaciones: ${e}`);
    }
  }
}
