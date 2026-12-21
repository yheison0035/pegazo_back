import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';

export interface SmtpConfig {
  host?: string | null;
  port?: number | null;
  user?: string | null;
  pass?: string | null;
  fromEmail?: string | null;
  fromName?: string | null;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: nodemailer.Transporter | null = null;
  // Caché de transporters por empresa (clave host|port|user) para no recrearlos.
  private cache = new Map<string, nodemailer.Transporter>();

  constructor() {
    const host = process.env.MAIL_HOST;
    const user = process.env.MAIL_USER;
    const pass = process.env.MAIL_PASS;

    if (host && user && pass) {
      const port = Number(process.env.MAIL_PORT) || 587;
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465, // SSL en 465; STARTTLS en 587
        auth: { user, pass },
        // No colgar si el puerto SMTP está bloqueado/lento.
        connectionTimeout: 12000,
        greetingTimeout: 12000,
        socketTimeout: 20000,
      });
    } else {
      this.logger.warn(
        'Correo global NO configurado (MAIL_HOST/MAIL_USER/MAIL_PASS). ' +
          'Cada empresa debe configurar su propio correo, o los enlaces se registran en el log.',
      );
    }
  }

  // Devuelve el transporter de la EMPRESA (su propio SMTP) si está configurado;
  // si no, cae al global (env). null si no hay ninguno.
  private resolveTransporter(
    smtp?: SmtpConfig,
  ): { tx: nodemailer.Transporter; from: string } | null {
    if (smtp?.host && smtp?.user && smtp?.pass) {
      const port = Number(smtp.port) || 587;
      const key = `${smtp.host}|${port}|${smtp.user}`;
      let tx = this.cache.get(key);
      if (!tx) {
        tx = nodemailer.createTransport({
          host: smtp.host,
          port,
          secure: port === 465,
          auth: { user: smtp.user, pass: smtp.pass },
          connectionTimeout: 12000,
          greetingTimeout: 12000,
          socketTimeout: 20000,
        });
        this.cache.set(key, tx);
      }
      const email = smtp.fromEmail || smtp.user;
      const from = smtp.fromName ? `"${smtp.fromName}" <${email}>` : email;
      return { tx, from };
    }
    if (this.transporter) {
      const email =
        process.env.MAIL_FROM || process.env.MAIL_USER || 'no-reply@localhost';
      return { tx: this.transporter, from: email };
    }
    return null;
  }

  // Envío por API HTTP de Resend (puerto 443). El remitente va desde un dominio
  // verificado (env RESEND_FROM_EMAIL, ej. no-reply@pegazo.co); el nombre visible
  // es el de cada empresa (branding). No tiene restricción por IP.
  private resendEnabled() {
    return !!process.env.RESEND_API_KEY && !!process.env.RESEND_FROM_EMAIL;
  }

  // Nombre seguro para la cabecera From (sin caracteres que la rompan).
  private safeName(name?: string) {
    return String(name || 'Tienda')
      .replace(/["<>\r\n,]/g, ' ')
      .trim()
      .slice(0, 60);
  }

  private async sendViaResend(opts: {
    to: string;
    subject: string;
    html: string;
    fromName?: string;
    replyTo?: string | null;
    attachments?: { filename: string; content: string; contentType?: string }[];
  }) {
    const email = process.env.RESEND_FROM_EMAIL as string;
    const from = `${this.safeName(opts.fromName)} <${email}>`;
    const body: any = {
      from,
      to: [opts.to],
      subject: opts.subject,
      html: opts.html,
    };
    if (opts.replyTo) body.reply_to = opts.replyTo;
    if (opts.attachments?.length) {
      body.attachments = opts.attachments.map((a) => ({
        filename: a.filename,
        content: a.content, // base64
      }));
    }

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`Resend ${res.status}: ${t.slice(0, 200)}`);
    }
  }

  // Envío por API HTTP de Brevo (puerto 443), para hosts que BLOQUEAN SMTP
  // (como Railway). Requiere env BREVO_API_KEY y BREVO_SENDER_EMAIL (remitente
  // verificado en Brevo). El nombre del remitente va por empresa (branding).
  private brevoEnabled() {
    return !!process.env.BREVO_API_KEY && !!process.env.BREVO_SENDER_EMAIL;
  }

  private async sendViaBrevo(opts: {
    to: string;
    subject: string;
    html: string;
    fromName?: string;
    replyTo?: string | null;
    attachments?: { filename: string; content: string; contentType?: string }[];
  }) {
    const body: any = {
      sender: {
        name: opts.fromName || process.env.BREVO_SENDER_NAME || 'Tienda',
        email: process.env.BREVO_SENDER_EMAIL,
      },
      to: [{ email: opts.to }],
      subject: opts.subject,
      htmlContent: opts.html,
    };
    if (opts.replyTo) body.replyTo = { email: opts.replyTo };
    if (opts.attachments?.length) {
      body.attachment = opts.attachments.map((a) => ({
        name: a.filename,
        content: a.content, // base64
      }));
    }

    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY as string,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`Brevo ${res.status}: ${t.slice(0, 200)}`);
    }
  }

  // DIAGNÓSTICO TEMPORAL: intenta enviar por la cuenta central y devuelve el
  // error exacto. Prueba Brevo (HTTP) si está configurado; si no, SMTP.
  // Estado de los transportes de correo (SOLO lectura, sin enviar nada ni exponer
  // secretos). Sirve para validar que el envío central está activo.
  transportStatus() {
    return {
      resend: this.resendEnabled(),
      resendFrom: process.env.RESEND_FROM_EMAIL || null,
      brevo: this.brevoEnabled(),
      brevoFrom: process.env.BREVO_SENDER_EMAIL || null,
      globalSmtp: !!this.transporter,
      // Hay algún transporte central disponible (sin depender del SMTP de la empresa).
      centralReady:
        this.resendEnabled() || this.brevoEnabled() || !!this.transporter,
    };
  }

  async diag(to: string) {
    if (this.resendEnabled()) {
      try {
        await this.sendViaResend({
          to,
          subject: 'Diagnóstico de correo',
          html: '<p>Prueba de envío por API (Resend).</p>',
          fromName: 'Pegazo',
        });
        return { ok: true, via: 'resend', from: process.env.RESEND_FROM_EMAIL };
      } catch (e: any) {
        return { ok: false, via: 'resend', error: e?.message };
      }
    }
    if (this.brevoEnabled()) {
      try {
        await this.sendViaBrevo({
          to,
          subject: 'Diagnóstico de correo',
          html: '<p>Prueba de envío por API (Brevo).</p>',
          fromName: 'Pegazo',
        });
        return { ok: true, via: 'brevo', from: process.env.BREVO_SENDER_EMAIL };
      } catch (e: any) {
        return { ok: false, via: 'brevo', error: e?.message };
      }
    }
    return this.diagSmtp(to);
  }

  private async diagSmtp(to: string) {
    const r = this.resolveTransporter();
    if (!r) return { ok: false, error: 'Sin transporter: MAIL_* no está cargado en el entorno.' };
    try {
      await r.tx.sendMail({
        from: r.from,
        to,
        subject: 'Diagnóstico de correo',
        text: 'Prueba de envío de la plataforma.',
      });
      return { ok: true, from: r.from };
    } catch (e: any) {
      return { ok: false, from: r.from, error: e?.message, code: e?.code, command: e?.command };
    }
  }

  // Envía un correo de prueba con el SMTP de la empresa (para el botón "probar").
  async sendTest(to: string, smtp: SmtpConfig, companyName = 'Tu tienda') {
    const resolved = this.resolveTransporter(smtp);
    if (!resolved) throw new Error('SMTP no configurado');
    await resolved.tx.sendMail({
      from: resolved.from,
      to,
      subject: `Correo de prueba · ${companyName}`,
      html: `<p style="font-family:Arial,sans-serif">✅ ¡Tu correo quedó configurado correctamente! Este es un mensaje de prueba de <b>${companyName}</b>.</p>`,
    });
  }

  async sendPasswordReset(to: string, resetUrl: string, name?: string) {
    const subject = 'Restablece tu contraseña · Pegazo';
    const base = process.env.FRONTEND_URL || 'https://pegazo.co';
    const logo = `${base}/images/logo_pegazo.png`;
    const html = `
      <div style="background:#f4f2ee; padding:28px 0; font-family:Arial,Helvetica,sans-serif;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px; margin:0 auto; background:#ffffff; border-radius:18px; overflow:hidden; box-shadow:0 8px 30px rgba(0,0,0,0.06);">
          <tr>
            <td style="background:linear-gradient(135deg,#EA5B0C,#F59E0B); padding:28px 24px; text-align:center;">
              <img src="${logo}" alt="Pegazo" width="150" style="display:inline-block; max-width:150px; height:auto;" />
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 8px;">
              <h1 style="margin:0 0 6px; font-size:20px; color:#1F1B16;">Restablece tu contraseña</h1>
              <p style="margin:0 0 14px; font-size:14px; color:#5b5349; line-height:1.6;">
                Hola${name ? ' ' + name : ''}, recibimos una solicitud para restablecer la contraseña de tu cuenta.
                Si fuiste tú, toca el botón. El enlace vence en <b>30 minutos</b>.
              </p>
              <p style="text-align:center; margin:24px 0;">
                <a href="${resetUrl}" style="background:linear-gradient(135deg,#EA5B0C,#F59E0B); color:#ffffff; text-decoration:none; font-weight:bold; padding:13px 26px; border-radius:12px; display:inline-block; font-size:14px;">
                  Crear nueva contraseña
                </a>
              </p>
              <p style="font-size:12px; color:#8a8073; line-height:1.6;">
                Si el botón no funciona, copia y pega este enlace en tu navegador:<br>
                <a href="${resetUrl}" style="color:#B4480A; word-break:break-all;">${resetUrl}</a>
              </p>
              <p style="font-size:12px; color:#8a8073; margin-top:14px;">
                Si tú no lo solicitaste, ignora este correo; tu contraseña no cambiará.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 24px 26px; text-align:center; border-top:1px solid #eee;">
              <p style="margin:0; font-size:11px; color:#a89f92;">© ${new Date().getFullYear()} Pegazo · El sistema que hace despegar tu negocio</p>
            </td>
          </tr>
        </table>
      </div>
    `;

    // Entrega por la cuenta central: Resend (HTTP, funciona en Railway) →
    // Brevo → SMTP. Antes solo intentaba SMTP y, sin él, el enlace no salía.
    if (this.resendEnabled()) {
      await this.sendViaResend({ to, subject, html, fromName: 'Pegazo' });
      return;
    }
    if (this.brevoEnabled()) {
      await this.sendViaBrevo({ to, subject, html, fromName: 'Pegazo' });
      return;
    }
    if (!this.transporter) {
      this.logger.warn(`[SIN CORREO] Enlace para ${to}: ${resetUrl}`);
      return;
    }
    const from =
      process.env.MAIL_FROM || process.env.MAIL_USER || 'no-reply@localhost';
    await this.transporter.sendMail({ from, to, subject, html });
  }

  // Aviso al equipo de Pegazo cuando un prospecto nuevo escribe al bot de
  // captación. Envía por la cuenta central (Resend → Brevo → SMTP). Nunca lanza.
  async sendPlatformLeadAlert(
    to: string,
    opts: { phone: string; text?: string },
  ): Promise<void> {
    try {
      if (!to) return;
      const subject = '🟢 Nuevo prospecto escribió · Pegazo';
      const base = process.env.FRONTEND_URL || 'https://pegazo.co';
      const panel = `${base}/platform/leads`;
      const wa = `https://wa.me/${(opts.phone || '').replace(/\D/g, '')}`;
      const msg = (opts.text || '').trim();
      const html = `
        <div style="background:#f4f2ee; padding:28px 0; font-family:Arial,Helvetica,sans-serif;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px; margin:0 auto; background:#ffffff; border-radius:18px; overflow:hidden; box-shadow:0 8px 30px rgba(0,0,0,0.06);">
            <tr><td style="background:linear-gradient(135deg,#EA5B0C,#F59E0B); padding:22px 24px; text-align:center;">
              <span style="color:#fff; font-size:18px; font-weight:bold;">Nuevo prospecto en Pegazo</span>
            </td></tr>
            <tr><td style="padding:24px 28px 10px;">
              <p style="margin:0 0 12px; font-size:14px; color:#1F1B16;">Un cliente nuevo acaba de escribir al bot de captación 🎉</p>
              <p style="margin:0 0 6px; font-size:14px; color:#5b5349;"><b>Teléfono:</b> <a href="${wa}" style="color:#B4480A;">+${(opts.phone || '').replace(/\D/g, '')}</a></p>
              ${msg ? `<p style="margin:0 0 14px; font-size:14px; color:#5b5349;"><b>Mensaje:</b> ${msg.replace(/[<>]/g, '')}</p>` : ''}
              <p style="text-align:center; margin:22px 0;">
                <a href="${panel}" style="background:linear-gradient(135deg,#EA5B0C,#F59E0B); color:#fff; text-decoration:none; font-weight:bold; padding:12px 24px; border-radius:12px; display:inline-block; font-size:14px;">Abrir Prospectos</a>
              </p>
            </td></tr>
            <tr><td style="padding:14px 24px 24px; text-align:center; border-top:1px solid #eee;">
              <p style="margin:0; font-size:11px; color:#a89f92;">© ${new Date().getFullYear()} Pegazo</p>
            </td></tr>
          </table>
        </div>`;

      if (this.resendEnabled()) {
        await this.sendViaResend({ to, subject, html, fromName: 'Pegazo' });
        return;
      }
      if (this.brevoEnabled()) {
        await this.sendViaBrevo({ to, subject, html, fromName: 'Pegazo' });
        return;
      }
      if (!this.transporter) {
        this.logger.warn(`[SIN CORREO] Nuevo prospecto ${opts.phone} (aviso a ${to} no enviado)`);
        return;
      }
      const from =
        process.env.MAIL_FROM || process.env.MAIL_USER || 'no-reply@localhost';
      await this.transporter.sendMail({ from, to, subject, html });
    } catch (e) {
      this.logger.error(`No se pudo enviar aviso de prospecto: ${String(e)}`);
    }
  }

  // Aviso de vencimientos tributarios (E2b). Envía por la cuenta central
  // (Resend → Brevo → SMTP). Nunca lanza: el cron no debe caerse por un correo.
  async sendTaxDeadlineAlert(opts: {
    to: string;
    companyName: string;
    items: { title: string; period?: string | null; daysLeft: number; phase: string }[];
  }): Promise<{ ok: boolean }> {
    const { to, companyName, items } = opts;
    if (!to || !items?.length) return { ok: false };
    const base = process.env.FRONTEND_URL || 'https://pegazo.co';
    const logo = `${base}/images/logo_pegazo.png`;
    const url = `${base}/dashboard/calendario-tributario`;
    const label = (n: number) =>
      n < 0
        ? `Venció hace ${Math.abs(n)} día${Math.abs(n) !== 1 ? 's' : ''}`
        : n === 0
          ? 'Vence hoy'
          : n === 1
            ? 'Vence mañana'
            : `Faltan ${n} días`;
    const rows = items
      .map(
        (it) => `
          <tr>
            <td style="padding:10px 0; border-bottom:1px solid #f0ece5;">
              <span style="font-size:14px; color:#1F1B16; font-weight:bold;">${it.title}</span>
              ${it.period ? `<span style="font-size:12px; color:#8a8073;"> · ${it.period}</span>` : ''}
              <br><span style="font-size:12px; color:${it.phase === 'VENCIDO' ? '#c0392b' : '#B4480A'};">${label(it.daysLeft)}</span>
            </td>
          </tr>`,
      )
      .join('');
    const subject =
      items.length === 1
        ? `Vencimiento tributario · ${companyName}`
        : `${items.length} vencimientos tributarios · ${companyName}`;
    const html = `
      <div style="background:#f4f2ee; padding:28px 0; font-family:Arial,Helvetica,sans-serif;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px; margin:0 auto; background:#ffffff; border-radius:18px; overflow:hidden; box-shadow:0 8px 30px rgba(0,0,0,0.06);">
          <tr><td style="background:linear-gradient(135deg,#EA5B0C,#F59E0B); padding:24px; text-align:center;">
            <img src="${logo}" alt="Pegazo" width="140" style="display:inline-block; max-width:140px; height:auto;" />
          </td></tr>
          <tr><td style="padding:26px 28px 8px;">
            <h1 style="margin:0 0 6px; font-size:19px; color:#1F1B16;">Tienes obligaciones por vencer</h1>
            <p style="margin:0 0 12px; font-size:14px; color:#5b5349; line-height:1.6;">
              ${companyName}, estas son las obligaciones tributarias que requieren tu atención:
            </p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
            <p style="text-align:center; margin:22px 0;">
              <a href="${url}" style="background:linear-gradient(135deg,#EA5B0C,#F59E0B); color:#ffffff; text-decoration:none; font-weight:bold; padding:12px 24px; border-radius:12px; display:inline-block; font-size:14px;">Ver mi calendario</a>
            </p>
            <p style="font-size:11px; color:#8a8073; line-height:1.6;">
              Las fechas dependen de tu régimen y del último dígito de tu NIT. Valida siempre con tu contador y con la norma vigente de la DIAN.
            </p>
          </td></tr>
          <tr><td style="padding:14px 24px 24px; text-align:center; border-top:1px solid #eee;">
            <p style="margin:0; font-size:11px; color:#a89f92;">© ${new Date().getFullYear()} Pegazo · El sistema que hace despegar tu negocio</p>
          </td></tr>
        </table>
      </div>`;
    try {
      if (this.resendEnabled()) {
        await this.sendViaResend({ to, subject, html, fromName: 'Pegazo' });
        return { ok: true };
      }
      if (this.brevoEnabled()) {
        await this.sendViaBrevo({ to, subject, html, fromName: 'Pegazo' });
        return { ok: true };
      }
      if (this.transporter) {
        const from =
          process.env.MAIL_FROM || process.env.MAIL_USER || 'no-reply@localhost';
        await this.transporter.sendMail({ from, to, subject, html });
        return { ok: true };
      }
      this.logger.warn(`[SIN CORREO] Aviso tributario para ${to}`);
      return { ok: false };
    } catch (e) {
      this.logger.warn(`sendTaxDeadlineAlert falló para ${to}: ${e}`);
      return { ok: false };
    }
  }

  // Aviso al dueño de que el canal de consignaciones dejó de recibir (o el
  // ayudante quedó con el enlace viejo). Informativo, nunca alarmista.
  async sendBankHealthAlert(opts: {
    to: string;
    companyName: string;
    problem: 'en_riesgo' | 'roto';
    daysSinceLast?: number | null;
  }): Promise<{ ok: boolean }> {
    const { to, companyName, problem, daysSinceLast } = opts;
    if (!to) return { ok: false };
    const base = process.env.FRONTEND_URL || 'https://pegazo.co';
    const logo = `${base}/images/logo_pegazo.png`;
    const url = `${base}/dashboard/bank`;
    const titulo =
      problem === 'roto'
        ? 'Tus consignaciones no están llegando'
        : 'Hace días no entran consignaciones';
    const detalle =
      problem === 'roto'
        ? 'Detectamos que tu ayudante sigue enviando al enlace anterior, así que las consignaciones no están llegando a Pegazo. Entra y actualiza el ayudante con el enlace nuevo; te guiamos paso a paso.'
        : `${
            daysSinceLast != null
              ? `Hace ${daysSinceLast} día${daysSinceLast !== 1 ? 's' : ''} `
              : ''
          }no entra ninguna consignación, aunque el aviso está activo. Puede que el ayudante esté apagado o con el enlace viejo. Entra y revisa la conexión; te guiamos paso a paso.`;
    const subject = `${titulo} · ${companyName}`;
    const html = `
      <div style="background:#f4f2ee; padding:28px 0; font-family:Arial,Helvetica,sans-serif;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px; margin:0 auto; background:#ffffff; border-radius:18px; overflow:hidden; box-shadow:0 8px 30px rgba(0,0,0,0.06);">
          <tr><td style="background:linear-gradient(135deg,#EA5B0C,#F59E0B); padding:24px; text-align:center;">
            <img src="${logo}" alt="Pegazo" width="140" style="display:inline-block; max-width:140px; height:auto;" />
          </td></tr>
          <tr><td style="padding:26px 28px 8px;">
            <h1 style="margin:0 0 6px; font-size:19px; color:#1F1B16;">${titulo}</h1>
            <p style="margin:0 0 12px; font-size:14px; color:#5b5349; line-height:1.6;">
              ${companyName}, ${detalle}
            </p>
            <p style="text-align:center; margin:22px 0;">
              <a href="${url}" style="background:linear-gradient(135deg,#EA5B0C,#F59E0B); color:#ffffff; text-decoration:none; font-weight:bold; padding:12px 24px; border-radius:12px; display:inline-block; font-size:14px;">Revisar la conexión</a>
            </p>
          </td></tr>
          <tr><td style="padding:14px 24px 24px; text-align:center; border-top:1px solid #eee;">
            <p style="margin:0; font-size:11px; color:#a89f92;">© ${new Date().getFullYear()} Pegazo · El sistema que hace despegar tu negocio</p>
          </td></tr>
        </table>
      </div>`;
    try {
      if (this.resendEnabled()) {
        await this.sendViaResend({ to, subject, html, fromName: 'Pegazo' });
        return { ok: true };
      }
      if (this.brevoEnabled()) {
        await this.sendViaBrevo({ to, subject, html, fromName: 'Pegazo' });
        return { ok: true };
      }
      if (this.transporter) {
        const from =
          process.env.MAIL_FROM || process.env.MAIL_USER || 'no-reply@localhost';
        await this.transporter.sendMail({ from, to, subject, html });
        return { ok: true };
      }
      this.logger.warn(`[SIN CORREO] Aviso de banco para ${to}`);
      return { ok: false };
    } catch (e) {
      this.logger.warn(`sendBankHealthAlert falló para ${to}: ${e}`);
      return { ok: false };
    }
  }

  // Envío genérico de un documento (factura electrónica) al correo del cliente.
  // Usa la misma prioridad: Resend/Brevo (si la empresa no puso su SMTP) o el
  // SMTP propio de la empresa. Lanza si no hay ningún medio configurado.
  async sendInvoiceEmail(opts: {
    to: string;
    subject: string;
    html: string;
    companyName: string;
    smtp?: SmtpConfig;
    attachments?: { filename: string; content: string; contentType?: string }[];
  }): Promise<{ ok: boolean; via: string }> {
    const { to, subject, html, companyName, smtp, attachments } = opts;

    if (!smtp?.host && this.resendEnabled()) {
      await this.sendViaResend({ to, subject, html, fromName: companyName, attachments });
      return { ok: true, via: 'resend' };
    }
    if (!smtp?.host && this.brevoEnabled()) {
      await this.sendViaBrevo({ to, subject, html, fromName: companyName, attachments });
      return { ok: true, via: 'brevo' };
    }
    const resolved = this.resolveTransporter(smtp);
    if (!resolved) {
      throw new Error('No hay correo configurado para enviar la factura.');
    }
    const usingOwn = !!smtp?.host;
    const from = usingOwn
      ? resolved.from
      : `"${companyName}" <${resolved.from}>`;
    await resolved.tx.sendMail({
      from,
      to,
      subject,
      html,
      // content viene en base64 (p. ej. el PDF): nodemailer lo decodifica.
      attachments: attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        encoding: 'base64',
        contentType: a.contentType,
      })),
    });
    return { ok: true, via: usingOwn ? 'smtp-empresa' : 'smtp-global' };
  }

  // Recordatorio de pago de un crédito (fiado) AL CLIENTE. Lo dispara el cron
  // diario (si la empresa activó los recordatorios) o el botón "Recordar ahora"
  // del módulo Créditos. Misma prioridad de envío que la factura: Resend/Brevo
  // (central) o el SMTP propio de la empresa. Lanza si no hay medio configurado.
  async sendCreditReminder(opts: {
    to: string;
    companyName: string;
    smtp?: SmtpConfig;
    brandColor?: string | null;
    logo?: string | null;
    customerName?: string | null;
    saleCode: string;
    installmentLabel?: string | null; // "Cuota 2 de 6" | null (fiado simple)
    dueDate: Date;
    overdue: boolean;
    overdueDays?: number;
    amount: number; // monto de la cuota (o del saldo si es fiado simple)
    saldo: number; // saldo total del crédito
    supportEmail?: string | null;
    supportPhone?: string | null;
    // Qué se le recuerda: 'compra' (fiado de ventas, por defecto) o 'préstamo'.
    kind?: 'compra' | 'préstamo';
  }): Promise<{ ok: boolean; via: string }> {
    const accent = opts.brandColor || '#f97316';
    const kind = opts.kind === 'préstamo' ? 'préstamo' : 'compra';
    const money = (n: number) =>
      '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
    const dueStr = new Date(opts.dueDate).toLocaleDateString('es-CO', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    });
    const hi = opts.customerName
      ? `Hola, ${this.escapeHtml(opts.customerName)}:`
      : 'Hola:';
    const title = opts.overdue ? 'Tienes un pago vencido' : 'Recordatorio de pago';
    const badge = opts.overdue
      ? `Vencido${
          opts.overdueDays
            ? ` hace ${opts.overdueDays} día${opts.overdueDays === 1 ? '' : 's'}`
            : ''
        }`
      : `Vence el ${dueStr}`;
    const lead = opts.overdue
      ? `la cuota de tu ${kind} <b>${this.escapeHtml(
          opts.saleCode,
        )}</b> venció el <b>${dueStr}</b> y aún figura pendiente.`
      : `te recordamos que tienes una cuota por pagar de tu ${kind} <b>${this.escapeHtml(
          opts.saleCode,
        )}</b>, con vencimiento el <b>${dueStr}</b>.`;
    const rowsHtml = [
      opts.installmentLabel
        ? `<tr><td style="padding:8px 0;color:#6b7280;">Cuota</td><td style="padding:8px 0;text-align:right;font-weight:700;color:#111827;">${this.escapeHtml(
            opts.installmentLabel,
          )}</td></tr>`
        : '',
      `<tr><td style="padding:8px 0;color:#6b7280;">Monto de la cuota</td><td style="padding:8px 0;text-align:right;font-weight:700;color:#111827;">${money(
        opts.amount,
      )}</td></tr>`,
      `<tr><td style="padding:8px 0;color:#6b7280;">Saldo total del crédito</td><td style="padding:8px 0;text-align:right;font-weight:700;color:${accent};">${money(
        opts.saldo,
      )}</td></tr>`,
    ].join('');
    const body = `
      <p style="margin:0 0 12px;font-size:15px;color:#111827;">${hi}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#374151;">${lead}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;border-top:1px solid #eef0f3;border-bottom:1px solid #eef0f3;">${rowsHtml}</table>
      <p style="margin:18px 0 0;font-size:14px;line-height:1.6;color:#374151;">Acércate a pagar o escríbenos para coordinar tu abono. ${kind === 'préstamo' ? '¡Gracias por tu puntualidad!' : '¡Gracias por tu compra!'}</p>`;
    const html = this.emailShell({
      accent,
      companyName: opts.companyName,
      logo: opts.logo,
      preheader: opts.overdue
        ? `Pago vencido de ${opts.saleCode}`
        : `Tu cuota vence el ${dueStr}`,
      title,
      subtitle: null,
      badge,
      body,
      supportEmail: opts.supportEmail,
      supportPhone: opts.supportPhone,
    });
    const subject = opts.overdue
      ? `Pago vencido · ${opts.saleCode}`
      : `Recordatorio de pago · ${opts.saleCode}`;
    return this.sendInvoiceEmail({
      to: opts.to,
      subject,
      html,
      companyName: opts.companyName,
      smtp: opts.smtp,
    });
  }

  // ───────── Correo al CREAR una venta a crédito (fiado) ─────────
  // Le detalla al cliente todo su crédito: lo que lleva, el total, el recargo,
  // la cuota inicial, el cronograma completo de cuotas (fechas e importes) y el
  // saldo. Sirve de comprobante del acuerdo. Para FINANCIERA no aplica (ese
  // negocio maneja sus préstamos en su propio módulo).
  async sendCreditCreated(opts: {
    to: string;
    companyName: string;
    smtp?: SmtpConfig;
    brandColor?: string | null;
    logo?: string | null;
    customerName?: string | null;
    saleCode: string;
    saleDate: Date;
    // Qué lleva el cliente (productos/servicios).
    items: { name: string; qty: number; total: number }[];
    total: number; // total de los bienes/servicios (antes del recargo)
    interestAmount: number; // recargo por financiación (en pesos)
    interestPercent?: number | null; // % del recargo (informativo)
    downPayment: number; // cuota inicial entregada
    obligation: number; // total + recargo (lo que pagará en total)
    saldo: number; // saldo pendiente tras la cuota inicial
    // Cronograma de cuotas (vacío en fiado simple sin cuotas).
    installments: { number: number; dueDate: Date; amount: number }[];
    dueDate?: Date | null; // vencimiento del fiado simple (sin cronograma)
    supportEmail?: string | null;
    supportPhone?: string | null;
  }): Promise<{ ok: boolean; via: string }> {
    const accent = opts.brandColor || '#f97316';
    const money = (n: number) =>
      '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
    const fmtDate = (d: Date | string) =>
      new Date(d).toLocaleDateString('es-CO', {
        day: '2-digit',
        month: 'long',
        year: 'numeric',
      });
    const hi = opts.customerName
      ? `Hola, ${this.escapeHtml(opts.customerName)}:`
      : 'Hola:';

    // Detalle de lo que lleva el cliente.
    const itemsRows = (opts.items || [])
      .map(
        (it) =>
          `<tr><td style="padding:7px 0;color:#374151;">${this.escapeHtml(
            it.name || 'Artículo',
          )}${
            it.qty && it.qty > 1
              ? ` <span style="color:#9ca3af;">×${it.qty}</span>`
              : ''
          }</td><td style="padding:7px 0;text-align:right;color:#111827;white-space:nowrap;">${money(
            it.total,
          )}</td></tr>`,
      )
      .join('');
    const itemsTable = itemsRows
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;margin:0 0 4px;">${itemsRows}</table>`
      : '';

    // Resumen económico (total, recargo, inicial, obligación, saldo).
    const summaryRow = (
      label: string,
      value: string,
      opts2?: { strong?: boolean; color?: string },
    ) =>
      `<tr><td style="padding:8px 0;color:#6b7280;">${label}</td><td style="padding:8px 0;text-align:right;font-weight:${
        opts2?.strong ? 700 : 600
      };color:${opts2?.color || '#111827'};">${value}</td></tr>`;
    const summaryRows = [
      summaryRow('Total de la compra', money(opts.total)),
      opts.interestAmount > 0
        ? summaryRow(
            `Recargo por financiación${
              opts.interestPercent ? ` (${opts.interestPercent}%)` : ''
            }`,
            money(opts.interestAmount),
          )
        : '',
      opts.downPayment > 0
        ? summaryRow('Cuota inicial', `− ${money(opts.downPayment)}`)
        : '',
      summaryRow('Total a crédito', money(opts.obligation), { strong: true }),
      summaryRow('Saldo pendiente', money(opts.saldo), {
        strong: true,
        color: accent,
      }),
    ].join('');
    const summaryTable = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;border-top:1px solid #eef0f3;border-bottom:1px solid #eef0f3;">${summaryRows}</table>`;

    // Cronograma de cuotas o, en fiado simple, el único vencimiento del saldo.
    let planBlock = '';
    if (opts.installments && opts.installments.length) {
      const planRows = opts.installments
        .map(
          (c) =>
            `<tr><td style="padding:7px 0;color:#374151;">Cuota ${c.number} <span style="color:#9ca3af;">·</span> ${fmtDate(
              c.dueDate,
            )}</td><td style="padding:7px 0;text-align:right;font-weight:600;color:#111827;white-space:nowrap;">${money(
              c.amount,
            )}</td></tr>`,
        )
        .join('');
      planBlock = `
      <p style="margin:22px 0 8px;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:#6b7280;">Plan de pagos (${opts.installments.length} cuota${
        opts.installments.length === 1 ? '' : 's'
      })</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;border-top:1px solid #eef0f3;border-bottom:1px solid #eef0f3;">${planRows}</table>`;
    } else if (opts.dueDate) {
      planBlock = `
      <p style="margin:22px 0 8px;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:#6b7280;">Fecha de pago</p>
      <p style="margin:0;font-size:15px;color:#111827;">El saldo de <b>${money(
        opts.saldo,
      )}</b> vence el <b>${fmtDate(opts.dueDate)}</b>.</p>`;
    }

    const itemsLabel = itemsTable
      ? `<p style="margin:0 0 8px;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:#6b7280;">Tu compra</p>`
      : '';
    const body = `
      <p style="margin:0 0 12px;font-size:15px;color:#111827;">${hi}</p>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#374151;">Registramos tu compra a crédito <b>${this.escapeHtml(
        opts.saleCode,
      )}</b> del ${fmtDate(
        opts.saleDate,
      )}. Aquí tienes el detalle para que lo tengas a la mano.</p>
      ${itemsLabel}${itemsTable}
      ${summaryTable}
      ${planBlock}
      <p style="margin:22px 0 0;font-size:14px;line-height:1.6;color:#374151;">Te avisaremos cuando se acerque cada vencimiento. Si tienes cualquier duda sobre tu crédito, escríbenos. ¡Gracias por tu compra!</p>`;

    const html = this.emailShell({
      accent,
      companyName: opts.companyName,
      logo: opts.logo,
      preheader: `Detalle de tu crédito ${opts.saleCode} · saldo ${money(
        opts.saldo,
      )}`,
      title: 'Tu compra a crédito',
      subtitle: null,
      badge: `Saldo ${money(opts.saldo)}`,
      body,
      supportEmail: opts.supportEmail,
      supportPhone: opts.supportPhone,
    });
    return this.sendInvoiceEmail({
      to: opts.to,
      subject: `Tu compra a crédito · ${opts.saleCode}`,
      html,
      companyName: opts.companyName,
      smtp: opts.smtp,
    });
  }

  // Escapa texto para insertarlo con seguridad en el HTML del correo.
  private escapeHtml(s?: string | null): string {
    return String(s ?? '').replace(
      /[&<>"']/g,
      (c) =>
        (({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        }) as Record<string, string>)[c],
    );
  }

  // Plantilla base (email-safe) compartida por los correos al cliente: cabecera
  // con marca (logo o nombre + color), cuerpo y pie con soporte. Tablas + estilos
  // en línea para que se vea bien en Gmail, Outlook y Apple Mail.
  private emailShell(opts: {
    accent: string;
    companyName: string;
    logo?: string | null;
    preheader?: string;
    title: string;
    subtitle?: string | null;
    badge?: string | null;
    body: string;
    supportEmail?: string | null;
    supportPhone?: string | null;
  }): string {
    const {
      accent,
      companyName,
      logo,
      preheader,
      title,
      subtitle,
      badge,
      body,
      supportEmail,
      supportPhone,
    } = opts;
    const year = new Date().getFullYear();
    const name = this.safeName(companyName);
    const header = logo
      ? `<img src="${logo}" alt="${name}" width="130" style="max-width:140px;max-height:54px;object-fit:contain;display:inline-block;margin-bottom:12px;">`
      : `<div style="font-size:20px;font-weight:800;color:#ffffff;letter-spacing:-0.3px;margin-bottom:8px;">${name}</div>`;
    const support = [
      supportEmail
        ? `<a href="mailto:${supportEmail}" style="color:#6b7280;text-decoration:none;">${this.escapeHtml(
            supportEmail,
          )}</a>`
        : null,
      supportPhone
        ? `<span style="color:#6b7280;">${this.escapeHtml(supportPhone)}</span>`
        : null,
    ]
      .filter(Boolean)
      .join(' &nbsp;·&nbsp; ');

    return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"></head>
<body style="margin:0;padding:0;background:#eef0f3;">
  ${
    preheader
      ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#eef0f3;font-size:1px;line-height:1px;">${this.escapeHtml(
          preheader,
        )}</div>`
      : ''
  }
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef0f3;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:18px;overflow:hidden;box-shadow:0 10px 34px rgba(17,24,39,0.09);">
        <tr><td style="background:${accent};padding:30px 32px;text-align:center;">
          ${header}
          <div style="font-size:22px;font-weight:800;color:#ffffff;line-height:1.25;">${this.escapeHtml(
            title,
          )}</div>
          ${
            subtitle
              ? `<div style="font-size:14px;color:#ffffff;opacity:.9;margin-top:4px;">${this.escapeHtml(
                  subtitle,
                )}</div>`
              : ''
          }
          ${
            badge
              ? `<div style="margin-top:14px;"><span style="display:inline-block;background:rgba(255,255,255,0.18);color:#ffffff;font-size:13px;font-weight:700;padding:7px 16px;border-radius:999px;letter-spacing:.4px;">${this.escapeHtml(
                  badge,
                )}</span></div>`
              : ''
          }
        </td></tr>
        <tr><td style="padding:28px 32px;color:#111827;">
          ${body}
        </td></tr>
        <tr><td style="padding:20px 32px;background:#f9fafb;border-top:1px solid #eef0f3;text-align:center;">
          ${
            support
              ? `<p style="margin:0 0 6px;font-size:12px;color:#6b7280;">¿Necesitas ayuda? ${support}</p>`
              : ''
          }
          <p style="margin:0;font-size:11px;color:#9ca3af;">© ${year} ${name}. Todos los derechos reservados.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  }

  // Botón (CTA) email-safe con el color de la marca.
  private emailButton(url: string, label: string, accent: string): string {
    return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px auto 4px;"><tr>
      <td align="center" style="border-radius:12px;background:${accent};">
        <a href="${url}" style="display:inline-block;padding:13px 28px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;">${this.escapeHtml(
          label,
        )}</a>
      </td></tr></table>`;
  }

  // Línea de tiempo visual del envío (4 pasos) para el correo de estado.
  private shipTimeline(currentIndex: number, accent: string): string {
    const steps = ['Preparando', 'Despachado', 'En camino', 'Entregado'];
    const cells = steps
      .map((label, i) => {
        const done = i <= currentIndex;
        const bg = done ? accent : '#e5e7eb';
        const txt = done ? '#111827' : '#9ca3af';
        return `<td align="center" valign="top" style="width:25%;padding:0 2px;">
          <div style="width:28px;height:28px;line-height:28px;border-radius:50%;background:${bg};color:#ffffff;font-size:14px;font-weight:700;margin:0 auto;">${
            done ? '&#10003;' : i + 1
          }</div>
          <div style="font-size:11px;color:${txt};margin-top:7px;line-height:1.2;">${label}</div>
        </td>`;
      })
      .join('');
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 24px;"><tr>${cells}</tr></table>`;
  }

  // Aviso al CLIENTE del cambio de estado de su pedido, con la marca de la
  // empresa (logo, nombre y color) y una línea de tiempo del envío. Email-safe.
  async sendOrderStatusUpdate(opts: {
    to: string;
    companyName: string;
    smtp?: SmtpConfig;
    orderCode: string;
    statusLabel: string;
    statusKey?: string | null;
    message: string;
    brandColor?: string | null;
    logo?: string | null;
    carrier?: string | null;
    trackingNumber?: string | null;
    amountToPay?: number | null;
    trackUrl?: string | null;
    replyTo?: string | null;
    supportEmail?: string | null;
    supportPhone?: string | null;
  }): Promise<{ ok: boolean; via: string }> {
    const {
      to,
      companyName,
      smtp,
      orderCode,
      statusLabel,
      statusKey,
      message,
      carrier,
      trackingNumber,
      amountToPay,
      trackUrl,
    } = opts;
    const replyTo = opts.replyTo || undefined;
    const accent = this.safeColor(opts.brandColor) || '#111827';
    const subject = `Tu pedido ${orderCode}: ${statusLabel}`;
    const money = (n) =>
      typeof n === 'number' ? `$${n.toLocaleString('es-CO')}` : '';

    const stepIndex: Record<string, number> = {
      PENDIENTE: 0,
      ASIGNADO_TRANSPORTADORA: 1,
      EN_CAMINO: 2,
      ENTREGADO: 3,
    };
    const isException = statusKey === 'FALLIDO' || statusKey === 'DEVUELTO';
    const idx = statusKey != null ? stepIndex[statusKey] : undefined;

    const detailRows: string[][] = [
      ['Pedido', orderCode],
      carrier ? ['Transportadora', carrier] : null,
      trackingNumber ? ['Guía', trackingNumber] : null,
      amountToPay ? ['Por pagar', money(amountToPay)] : null,
    ].filter(Boolean) as string[][];

    const detailsTable = `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;background:#f9fafb;border:1px solid #eef0f3;border-radius:12px;padding:4px 14px;">
        ${detailRows
          .map(
            ([k, v], i) =>
              `<tr>
                <td style="padding:9px 0;color:#6b7280;${i ? 'border-top:1px solid #eef0f3;' : ''}">${k}</td>
                <td style="padding:9px 0;text-align:right;font-weight:700;color:#111827;${i ? 'border-top:1px solid #eef0f3;' : ''}">${this.escapeHtml(
                  v,
                )}</td>
              </tr>`,
          )
          .join('')}
      </table>`;

    const statusHero = `
      <div style="text-align:center;margin:2px 0 14px;">
        <span style="display:inline-block;background:#f3f4f6;color:${accent};font-size:17px;font-weight:800;padding:10px 22px;border-radius:12px;">${this.escapeHtml(
          statusLabel,
        )}</span>
      </div>
      <p style="margin:0 0 18px;font-size:14px;color:#374151;line-height:1.6;text-align:center;">${this.escapeHtml(
        message,
      )}</p>`;

    const exceptionBanner = isException
      ? `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:14px 16px;margin-bottom:6px;">
           <p style="margin:0;font-size:13px;color:#b91c1c;line-height:1.6;">Nos pondremos en contacto contigo para coordinar los siguientes pasos.</p>
         </div>`
      : '';

    const timeline =
      !isException && idx != null ? this.shipTimeline(idx, accent) : '';

    const body = `
      ${statusHero}
      ${timeline}
      ${exceptionBanner}
      ${detailsTable}
      ${trackUrl ? this.emailButton(trackUrl, 'Ver mi pedido', accent) : ''}
    `;

    const html = this.emailShell({
      accent,
      companyName,
      logo: opts.logo,
      preheader: `${statusLabel} · Pedido ${orderCode}`,
      title: 'Actualización de tu pedido',
      subtitle: `Pedido ${orderCode}`,
      body,
      supportEmail: opts.supportEmail,
      supportPhone: opts.supportPhone,
    });

    if (!smtp?.host && this.resendEnabled()) {
      await this.sendViaResend({ to, subject, html, fromName: companyName, replyTo });
      return { ok: true, via: 'resend' };
    }
    if (!smtp?.host && this.brevoEnabled()) {
      await this.sendViaBrevo({ to, subject, html, fromName: companyName, replyTo });
      return { ok: true, via: 'brevo' };
    }
    const resolved = this.resolveTransporter(smtp);
    if (!resolved) {
      throw new Error('No hay correo configurado para avisar al cliente.');
    }
    const usingOwn = !!smtp?.host;
    const from = usingOwn
      ? resolved.from
      : `"${this.safeName(companyName)}" <${resolved.from}>`;
    await resolved.tx.sendMail({
      from,
      to,
      subject,
      html,
      replyTo: !usingOwn ? replyTo : undefined,
    });
    return { ok: true, via: usingOwn ? 'smtp-empresa' : 'smtp-global' };
  }

  // Correo de CITA al CLIENTE: confirmación al reservar o recordatorio (3, 2 o
  // 1 día antes). Dinámico para cualquier tipo de negocio (barbería, odontología,
  // lavado, etc.): usa el nombre del negocio, el servicio, el profesional, la
  // sede, la fecha y la hora. Incluye un botón de WhatsApp directo para
  // comunicarse con el negocio ("¿Desea comunicarse con <negocio>?"). Email-safe.
  async sendAppointmentEmail(opts: {
    to: string;
    companyName: string;
    smtp?: SmtpConfig;
    brandColor?: string | null;
    logo?: string | null;
    whatsappPhone?: string | null; // solo dígitos
    customerName?: string | null;
    serviceName: string;
    professionalName: string;
    localName?: string | null;
    dateLabel: string; // "lunes, 3 de noviembre de 2026"
    timeLabel: string; // "10:00 a. m."
    kind: 'confirm' | 'confirmed' | 'reminder';
    daysLeft?: number; // solo para kind='reminder' (3, 2 o 1)
    supportEmail?: string | null;
    supportPhone?: string | null;
  }): Promise<{ ok: boolean; via: string }> {
    const {
      to,
      companyName,
      smtp,
      whatsappPhone,
      customerName,
      serviceName,
      professionalName,
      localName,
      dateLabel,
      timeLabel,
      kind,
      daysLeft,
    } = opts;
    const accent = this.safeColor(opts.brandColor) || '#111827';
    const name = this.safeName(companyName);

    const isReminder = kind === 'reminder';
    const isConfirmed = kind === 'confirmed';
    const badge = isReminder
      ? daysLeft === 1
        ? 'Tu cita es mañana'
        : `Faltan ${daysLeft} días`
      : isConfirmed
        ? '¡Cita confirmada!'
        : 'Registro exitoso';
    const subject = isReminder
      ? `Recordatorio: tu cita en ${name} ${
          daysLeft === 1 ? 'es mañana' : `es en ${daysLeft} días`
        }`
      : isConfirmed
        ? `Tu cita en ${name} fue confirmada`
        : `Registro exitoso de tu cita en ${name}`;
    const title = isReminder
      ? 'Recordatorio de tu cita'
      : isConfirmed
        ? '¡Tu cita fue confirmada!'
        : '¡Registro exitoso!';
    const greet = `Hola${customerName ? ` ${this.escapeHtml(customerName)}` : ''}`;
    const intro = isReminder
      ? `${greet}, te recordamos tu próxima cita en <b>${name}</b>.`
      : isConfirmed
        ? `${greet}, <b>${name}</b> confirmó tu cita. ¡Te esperamos!`
        : `${greet}, tu registro en <b>${name}</b> fue exitoso. Estos son los detalles de tu cita:`;

    const row = (label: string, value: string) =>
      `<tr>
        <td style="padding:8px 0;font-size:13px;color:#6b7280;width:40%;">${this.escapeHtml(label)}</td>
        <td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${this.escapeHtml(value)}</td>
      </tr>`;
    const detailsTable = `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 4px;border-top:1px solid #eef0f3;border-bottom:1px solid #eef0f3;">
        ${row('Servicio', serviceName)}
        ${row('Profesional', professionalName)}
        ${localName ? row('Sede', localName) : ''}
        ${row('Fecha', dateLabel)}
        ${row('Hora', timeLabel)}
      </table>`;

    // Botón de WhatsApp directo al negocio.
    const waBlock = whatsappPhone
      ? `<div style="margin-top:24px;text-align:center;">
           <p style="margin:0 0 4px;font-size:14px;color:#374151;">¿Desea comunicarse con ${name}?</p>
           ${this.emailButton(
             `https://wa.me/${whatsappPhone}`,
             'Escribir por WhatsApp',
             '#25D366',
           )}
         </div>`
      : '';

    const body = `
      <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#374151;">${intro}</p>
      ${detailsTable}
      <p style="margin:16px 0 0;font-size:13px;color:#6b7280;line-height:1.5;">Si no puedes asistir, por favor avísanos con tiempo.</p>
      ${waBlock}`;

    const html = this.emailShell({
      accent,
      companyName: name,
      logo: opts.logo,
      preheader: isReminder ? badge : `${serviceName} · ${dateLabel} ${timeLabel}`,
      title,
      subtitle: `${serviceName} · ${dateLabel}`,
      badge,
      body,
      supportEmail: opts.supportEmail,
      supportPhone: opts.supportPhone || (whatsappPhone ?? null),
    });

    if (!smtp?.host && this.resendEnabled()) {
      await this.sendViaResend({ to, subject, html, fromName: name });
      return { ok: true, via: 'resend' };
    }
    if (!smtp?.host && this.brevoEnabled()) {
      await this.sendViaBrevo({ to, subject, html, fromName: name });
      return { ok: true, via: 'brevo' };
    }
    const resolved = this.resolveTransporter(smtp);
    if (!resolved) {
      throw new Error('No hay correo configurado para enviar la cita.');
    }
    const usingOwn = !!smtp?.host;
    const from = usingOwn ? resolved.from : `"${name}" <${resolved.from}>`;
    await resolved.tx.sendMail({ from, to, subject, html });
    return { ok: true, via: usingOwn ? 'smtp-empresa' : 'smtp-global' };
  }

  // Correo de AGRADECIMIENTO tras la visita (cuando se cobra la cita): da las
  // gracias e invita a agendar la próxima cita con un botón a la página pública
  // de reservas. Dinámico para cualquier tipo de negocio. Email-safe.
  async sendAppointmentThankYou(opts: {
    to: string;
    companyName: string;
    smtp?: SmtpConfig;
    brandColor?: string | null;
    logo?: string | null;
    customerName?: string | null;
    serviceName?: string | null;
    bookingUrl?: string | null;
    whatsappPhone?: string | null;
    supportEmail?: string | null;
    supportPhone?: string | null;
  }): Promise<{ ok: boolean; via: string }> {
    const { to, smtp, bookingUrl, whatsappPhone } = opts;
    const accent = this.safeColor(opts.brandColor) || '#111827';
    const name = this.safeName(opts.companyName);
    const greet = `Hola${opts.customerName ? ` ${this.escapeHtml(opts.customerName)}` : ''}`;
    const subject = `Gracias por tu visita a ${name}`;

    const body = `
      <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#374151;">${greet}, ¡gracias por visitar <b>${name}</b>${
        opts.serviceName
          ? ` para tu <b>${this.escapeHtml(opts.serviceName)}</b>`
          : ''
      }!</p>
      <p style="margin:0 0 4px;font-size:15px;line-height:1.6;color:#374151;">¿Deseas agendar tu próxima cita? Hazlo en un minuto:</p>
      ${
        bookingUrl
          ? this.emailButton(bookingUrl, 'Agendar mi próxima cita', accent)
          : ''
      }
      ${
        whatsappPhone
          ? `<div style="margin-top:18px;text-align:center;"><p style="margin:0 0 4px;font-size:13px;color:#6b7280;">¿Prefieres escribirnos?</p>${this.emailButton(
              `https://wa.me/${whatsappPhone}`,
              'Escribir por WhatsApp',
              '#25D366',
            )}</div>`
          : ''
      }`;

    const html = this.emailShell({
      accent,
      companyName: name,
      logo: opts.logo,
      preheader: `Gracias por tu visita · agenda tu próxima cita`,
      title: '¡Gracias por tu visita!',
      subtitle: opts.serviceName || null,
      badge: 'Vuelve pronto',
      body,
      supportEmail: opts.supportEmail,
      supportPhone: opts.supportPhone || (whatsappPhone ?? null),
    });

    if (!smtp?.host && this.resendEnabled()) {
      await this.sendViaResend({ to, subject, html, fromName: name });
      return { ok: true, via: 'resend' };
    }
    if (!smtp?.host && this.brevoEnabled()) {
      await this.sendViaBrevo({ to, subject, html, fromName: name });
      return { ok: true, via: 'brevo' };
    }
    const resolved = this.resolveTransporter(smtp);
    if (!resolved) {
      throw new Error('No hay correo configurado para enviar el agradecimiento.');
    }
    const usingOwn = !!smtp?.host;
    const from = usingOwn ? resolved.from : `"${name}" <${resolved.from}>`;
    await resolved.tx.sendMail({ from, to, subject, html });
    return { ok: true, via: usingOwn ? 'smtp-empresa' : 'smtp-global' };
  }

  // Correo de CONFIRMACIÓN de compra con TODOS los datos (items, totales,
  // entrega, dirección). Marca de la empresa. Email-safe.
  async sendOrderConfirmation(opts: {
    to: string;
    companyName: string;
    smtp?: SmtpConfig;
    brandColor?: string | null;
    logo?: string | null;
    trackUrl?: string | null;
    // Enlace para que el CLIENTE confirme el pedido (contra entrega). Si viene,
    // el correo muestra un botón "Confirmar mi pedido" destacado.
    confirmUrl?: string | null;
    replyTo?: string | null;
    supportEmail?: string | null;
    supportPhone?: string | null;
    order: {
      code: string;
      items: {
        name: string;
        quantity: number;
        price: number;
        image?: string | null;
      }[];
      subtotal?: number | null;
      shippingCost?: number | null;
      total: number;
      address?: string | null;
      customerName?: string | null;
      paymentLabel?: string | null;
      deliveryLabel?: string | null;
      carrier?: string | null;
      estimatedTime?: string | null;
      amountToPay?: number | null;
    };
  }): Promise<{ ok: boolean; via: string }> {
    const { to, companyName, smtp, trackUrl, confirmUrl, order } = opts;
    const accent = this.safeColor(opts.brandColor) || '#111827';
    const money = (n) =>
      typeof n === 'number' ? `$${n.toLocaleString('es-CO')}` : '';
    const subject = `Confirmación de tu pedido ${order.code}`;
    const firstName = (order.customerName || '').trim().split(/\s+/)[0] || '';

    const itemsHtml = (order.items || [])
      .map(
        (it, i) =>
          `<tr>
            ${
              it.image
                ? `<td width="52" style="padding:9px 10px 9px 0;${i ? 'border-top:1px solid #f1f2f4;' : ''}">
              <img src="${this.escapeHtml(it.image)}" alt="" width="44" height="44" style="width:44px;height:44px;border-radius:8px;border:1px solid #eef0f3;object-fit:contain;background:#fff;" />
            </td>`
                : ''
            }
            <td style="padding:11px 0;color:#111827;font-size:14px;${i ? 'border-top:1px solid #f1f2f4;' : ''}">
              ${this.escapeHtml(it.name)}
              <span style="display:inline-block;margin-left:4px;color:#6b7280;font-size:12px;">× ${it.quantity}</span>
            </td>
            <td style="padding:11px 0;text-align:right;color:#111827;font-size:14px;font-weight:700;white-space:nowrap;${i ? 'border-top:1px solid #f1f2f4;' : ''}">${money(
              it.price * it.quantity,
            )}</td>
          </tr>`,
      )
      .join('');

    const totalsRows = [
      order.subtotal != null ? ['Subtotal', money(order.subtotal)] : null,
      order.shippingCost != null
        ? ['Envío', order.shippingCost === 0 ? 'Gratis' : money(order.shippingCost)]
        : null,
    ].filter(Boolean) as string[][];

    const infoRows = [
      order.customerName ? ['Cliente', order.customerName] : null,
      order.deliveryLabel ? ['Entrega', order.deliveryLabel] : null,
      order.carrier ? ['Transportadora', order.carrier] : null,
      order.estimatedTime ? ['Tiempo de entrega', order.estimatedTime] : null,
      order.paymentLabel ? ['Pago', order.paymentLabel] : null,
      order.address ? ['Dirección', order.address] : null,
      order.amountToPay ? ['Pagas al recibir', money(order.amountToPay)] : null,
    ].filter(Boolean) as string[][];

    const body = `
      <p style="margin:0 0 4px;font-size:15px;color:#111827;">Hola${
        firstName ? ' ' + this.escapeHtml(firstName) : ''
      }, ¡recibimos tu pedido! 🎉</p>
      <p style="margin:0 0 20px;font-size:14px;color:#6b7280;line-height:1.6;">
        Ya lo estamos preparando. Te iremos avisando por correo cada vez que cambie de estado.
      </p>

      <!-- Productos -->
      <div style="border:1px solid #eef0f3;border-radius:14px;padding:6px 16px;margin-bottom:16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${itemsHtml}</table>
      </div>

      <!-- Totales -->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin-bottom:6px;">
        ${totalsRows
          .map(
            ([k, v]) =>
              `<tr><td style="padding:4px 0;color:#6b7280;">${k}</td><td style="padding:4px 0;text-align:right;color:#374151;">${v}</td></tr>`,
          )
          .join('')}
      </table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">
        <tr>
          <td style="padding:12px 16px;background:#f9fafb;border-radius:12px;font-size:16px;font-weight:800;color:#111827;">Total</td>
          <td style="padding:12px 16px;background:#f9fafb;border-radius:12px;text-align:right;font-size:18px;font-weight:800;color:${accent};">${money(
            order.total,
          )}</td>
        </tr>
      </table>

      <!-- Datos del pedido -->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;">
        ${infoRows
          .map(
            ([k, v]) =>
              `<tr>
                <td style="padding:5px 0;color:#9ca3af;width:38%;vertical-align:top;">${k}</td>
                <td style="padding:5px 0;color:#374151;line-height:1.5;">${this.escapeHtml(
                  v,
                )}</td>
              </tr>`,
          )
          .join('')}
      </table>

      ${
        confirmUrl
          ? `<p style="margin:18px 0 6px;font-size:14px;color:#111827;font-weight:600;">Confirma tu pedido para que lo preparemos:</p>
             ${this.emailButton(confirmUrl, '✓ Confirmar mi pedido', accent)}`
          : ''
      }
      ${trackUrl ? this.emailButton(trackUrl, 'Ver mi pedido', accent) : ''}
    `;

    const html = this.emailShell({
      accent,
      companyName,
      logo: opts.logo,
      preheader: `Recibimos tu pedido ${order.code} · Total ${money(order.total)}`,
      title: '¡Gracias por tu compra!',
      subtitle: 'Tu pedido fue confirmado',
      badge: `Pedido ${order.code}`,
      body,
      supportEmail: opts.supportEmail,
      supportPhone: opts.supportPhone,
    });

    // Igual que los demás correos de Pegazo: se envía por la cuenta central
    // (Resend/Brevo, no-reply@pegazo.co) con la MARCA de la empresa cliente, y
    // el reply-to al correo del negocio para que las respuestas le lleguen a él.
    const replyTo = opts.replyTo || undefined;
    if (!smtp?.host && this.resendEnabled()) {
      await this.sendViaResend({ to, subject, html, fromName: companyName, replyTo });
      return { ok: true, via: 'resend' };
    }
    if (!smtp?.host && this.brevoEnabled()) {
      await this.sendViaBrevo({ to, subject, html, fromName: companyName, replyTo });
      return { ok: true, via: 'brevo' };
    }
    const resolved = this.resolveTransporter(smtp);
    if (!resolved) {
      throw new Error('No hay correo configurado para la confirmación.');
    }
    const usingOwn = !!smtp?.host;
    const from = usingOwn
      ? resolved.from
      : `"${this.safeName(companyName)}" <${resolved.from}>`;
    await resolved.tx.sendMail({
      from,
      to,
      subject,
      html,
      replyTo: !usingOwn ? replyTo : undefined,
    });
    return { ok: true, via: usingOwn ? 'smtp-empresa' : 'smtp-global' };
  }

  // Acuse: cuando el cliente CONFIRMA su pedido, se le avisa que ya quedó
  // confirmado (para que no lo confirme de nuevo por el otro canal).
  async sendOrderConfirmedAck(opts: {
    to: string;
    companyName: string;
    smtp?: SmtpConfig;
    brandColor?: string | null;
    logo?: string | null;
    customerName?: string | null;
    orderCode: string;
    trackUrl?: string | null;
    replyTo?: string | null;
    supportEmail?: string | null;
    supportPhone?: string | null;
  }): Promise<{ ok: boolean; via: string }> {
    const { to, companyName, smtp } = opts;
    const accent = this.safeColor(opts.brandColor) || '#111827';
    const firstName = (opts.customerName || '').trim().split(/\s+/)[0] || '';
    const subject = `Pedido ${opts.orderCode} confirmado ✅`;

    const body = `
      <p style="margin:0 0 6px;font-size:16px;color:#111827;font-weight:700;">¡Listo${
        firstName ? ' ' + this.escapeHtml(firstName) : ''
      }! Tu pedido quedó confirmado ✅</p>
      <p style="margin:0 0 18px;font-size:14px;color:#6b7280;line-height:1.6;">
        Recibimos tu confirmación del pedido <b>${this.escapeHtml(
          opts.orderCode,
        )}</b>. <b>No necesitas hacer nada más</b> (si te llegó también por
        WhatsApp, puedes ignorarlo). Lo estamos preparando y te contactaremos
        para coordinar la entrega.
      </p>
      ${opts.trackUrl ? this.emailButton(opts.trackUrl, 'Ver mi pedido', accent) : ''}
    `;

    const html = this.emailShell({
      accent,
      companyName,
      logo: opts.logo,
      preheader: `Tu pedido ${opts.orderCode} quedó confirmado`,
      title: '¡Pedido confirmado!',
      subtitle: 'Gracias por confirmar',
      badge: `Pedido ${opts.orderCode}`,
      body,
      supportEmail: opts.supportEmail,
      supportPhone: opts.supportPhone,
    });

    const replyTo = opts.replyTo || undefined;
    if (!smtp?.host && this.resendEnabled()) {
      await this.sendViaResend({ to, subject, html, fromName: companyName, replyTo });
      return { ok: true, via: 'resend' };
    }
    if (!smtp?.host && this.brevoEnabled()) {
      await this.sendViaBrevo({ to, subject, html, fromName: companyName, replyTo });
      return { ok: true, via: 'brevo' };
    }
    const resolved = this.resolveTransporter(smtp);
    if (!resolved) throw new Error('No hay correo configurado para el acuse.');
    const usingOwn = !!smtp?.host;
    const from = usingOwn
      ? resolved.from
      : `"${this.safeName(companyName)}" <${resolved.from}>`;
    await resolved.tx.sendMail({
      from,
      to,
      subject,
      html,
      replyTo: !usingOwn ? replyTo : undefined,
    });
    return { ok: true, via: usingOwn ? 'smtp-empresa' : 'smtp-global' };
  }

  // Correo de restablecimiento para el CLIENTE de la tienda online, con la marca
  // de la empresa dueña del dominio (logo, nombre y color). Diseño email-safe
  // (tablas + estilos en línea) para que se vea bien en todos los clientes.
  async sendCustomerPasswordReset(
    to: string,
    resetUrl: string,
    brand: {
      companyName?: string;
      logo?: string | null;
      accentColor?: string | null;
      customerName?: string | null;
      supportEmail?: string | null;
    } = {},
    smtp?: SmtpConfig,
  ) {
    const company = (brand.companyName || 'Tu tienda').trim();
    const accent = this.safeColor(brand.accentColor) || '#111827';
    const logo = brand.logo || '';
    const name = brand.customerName ? String(brand.customerName).trim() : '';
    const year = new Date().getFullYear();

    const subject = `Restablece tu contraseña · ${company}`;
    const html = `
<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e5e7eb;">
        <!-- Cabecera con marca -->
        <tr><td style="background:${accent};padding:28px 32px;text-align:center;">
          ${
            logo
              ? `<img src="${logo}" alt="${company}" width="120" style="max-width:120px;max-height:56px;object-fit:contain;display:inline-block;">`
              : `<div style="font-size:22px;font-weight:700;color:#ffffff;font-family:Arial,Helvetica,sans-serif;">${company}</div>`
          }
        </td></tr>
        <!-- Cuerpo -->
        <tr><td style="padding:32px;font-family:Arial,Helvetica,sans-serif;color:#111827;">
          <h1 style="margin:0 0 8px;font-size:20px;color:#111827;">Restablece tu contraseña</h1>
          <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#374151;">
            Hola${name ? ' ' + name : ''}, recibimos una solicitud para restablecer la
            contraseña de tu cuenta en <strong>${company}</strong>. Si fuiste tú, crea
            tu nueva contraseña con el botón. El enlace vence en <strong>30 minutos</strong>.
          </p>
          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px auto;">
            <tr><td align="center" style="border-radius:12px;background:${accent};">
              <a href="${resetUrl}" style="display:inline-block;padding:14px 28px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;">
                Crear nueva contraseña
              </a>
            </td></tr>
          </table>
          <p style="margin:0 0 6px;font-size:12px;color:#6b7280;">Si el botón no funciona, copia y pega este enlace:</p>
          <p style="margin:0 0 20px;font-size:12px;word-break:break-all;"><a href="${resetUrl}" style="color:${accent};">${resetUrl}</a></p>
          <p style="margin:0;font-size:12px;color:#9ca3af;line-height:1.6;">
            Si tú no solicitaste este cambio, ignora este correo; tu contraseña seguirá igual.
          </p>
        </td></tr>
        <!-- Pie -->
        <tr><td style="padding:20px 32px;background:#f9fafb;border-top:1px solid #eef0f3;text-align:center;font-family:Arial,Helvetica,sans-serif;">
          <p style="margin:0;font-size:12px;color:#9ca3af;">© ${year} ${company}. Todos los derechos reservados.</p>
          ${
            brand.supportEmail
              ? `<p style="margin:6px 0 0;font-size:12px;color:#9ca3af;">¿Necesitas ayuda? Escríbenos a <a href="mailto:${brand.supportEmail}" style="color:#9ca3af;">${brand.supportEmail}</a></p>`
              : ''
          }
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

    // PRIORIDAD (si la empresa NO puso su propio SMTP): API por HTTP, que
    // funciona en hosts que bloquean SMTP (como Railway). Resend primero.
    if (!smtp?.host && this.resendEnabled()) {
      await this.sendViaResend({
        to,
        subject,
        html,
        fromName: company,
        replyTo: brand.supportEmail || undefined,
      });
      return;
    }
    if (!smtp?.host && this.brevoEnabled()) {
      await this.sendViaBrevo({
        to,
        subject,
        html,
        fromName: company,
        replyTo: brand.supportEmail || undefined,
      });
      return;
    }

    const resolved = this.resolveTransporter(smtp);
    if (!resolved) {
      this.logger.warn(`[SIN CORREO] Enlace para ${to}: ${resetUrl}`);
      return;
    }

    // Nombre visible del remitente = la empresa (si el SMTP no trae fromName).
    const usingOwn = !!smtp?.host;
    const from = usingOwn ? resolved.from : `"${company}" <${resolved.from}>`;

    // Si se envía por la cuenta central (no la propia de la empresa), las
    // respuestas del cliente deben ir al correo de contacto del negocio.
    const replyTo =
      !usingOwn && brand.supportEmail ? brand.supportEmail : undefined;

    await resolved.tx.sendMail({ from, to, subject, html, replyTo });
  }

  // AVISO DE RENOVACIÓN (Pegazo -> dueño del negocio). A diferencia del correo
  // de restablecimiento (que va con la marca del negocio a SU cliente), este va
  // con la marca de Pegazo al dueño, para avisarle que su plan está por vencer
  // o venció, con un botón para renovar por WhatsApp.
  async sendRenewalReminder(
    to: string,
    info: {
      ownerName?: string | null;
      companyName?: string | null;
      paidUntil: Date;
      daysLeft: number; // negativo = ya venció
      price?: number | null; // COP/mes
      whatsappUrl: string;
    },
  ) {
    const accent = '#f97316'; // naranja Pegazo
    const brandName = 'Pegazo';
    const owner = info.ownerName ? String(info.ownerName).trim() : '';
    const negocio = (info.companyName || 'tu negocio').trim();
    const year = new Date().getFullYear();
    const expired = info.daysLeft < 0;

    const fechaTxt = new Date(info.paidUntil).toLocaleDateString('es-CO', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    });
    const precioTxt =
      info.price != null
        ? new Intl.NumberFormat('es-CO', {
            style: 'currency',
            currency: 'COP',
            maximumFractionDigits: 0,
          }).format(Number(info.price))
        : null;

    const subject = expired
      ? `Tu plan de Pegazo venció · renueva para reactivar ${negocio}`
      : info.daysLeft === 0
        ? `Tu plan de Pegazo vence hoy`
        : `Tu plan de Pegazo vence en ${info.daysLeft} ${info.daysLeft === 1 ? 'día' : 'días'}`;

    const titulo = expired
      ? 'Tu plan venció'
      : info.daysLeft === 0
        ? 'Tu plan vence hoy'
        : `Tu plan vence en ${info.daysLeft} ${info.daysLeft === 1 ? 'día' : 'días'}`;

    const cuerpo = expired
      ? `El plan de <strong>${negocio}</strong> venció el <strong>${fechaTxt}</strong> y el acceso puede quedar suspendido. Renueva ahora para reactivar tu negocio sin perder tu información.`
      : `El plan de <strong>${negocio}</strong> vence el <strong>${fechaTxt}</strong>${
          precioTxt ? ` (${precioTxt}/mes)` : ''
        }. Renueva a tiempo para que tu operación no se interrumpa.`;

    const html = `
<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e5e7eb;">
        <tr><td style="background:${accent};padding:26px 32px;text-align:center;">
          <div style="font-size:24px;font-weight:800;color:#ffffff;font-family:Arial,Helvetica,sans-serif;letter-spacing:-0.5px;">${brandName}</div>
        </td></tr>
        <tr><td style="padding:32px;font-family:Arial,Helvetica,sans-serif;color:#111827;">
          <h1 style="margin:0 0 8px;font-size:20px;color:#111827;">${titulo}</h1>
          <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#374151;">
            Hola${owner ? ' ' + owner : ''}, ${cuerpo}
          </p>
          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px auto;">
            <tr><td align="center" style="border-radius:12px;background:#22c55e;">
              <a href="${info.whatsappUrl}" style="display:inline-block;padding:14px 28px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;">
                Renovar por WhatsApp
              </a>
            </td></tr>
          </table>
          <p style="margin:0;font-size:12px;color:#9ca3af;line-height:1.6;">
            Si ya renovaste, ignora este mensaje. ¿Dudas? Responde a este correo y te ayudamos.
          </p>
        </td></tr>
        <tr><td style="padding:20px 32px;background:#f9fafb;border-top:1px solid #eef0f3;text-align:center;font-family:Arial,Helvetica,sans-serif;">
          <p style="margin:0;font-size:12px;color:#9ca3af;">© ${year} ${brandName}. Todo tu negocio en un solo lugar.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

    if (this.resendEnabled()) {
      await this.sendViaResend({ to, subject, html, fromName: brandName });
      return;
    }
    if (this.brevoEnabled()) {
      await this.sendViaBrevo({ to, subject, html, fromName: brandName });
      return;
    }
    this.logger.warn(`[SIN CORREO] Aviso de renovación para ${to} (${negocio}).`);
  }

  // Solo permite colores hex (#rgb / #rrggbb) para no romper el HTML del correo.
  private safeColor(c?: string | null): string | null {
    if (!c) return null;
    const v = String(c).trim();
    return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v) ? v : null;
  }
}
