import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  ParseIntPipe,
  Req,
  UseGuards,
  Put,
  Patch,
  Query,
} from '@nestjs/common';
import { CategoriesService } from './categories.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';

@Controller('categories')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  // ADMIN / COORDINADOR / SUPER_ADMIN / ASESOR
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'COORDINADOR', 'ASESOR')
  @Get()
  findAll(@Req() req, @Query() query) {
    return this.categoriesService.findAllPaginated(req.user, query);
  }

  // Texto SEO de todas las categorías (gestor de Tienda online → SEO de
  // categorías). Antes de :id para que "seo" no se tome como un id.
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get('seo')
  seoList(@Req() req) {
    return this.categoriesService.seoList(req.user);
  }

  // Guarda SOLO el texto SEO de una categoría.
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch(':id/seo')
  updateSeo(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
    @Req() req,
  ) {
    return this.categoriesService.updateSeo(id, req.user, body);
  }

  // Obtener una categoría
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'COORDINADOR', 'ASESOR')
  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.categoriesService.findOne(id, req.user);
  }

  // Crear categoría
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Post()
  create(@Body() dto: CreateCategoryDto, @Req() req) {
    return this.categoriesService.create(dto, req.user);
  }

  // Actualizar categoría
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Put(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCategoryDto,
    @Req() req,
  ) {
    return this.categoriesService.update(id, dto, req.user);
  }

  // Eliminar categoría (soft delete) — dueño y ADMIN (el servicio valida rol/empresa).
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.categoriesService.remove(id, req.user);
  }
}
