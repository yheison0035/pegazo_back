import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { PlatformLeadsService } from './platform-leads.service';
import {
  ReplyPlatformLeadDto,
  SimulatePlatformLeadDto,
  UpdatePlatformLeadDto,
} from './dto/platform-leads.dto';

// Embudo comercial de Pegazo. Solo la plataforma. El webhook de WhatsApp
// (público) se agrega en la fase de transporte.
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_PLATFORM_ADMIN')
@Controller('platform-leads')
export class PlatformLeadsController {
  constructor(private readonly service: PlatformLeadsService) {}

  @Get()
  list(
    @Query()
    query: {
      status?: string;
      vertical?: string;
      escalated?: string;
      archived?: string;
      q?: string;
      page?: string;
      pageSize?: string;
    },
  ) {
    return this.service.list(query);
  }

  @Get(':id')
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.service.getOne(id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePlatformLeadDto,
  ) {
    return this.service.updateStatus(id, dto);
  }

  // Respuesta manual de una persona al cliente (toma la conversación).
  @Post(':id/reply')
  reply(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReplyPlatformLeadDto,
  ) {
    return this.service.replyManual(id, dto.text);
  }

  // Archivar / desarchivar (se guarda pero se oculta del listado activo).
  @Post(':id/archive')
  archive(@Param('id', ParseIntPipe) id: number) {
    return this.service.setArchived(id, true);
  }

  @Post(':id/unarchive')
  unarchive(@Param('id', ParseIntPipe) id: number) {
    return this.service.setArchived(id, false);
  }

  // Eliminar definitivamente el prospecto y su conversación.
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.service.remove(id);
  }

  // Prueba el bot end-to-end sin WhatsApp (lo usa el panel).
  @Post('simulate')
  simulate(@Body() dto: SimulatePlatformLeadDto) {
    return this.service.simulate(dto);
  }
}
