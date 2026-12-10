import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { CafeMarketplaceGuard } from '../common/cafe-marketplace.guard';
import { ProductosCafeService } from './productos-cafe.service';
import { UpsertProductoCafeDto } from './dto/upsert-producto-cafe.dto';
import { AsignarCaficultoresDto } from './dto/asignar-caficultores.dto';

// Datos de café de un producto (id de Inventory). Solo el SUPER_ADMIN del
// marketplace; es también quien aprueba o rechaza el producto.
@Controller('cafe-mkt/productos')
@UseGuards(JwtAuthGuard, RolesGuard, CafeMarketplaceGuard)
@Roles('SUPER_ADMIN')
export class ProductosCafeController {
  constructor(private readonly productos: ProductosCafeService) {}

  @Get(':inventoryId')
  findOne(@Req() req, @Param('inventoryId', ParseIntPipe) inventoryId: number) {
    return this.productos.findOne(req.user, inventoryId);
  }

  @Put(':inventoryId')
  upsert(
    @Req() req,
    @Param('inventoryId', ParseIntPipe) inventoryId: number,
    @Body() dto: UpsertProductoCafeDto,
  ) {
    return this.productos.upsert(req.user, inventoryId, dto);
  }

  @Put(':inventoryId/caficultores')
  asignarCaficultores(
    @Req() req,
    @Param('inventoryId', ParseIntPipe) inventoryId: number,
    @Body() dto: AsignarCaficultoresDto,
  ) {
    return this.productos.asignarCaficultores(
      req.user,
      inventoryId,
      dto.caficultorIds,
    );
  }
}
