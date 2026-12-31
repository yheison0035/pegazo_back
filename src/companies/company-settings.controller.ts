import {
  Body,
  Controller,
  Get,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CompaniesService } from './companies.service';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';

// Configuración self-service de la propia empresa (para el dueño/admin), aparte
// del controlador de plataforma que solo usa el SUPER_PLATFORM_ADMIN.
@Controller('company')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CompanySettingsController {
  constructor(private readonly service: CompaniesService) {}

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get('settings')
  getSettings(@Req() req, @Query('localId') localId?: string) {
    return this.service.getOwnSettings(req.user, localId);
  }

  // Facturación del dueño: estado de la suscripción + meses/pagos realizados.
  @Roles('SUPER_ADMIN')
  @Get('subscription')
  getSubscription(@Req() req) {
    return this.service.getOwnSubscription(req.user);
  }

  // Página pública de citas (/booking/:slug): leer y editar su diseño (skin,
  // marca, portada). La categorización de servicios la gestiona la plataforma.
  // Diseño de la página pública de citas: SOLO el dueño. Es la única parte
  // compartida entre sedes, así que un administrador de sede no la edita.
  @Roles('SUPER_ADMIN')
  @Get('booking-config')
  getBookingConfig(@Req() req) {
    return this.service.getBookingPageConfig(req.user);
  }

  @Roles('SUPER_ADMIN')
  @Patch('booking-config')
  updateBookingConfig(@Body() dto: any, @Req() req) {
    return this.service.updateBookingPageConfig(req.user, dto);
  }

  // Diseño de la etiqueta de producto (código de barras). Compartido por toda
  // la empresa, así que lo gestiona el dueño o el administrador.
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get('label-config')
  getLabelConfig(@Req() req) {
    return this.service.getLabelConfig(req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('label-config')
  updateLabelConfig(@Body() dto: any, @Req() req) {
    return this.service.updateLabelConfig(req.user, dto);
  }

  // Sin @Roles: cualquier usuario autenticado (incluida la caja/cajero) puede
  // leer la config fiscal mínima que el POS necesita para calcular el IVA.
  @Get('fiscal-config')
  getFiscalConfig(@Req() req) {
    return this.service.getFiscalConfig(req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('loyalty')
  updateLoyalty(
    @Body()
    dto: {
      loyaltyEnabled?: boolean;
      loyaltyStampsRequired?: number;
      loyaltyReward?: string;
    },
    @Req() req,
  ) {
    return this.service.updateLoyalty(req.user, dto);
  }

  // Recordatorios de crédito (fiado) por correo al cliente.
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('credit-reminders')
  updateCreditReminders(
    @Body()
    dto: { creditRemindersEnabled?: boolean; creditReminderDaysBefore?: number },
    @Req() req,
  ) {
    return this.service.updateCreditReminders(req.user, dto);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post('loyalty/sync')
  syncLoyalty(@Req() req) {
    return this.service.syncLoyaltyFromSales(req.user);
  }

  // Notificaciones (recordatorios/confirmaciones) POR LOCAL: leer y editar la
  // config de una sede. El dueño elige la sede (localId); el admin, la suya.
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get('notifications')
  getNotifications(@Req() req, @Query('localId') localId?: string) {
    return this.service.getNotifySettings(req.user, localId);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('notifications')
  updateNotifications(
    @Body() dto: { localId?: number | string; config?: any },
    @Req() req,
  ) {
    return this.service.updateNotifySettings(req.user, dto?.localId, dto?.config);
  }

  // Apariencia por local: el admin la cambia en su sede; el dueño en la que
  // elija (localId). Sin localId, el dueño cambia el valor por defecto (empresa).
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('theme')
  updateTheme(
    @Body('theme') theme: string,
    @Body('localId') localId: number,
    @Req() req,
  ) {
    return this.service.updateCrmTheme(req.user, theme, localId);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('font')
  updateFont(
    @Body('font') font: string,
    @Body('localId') localId: number,
    @Req() req,
  ) {
    return this.service.updateCrmFont(req.user, font, localId);
  }

  // Correo propio del negocio (SMTP) para enviar sus correos.
  @Roles('SUPER_ADMIN')
  @Patch('mail')
  updateMail(@Body() dto: any, @Req() req) {
    return this.service.updateMailConfig(req.user, dto);
  }

  @Roles('SUPER_ADMIN')
  @Post('mail/test')
  testMail(@Body('to') to: string, @Req() req) {
    return this.service.sendMailTest(req.user, to);
  }

  // Pasarela de pagos propia de la tienda (Wompi por empresa).
  // Métodos de pago aceptados en la tienda online (COD/ONLINE/ADDI).
  @Roles('SUPER_ADMIN')
  @Get('store-payments')
  getStorePayments(@Req() req) {
    return this.service.getStorePayments(req.user);
  }

  @Roles('SUPER_ADMIN')
  @Patch('store-payments')
  updateStorePayments(@Body() dto: any, @Req() req) {
    return this.service.updateStorePayments(req.user, dto);
  }

  // Envíos de la tienda online (métodos y tarifas).
  @Roles('SUPER_ADMIN')
  @Get('store-shipping')
  getStoreShipping(@Req() req) {
    return this.service.getStoreShipping(req.user);
  }

  @Roles('SUPER_ADMIN')
  @Patch('store-shipping')
  updateStoreShipping(@Body() dto: any, @Req() req) {
    return this.service.updateStoreShipping(req.user, dto);
  }

  @Roles('SUPER_ADMIN')
  @Get('wompi')
  getWompi(@Req() req) {
    return this.service.getWompiConfig(req.user);
  }

  @Roles('SUPER_ADMIN')
  @Patch('wompi')
  updateWompi(@Body() dto: any, @Req() req) {
    return this.service.updateWompiConfig(req.user, dto);
  }

  // WhatsApp Business de la empresa para confirmar pedidos de la tienda online.
  @Roles('SUPER_ADMIN')
  @Get('whatsapp-orders')
  getWhatsappOrders(@Req() req) {
    return this.service.getWhatsappConfig(req.user);
  }

  @Roles('SUPER_ADMIN')
  @Patch('whatsapp-orders')
  updateWhatsappOrders(@Body() dto: any, @Req() req) {
    return this.service.updateWhatsappConfig(req.user, dto);
  }

  @Roles('SUPER_ADMIN')
  @Patch('cash-policy')
  updateCashPolicy(@Body('requireCashOpen') requireCashOpen: boolean, @Req() req) {
    return this.service.updateCashPolicy(req.user, requireCashOpen);
  }

  // Base contable de los reportes (CASH | ACCRUAL). Lo elige el dueño.
  @Roles('SUPER_ADMIN')
  @Patch('accounting-basis')
  updateAccountingBasis(@Body('basis') basis: string, @Req() req) {
    return this.service.updateAccountingBasis(req.user, basis);
  }

  // Cierre de periodo: fija/reabre la fecha de cierre de libros.
  @Roles('SUPER_ADMIN')
  @Patch('books-close')
  updateBooksClose(@Body('date') date: string | null, @Req() req) {
    return this.service.updateBooksClose(req.user, date);
  }

  // Interruptor de la sección Contabilidad (activos, etc.). Lo activa el dueño.
  @Roles('SUPER_ADMIN')
  @Patch('accounting-enabled')
  updateAccountingEnabled(
    @Body('enabled') enabled: boolean,
    @Req() req,
  ) {
    return this.service.updateAccountingEnabled(req.user, enabled);
  }

  @Roles('SUPER_ADMIN')
  @Patch('fiscal')
  updateFiscal(@Body() dto: any, @Req() req) {
    return this.service.updateFiscal(req.user, dto);
  }

  @Roles('SUPER_ADMIN')
  @Patch('terminology')
  updateTerminology(@Body() dto: any, @Req() req) {
    return this.service.updateTerminology(req.user, dto);
  }

  @Roles('SUPER_ADMIN')
  @Patch('profile')
  updateProfile(
    @Body()
    dto: { name?: string; logo?: string; phone?: string; email?: string },
    @Req() req,
  ) {
    return this.service.updateProfile(req.user, dto);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('hours')
  updateHours(
    @Body()
    dto: {
      openHour?: number;
      closeHour?: number;
      localId?: number;
      weekHours?: Record<
        string,
        { open?: number; close?: number; closed?: boolean }
      >;
      dateOverrides?: Record<
        string,
        { open?: number; close?: number; closed?: boolean }
      >;
      // Hace que la sede vuelva a usar el horario GENERAL (borra el suyo propio).
      resetWeekHours?: boolean;
    },
    @Req() req,
  ) {
    return this.service.updateHours(req.user, dto);
  }
}
