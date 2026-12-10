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
import { MarcasService } from './marcas.service';
import { PasosService } from './pasos.service';
import { ColeccionesService } from './colecciones.service';
import { CreateMarcaPerfilDto } from './dto/create-marca-perfil.dto';
import { UpdateMarcaPerfilDto } from './dto/update-marca-perfil.dto';
import { CreateProcesoPasoDto } from './dto/create-proceso-paso.dto';
import { UpdateProcesoPasoDto } from './dto/update-proceso-paso.dto';
import { CreateColeccionDto } from './dto/create-coleccion.dto';
import { UpdateColeccionDto } from './dto/update-coleccion.dto';
import { ReordenarDto } from './dto/reordenar.dto';
import { AsignarProductosDto } from './dto/asignar-productos.dto';

// Administración de marcas del marketplace del café. Solo el SUPER_ADMIN de una
// empresa CAFE_MARKETPLACE (el operador de la plataforma). Las marcas se
// identifican por el id de su Local.
@Controller('cafe-mkt')
@UseGuards(JwtAuthGuard, RolesGuard, CafeMarketplaceGuard)
@Roles('SUPER_ADMIN')
export class MarcasController {
  constructor(
    private readonly marcas: MarcasService,
    private readonly pasos: PasosService,
    private readonly colecciones: ColeccionesService,
  ) {}

  // ---------- Perfil de marca ----------

  @Get('marcas')
  findAll(@Req() req) {
    return this.marcas.findAll(req.user);
  }

  @Post('marcas')
  create(@Req() req, @Body() dto: CreateMarcaPerfilDto) {
    return this.marcas.create(req.user, dto);
  }

  @Get('marcas/:localId')
  findOne(@Req() req, @Param('localId', ParseIntPipe) localId: number) {
    return this.marcas.findOne(req.user, localId);
  }

  @Patch('marcas/:localId')
  update(
    @Req() req,
    @Param('localId', ParseIntPipe) localId: number,
    @Body() dto: UpdateMarcaPerfilDto,
  ) {
    return this.marcas.update(req.user, localId, dto);
  }

  @Delete('marcas/:localId')
  remove(@Req() req, @Param('localId', ParseIntPipe) localId: number) {
    return this.marcas.remove(req.user, localId);
  }

  // ---------- Pasos del proceso ----------

  @Get('marcas/:localId/pasos')
  findPasos(@Req() req, @Param('localId', ParseIntPipe) localId: number) {
    return this.pasos.findAll(req.user, localId);
  }

  @Post('marcas/:localId/pasos')
  createPaso(
    @Req() req,
    @Param('localId', ParseIntPipe) localId: number,
    @Body() dto: CreateProcesoPasoDto,
  ) {
    return this.pasos.create(req.user, localId, dto);
  }

  @Put('marcas/:localId/pasos/orden')
  reordenarPasos(
    @Req() req,
    @Param('localId', ParseIntPipe) localId: number,
    @Body() dto: ReordenarDto,
  ) {
    return this.pasos.reordenar(req.user, localId, dto.ids);
  }

  @Patch('pasos/:id')
  updatePaso(
    @Req() req,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateProcesoPasoDto,
  ) {
    return this.pasos.update(req.user, id, dto);
  }

  @Delete('pasos/:id')
  removePaso(@Req() req, @Param('id', ParseIntPipe) id: number) {
    return this.pasos.remove(req.user, id);
  }

  // ---------- Colecciones ----------

  @Get('marcas/:localId/colecciones')
  findColecciones(@Req() req, @Param('localId', ParseIntPipe) localId: number) {
    return this.colecciones.findAll(req.user, localId);
  }

  @Post('marcas/:localId/colecciones')
  createColeccion(
    @Req() req,
    @Param('localId', ParseIntPipe) localId: number,
    @Body() dto: CreateColeccionDto,
  ) {
    return this.colecciones.create(req.user, localId, dto);
  }

  @Patch('colecciones/:id')
  updateColeccion(
    @Req() req,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateColeccionDto,
  ) {
    return this.colecciones.update(req.user, id, dto);
  }

  @Delete('colecciones/:id')
  removeColeccion(@Req() req, @Param('id', ParseIntPipe) id: number) {
    return this.colecciones.remove(req.user, id);
  }

  @Put('colecciones/:id/productos')
  asignarProductos(
    @Req() req,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AsignarProductosDto,
  ) {
    return this.colecciones.asignarProductos(req.user, id, dto.inventoryIds);
  }
}
