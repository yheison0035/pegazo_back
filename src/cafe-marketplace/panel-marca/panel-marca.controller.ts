import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { CafeMarketplaceGuard } from '../common/cafe-marketplace.guard';
import { ROL_MARCA_ALIADA } from '../common/roles-marca.util';
import { PanelMarcaService } from './panel-marca.service';
import { DisponibilidadDto } from './dto/disponibilidad.dto';

// Panel básico de la marca (Fase 1): leer su perfil y marcar disponibilidad de
// sus productos. La cola de despacho (OPERADOR_MARCA) llega en la Fase 2.
@Controller('cafe-mkt/marca')
@UseGuards(JwtAuthGuard, RolesGuard, CafeMarketplaceGuard)
@Roles(ROL_MARCA_ALIADA)
export class PanelMarcaController {
  constructor(private readonly panel: PanelMarcaService) {}

  @Get('perfil')
  perfil(@Req() req) {
    return this.panel.perfil(req.user);
  }

  @Get('productos')
  productos(@Req() req) {
    return this.panel.productos(req.user);
  }

  @Patch('productos/:inventoryId/disponibilidad')
  disponibilidad(
    @Req() req,
    @Param('inventoryId', ParseIntPipe) inventoryId: number,
    @Body() dto: DisponibilidadDto,
  ) {
    return this.panel.marcarDisponibilidad(
      req.user,
      inventoryId,
      dto.disponible,
    );
  }
}
