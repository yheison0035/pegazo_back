import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { FinancingService } from './financing.service';
import { RegisterDisbursementDto } from './dto/financing.dto';

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('financing')
export class FinancingController {
  constructor(private readonly service: FinancingService) {}

  // Desembolsos pendientes (ventas financiadas sin girar aún).
  @Roles('SUPER_ADMIN', 'ADMIN', 'COORDINADOR', 'CAJA')
  @Get('disbursements/pending')
  pending(@Req() req) {
    return this.service.listPending(req.user);
  }

  // Historial de desembolsos registrados.
  @Roles('SUPER_ADMIN', 'ADMIN', 'COORDINADOR', 'CAJA')
  @Get('disbursements/history')
  history(@Req() req, @Query() query: any) {
    return this.service.listHistory(req.user, query);
  }

  // Registrar el desembolso de una venta (el dueño/caja marca que ya le giraron).
  @Roles('SUPER_ADMIN', 'ADMIN', 'COORDINADOR', 'CAJA')
  @Post('disbursements/:saleId')
  register(
    @Req() req,
    @Param('saleId', ParseIntPipe) saleId: number,
    @Body() dto: RegisterDisbursementDto,
  ) {
    return this.service.registerDisbursement(req.user, saleId, dto);
  }
}
