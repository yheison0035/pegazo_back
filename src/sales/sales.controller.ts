import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  ParseIntPipe,
  UseGuards,
  Req,
  Put,
  Patch,
  Query,
} from '@nestjs/common';
import { SalesService } from './sales.service';
import { CreateSaleDto } from './dto/create-sale.dto';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { UpdateSaleDto } from './dto/update-sale.dto';
import { Public } from '@/auth/decorators/public.decorator';
import { DailySalesReportDto } from './dto/reports/daily/daily-sales-report.dto';
import { RangeSalesReportDto } from './dto/reports/range/range-sales-report.dto';
import { CreateSalePaymentDto } from './dto/create-sale-payment.dto';
import { CreditRemindersService } from './credit-reminders.service';

@Controller('sales')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SalesController {
  constructor(
    private readonly salesService: SalesService,
    private readonly creditReminders: CreditRemindersService,
  ) {}

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA', 'VENTAS')
  @Get()
  findAll(@Req() req, @Query() query) {
    return this.salesService.findAllPaginated(req.user, query);
  }

  // Clientes por reactivar (sin volver hace 10-15 días por defecto). Debe ir
  // antes de :id para no interpretarse como un id.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR')
  @Get('inactive-customers')
  inactiveCustomers(@Req() req, @Query() query) {
    const minDays = Number(query.minDays) || 20;
    const maxDays = query.maxDays ? Number(query.maxDays) : undefined;
    return this.salesService.getInactiveCustomers(req.user, minDays, maxDays);
  }

  // Marca que ya se le escribió al cliente para reactivarlo.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR')
  @Patch('inactive-customers/:id/contacted')
  markContacted(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.salesService.markWinbackContacted(id, req.user);
  }

  // ---- PEDIDOS (ventas de la tienda online). Van antes de :id ----
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'VENTAS', 'CAJA')
  @Get('orders/list')
  findOrders(@Req() req, @Query() query) {
    return this.salesService.findOrders(req.user, query);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'VENTAS', 'CAJA')
  @Get('orders/:id')
  findOrderOne(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.salesService.findOrderOne(id, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'VENTAS', 'CAJA')
  @Patch('orders/:id/fulfillment')
  updateOrderFulfillment(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: any,
    @Req() req,
  ) {
    return this.salesService.updateOrderFulfillment(id, req.user, dto);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'VENTAS', 'CAJA')
  @Patch('orders/:id/cancel')
  cancelOrder(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.salesService.cancelOrder(id, req.user);
  }

  // Envía la factura de una venta por correo (PDF adjunto) al correo indicado.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'VENTAS', 'CAJA')
  @Post(':id/send-invoice')
  sendSaleInvoice(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: { to?: string },
    @Req() req,
  ) {
    return this.salesService.sendSaleInvoiceEmail(req.user, id, dto?.to || '');
  }

  // ---- CARTERA / FIADO (antes de :id) ----
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA')
  @Get('receivables/list')
  receivables(@Req() req, @Query() query) {
    return this.salesService.getReceivables(req.user, query);
  }

  // Historial de todos los créditos (activos + pagados).
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA')
  @Get('credits/history')
  creditsHistory(@Req() req, @Query() query) {
    return this.salesService.getCreditsHistory(req.user, query);
  }

  // Historial de abonos (movimientos de cartera).
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA')
  @Get('payments/history')
  paymentsHistory(@Req() req, @Query() query) {
    return this.salesService.getPaymentsHistory(req.user, query);
  }

  // "Recordar ahora": envía al cliente el recordatorio de pago del crédito al
  // instante (independiente del envío automático diario).
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA')
  @Post(':id/credit-reminder')
  sendCreditReminder(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.creditReminders.sendNow(id, req.user);
  }

  // ---- PLANES SEPARE (apartados). Antes de :id ----
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA')
  @Get('layaway/list')
  listLayaways(@Req() req, @Query() query) {
    return this.salesService.listLayaways(req.user, query);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA', 'VENTAS')
  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.salesService.findOne(id, req.user);
  }

  // Abonos (pagos parciales) de una venta a crédito.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA')
  @Get(':id/payments')
  getPayments(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.salesService.getPayments(id, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA')
  @Post(':id/payments')
  addPayment(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateSalePaymentDto,
    @Req() req,
  ) {
    return this.salesService.addPayment(id, dto, req.user);
  }

  // Plan separe: entregar (descuenta stock y mueve a Ventas realizadas).
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA')
  @Post(':id/complete-layaway')
  completeLayaway(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: any,
    @Req() req,
  ) {
    return this.salesService.completeLayaway(id, req.user, dto || {});
  }

  // Plan separe: editar productos (no toca stock; recomputa totales).
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA')
  @Put(':id/layaway-items')
  updateLayawayItems(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: any,
    @Req() req,
  ) {
    return this.salesService.updateLayawayItems(id, dto, req.user);
  }

  // Plan separe: anular (no descuenta stock; los abonos quedan en caja).
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post(':id/cancel-layaway')
  cancelLayaway(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.salesService.cancelLayaway(id, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR', 'CAJA', 'VENTAS')
  @Post()
  create(@Body() dto: CreateSaleDto, @Req() req) {
    return this.salesService.create(dto, req.user);
  }

  // El RECEPCIONISTA puede crear ventas (Realizar Factura) pero NO editar las
  // ventas ya realizadas.
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSaleDto,
    @Req() req,
  ) {
    return this.salesService.update(id, dto, req.user);
  }

  // El ADMIN es dueño de SU sede: puede eliminar ventas de su local (el servicio
  // valida el aislamiento por local). El dueño elimina en cualquier sede.
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.salesService.remove(id, req.user);
  }

  @Get('verify/:code')
  @Public()
  async verify(@Param('code') code: string) {
    return this.salesService.verifySale(code);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR')
  @Post('reports/daily')
  dailyReport(@Body() dto: DailySalesReportDto, @Req() req) {
    return this.salesService.dailySalesReport(dto, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR')
  @Post('reports/range')
  rangeReport(@Body() dto: RangeSalesReportDto, @Req() req) {
    return this.salesService.rangeSalesReport(dto, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR')
  @Post('reports/range/general')
  rangeGeneralReport(@Body() dto: any, @Req() req) {
    return this.salesService.rangeSalesGeneralReport(dto, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR')
  @Post('reports/service-performance')
  servicePerformanceReport(@Body() dto: any, @Req() req) {
    return this.salesService.servicePerformanceReport(dto, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'ASESOR')
  @Post('reports/service-performance/day')
  servicePerformanceDay(@Body() dto: any, @Req() req) {
    return this.salesService.servicePerformanceDay(dto, req.user);
  }
}
