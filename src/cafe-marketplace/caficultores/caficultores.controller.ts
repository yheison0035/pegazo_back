import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { CafeMarketplaceGuard } from '../common/cafe-marketplace.guard';
import { ReordenarDto } from '../marcas/dto/reordenar.dto';
import { CaficultoresService } from './caficultores.service';
import { CreateCaficultorDto } from './dto/create-caficultor.dto';
import { UpdateCaficultorDto } from './dto/update-caficultor.dto';

// Caficultores aliados de cada marca. Solo el SUPER_ADMIN del marketplace.
@Controller('cafe-mkt')
@UseGuards(JwtAuthGuard, RolesGuard, CafeMarketplaceGuard)
@Roles('SUPER_ADMIN')
export class CaficultoresController {
  constructor(private readonly caficultores: CaficultoresService) {}

  @Get('marcas/:localId/caficultores')
  findAll(@Req() req, @Param('localId', ParseIntPipe) localId: number) {
    return this.caficultores.findAll(req.user, localId);
  }

  @Post('marcas/:localId/caficultores')
  create(
    @Req() req,
    @Param('localId', ParseIntPipe) localId: number,
    @Body() dto: CreateCaficultorDto,
  ) {
    return this.caficultores.create(req.user, localId, dto);
  }

  @Put('marcas/:localId/caficultores/orden')
  reordenar(
    @Req() req,
    @Param('localId', ParseIntPipe) localId: number,
    @Body() dto: ReordenarDto,
  ) {
    return this.caficultores.reordenar(req.user, localId, dto.ids);
  }

  @Patch('caficultores/:id')
  update(
    @Req() req,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCaficultorDto,
  ) {
    return this.caficultores.update(req.user, id, dto);
  }

  @Delete('caficultores/:id')
  remove(@Req() req, @Param('id', ParseIntPipe) id: number) {
    return this.caficultores.remove(req.user, id);
  }
}
