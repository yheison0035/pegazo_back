import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);

  // Envía el código OTP por WhatsApp usando la Cloud API de Meta. Requiere una
  // plantilla de autenticación aprobada (con el código en el cuerpo). Config por
  // env: WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_TEMPLATE, WHATSAPP_LANG.
  async sendOtp(phone: string, code: string) {
    const token = process.env.WHATSAPP_TOKEN;
    const phoneId = process.env.WHATSAPP_PHONE_ID;
    const template = process.env.WHATSAPP_TEMPLATE || 'otp_password_reset';
    const lang = process.env.WHATSAPP_LANG || 'es';

    // Sin configurar: se registra el código en el log para poder validar durante
    // la puesta en marcha (no se expone al usuario final).
    if (!token || !phoneId || !phone) {
      this.logger.warn(`[SIN WHATSAPP] Código para ${phone}: ${code}`);
      return;
    }

    const digits = String(phone).replace(/\D/g, '');
    // Agrega indicativo Colombia (57) si el número viene sin él (10 dígitos).
    const to = digits.length === 10 ? `57${digits}` : digits;

    // El botón "copiar código" solo aplica a plantillas de AUTENTICACIÓN con ese
    // botón. Para una plantilla simple, deja WHATSAPP_COPY_CODE sin poner.
    const components: any[] = [
      { type: 'body', parameters: [{ type: 'text', text: code }] },
    ];
    if (process.env.WHATSAPP_COPY_CODE === 'true') {
      components.push({
        type: 'button',
        sub_type: 'copy_code',
        index: '0',
        parameters: [{ type: 'coupon_code', coupon_code: code }],
      });
    }

    const body = {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: template,
        language: { code: lang },
        components,
      },
    };

    try {
      const res = await fetch(
        `https://graph.facebook.com/v20.0/${phoneId}/messages`,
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
        const txt = await res.text();
        this.logger.error(`Error WhatsApp API ${res.status}: ${txt}`);
      }
    } catch (e) {
      this.logger.error(`Fallo al enviar WhatsApp: ${e}`);
    }
  }

  // Envía la plantilla de CONFIRMACIÓN DE PEDIDO con la config propia de la
  // empresa (su token/phoneId/plantilla). Soporta cabecera con imagen (foto del
  // producto), cuerpo con parámetros (nombre, código, resumen, total) y un botón
  // URL dinámico (se le pasa el token del enlace de confirmación).
  // Devuelve true si Meta aceptó el envío. Nunca lanza.
  async sendOrderTemplate(cfg: {
    token: string;
    phoneId: string;
    template: string;
    lang?: string;
    to: string;
    bodyParams?: string[];
    headerImageUrl?: string | null;
    buttonUrlSuffix?: string | null;
  }): Promise<boolean> {
    const { token, phoneId, template } = cfg;
    if (!token || !phoneId || !template || !cfg.to) return false;

    const digits = String(cfg.to).replace(/\D/g, '');
    const to = digits.length === 10 ? `57${digits}` : digits;

    const components: any[] = [];
    if (cfg.headerImageUrl) {
      components.push({
        type: 'header',
        parameters: [
          { type: 'image', image: { link: cfg.headerImageUrl } },
        ],
      });
    }
    if (cfg.bodyParams && cfg.bodyParams.length) {
      components.push({
        type: 'body',
        parameters: cfg.bodyParams.map((t) => ({
          type: 'text',
          text: String(t ?? ''),
        })),
      });
    }
    if (cfg.buttonUrlSuffix) {
      components.push({
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: String(cfg.buttonUrlSuffix) }],
      });
    }

    const body = {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: template,
        language: { code: cfg.lang || 'es' },
        ...(components.length ? { components } : {}),
      },
    };

    try {
      const res = await fetch(
        `https://graph.facebook.com/v20.0/${phoneId}/messages`,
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
          `Error WhatsApp pedido ${res.status} (plantilla=${template}, a=${to}): ${txt}`,
        );
        return false;
      }
      const okTxt = await res.text().catch(() => '');
      this.logger.log(`WhatsApp pedido aceptado (plantilla=${template}): ${okTxt}`);
      return true;
    } catch (e) {
      this.logger.error(`Fallo al enviar WhatsApp pedido: ${e}`);
      return false;
    }
  }
}
