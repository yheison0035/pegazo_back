import {
  Controller,
  Get,
  Post,
  Body,
  Req,
  UseGuards,
  ParseIntPipe,
  Param,
  Put,
  Patch,
  Delete,
  Query,
} from '@nestjs/common';
import { AppointmentsService } from './appointments.service';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { PublicBookingDto } from './dto/public-booking.dto';
import { Public } from '@/auth/decorators/public.decorator';
import { Roles } from '@/auth/roles.decorator';

@Controller('appointments')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AppointmentsController {
  constructor(private readonly service: AppointmentsService) {}

  @Get()
  findAll(@Req() req, @Query() query) {
    return this.service.findAllPaginated(req.user, query);
  }

  @Public()
  @Get('availability')
  getAvailability(@Query() query) {
    return this.service.getAvailability(query);
  }

  // Config pública de la página de citas por slug (marca + skin del diseño).
  @Public()
  @Get('booking-config/:slug')
  getBookingConfig(@Param('slug') slug: string) {
    return this.service.getBookingConfig(slug);
  }

  // Reserva de punta a punta desde la página pública (el cliente la crea solo).
  @Public()
  @Post('booking/:slug')
  publicBook(@Param('slug') slug: string, @Body() dto: PublicBookingDto) {
    return this.service.publicBook(slug, dto);
  }

  // Resumen de la cita para la página de confirmación (el cliente abre el enlace
  // del WhatsApp). Público y autorizado solo por el token.
  @Public()
  @Get('confirm/by-token')
  getAppointmentByToken(@Query('t') token: string) {
    return this.service.getAppointmentSummaryByToken(token);
  }

  // El cliente confirma su cita desde el enlace del WhatsApp. Público e idempotente.
  @Public()
  @Post('confirm/by-token')
  confirmAppointmentByToken(@Body('token') token: string) {
    return this.service.confirmAppointmentByToken(token);
  }

  // Agenda de hoy + mañana (modal de inicio y recordatorios). Debe declararse
  // antes de :id para que "agenda" no se interprete como un id.
  @Get('agenda')
  agenda(@Req() req, @Query('localId') localId?: string) {
    return this.service.getAgenda(req.user, { localId });
  }

  // Mis citas por rango: hoy | mañana | semana | mes. Antes de :id.
  @Get('mine')
  mine(@Req() req, @Query('range') range?: string) {
    return this.service.myAppointments(req.user, range);
  }

  // Citas de un mes para la vista de calendario. Antes de :id.
  @Get('month')
  month(@Req() req, @Query() query) {
    return this.service.getMonth(req.user, query);
  }

  // Citas recientes para el aviso por voz del panel (y del profesional, que ve
  // solo las suyas). Antes de :id.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'COORDINADOR', 'BARBERO', 'PROFESIONAL')
  @Get('recent-pending')
  recentPending(@Req() req) {
    return this.service.recentPending(req.user);
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.service.findOne(id, req.user);
  }

  // Barbero/profesional NO agenda ni edita: solo visualiza su agenda. Agendar y
  // editar queda en recepción/admin/dueño.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Post()
  create(@Body() dto: CreateAppointmentDto, @Req() req) {
    return this.service.create(dto, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Put(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateAppointmentDto,
    @Req() req,
  ) {
    return this.service.update(id, dto, req.user);
  }

  // Marca la cita como confirmada (o no) con el cliente. Body: { confirmed }.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'BARBERO', 'PROFESIONAL')
  @Patch(':id/client-confirm')
  clientConfirm(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { confirmed?: boolean },
    @Req() req,
  ) {
    return this.service.setClientConfirmed(id, body?.confirmed !== false, req.user);
  }

  // Confirmar una cita: pasa a CONFIRMADA y le avisa al cliente por correo.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'COORDINADOR')
  @Patch(':id/confirm')
  confirm(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.service.confirmAppointment(id, req.user);
  }

  // Envío MANUAL por WhatsApp al cliente (desde el número central de Pegazo):
  // recordatorio o confirmación de ESTA cita. Body: { kind: 'reminder'|'confirm' }.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'COORDINADOR')
  @Post(':id/send-whatsapp')
  sendWhatsapp(
    @Param('id', ParseIntPipe) id: number,
    @Body('kind') kind: 'reminder' | 'confirm',
    @Req() req,
  ) {
    return this.service.sendAppointmentWhatsappNow(id, kind, req.user);
  }

  // Cambio rápido de estado (confirmar, cancelar, no asistió…) desde el
  // calendario, sin abrir el editor. Body: { status }.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'COORDINADOR')
  @Patch(':id/status')
  setStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body('status') status: string,
    @Req() req,
  ) {
    return this.service.setAppointmentStatus(id, status, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.service.remove(id, req.user);
  }
}
