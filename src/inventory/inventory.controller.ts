import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  ParseIntPipe,
  UseGuards,
  Put,
  Patch,
  Req,
  UseInterceptors,
  UploadedFiles,
  Query,
} from '@nestjs/common';
import { InventoryService } from './inventory.service';
import { CreateInventoryDto } from './dto/create-inventory.dto';
import { UpdateInventoryDto } from './dto/update-inventory.dto';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { FilesInterceptor } from '@nestjs/platform-express';

@Controller('inventory')
@UseGuards(JwtAuthGuard, RolesGuard)
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Roles(
    'SUPER_ADMIN',
    'ADMIN', 'RECEPCIONISTA',
    'COORDINADOR',
    'AUXILIAR',
    'ASESOR',
    'BODEGUERO',
  )
  @Get()
  findAll(@Req() req, @Query() query) {
    return this.inventoryService.findAllPaginated(req.user, query);
  }

  // Productos con stock bajo (para el dashboard/alertas). Antes de :id.
  @Roles(
    'SUPER_ADMIN',
    'ADMIN', 'RECEPCIONISTA',
    'COORDINADOR',
    'AUXILIAR',
    'ASESOR',
    'BODEGUERO',
  )
  @Get('low-stock')
  lowStock(@Req() req, @Query('localId') localId?: string) {
    return this.inventoryService.getLowStock(req.user, { localId });
  }

  // Productos por vencer (droguería / perecederos). Antes de :id.
  @Roles(
    'SUPER_ADMIN',
    'ADMIN', 'RECEPCIONISTA',
    'COORDINADOR',
    'AUXILIAR',
    'ASESOR',
    'BODEGUERO',
  )
  @Get('expiring')
  expiring(@Req() req) {
    return this.inventoryService.getExpiring(req.user);
  }

  // Carta ligera (nombre + disponible) para la pantalla de cocina. Debe ir
  // ANTES de :id para que "menu" no se interprete como un id.
  @Roles('SUPER_ADMIN', 'ADMIN', 'COCINERO')
  @Get('menu')
  menuAvailability(@Req() req) {
    return this.inventoryService.menuAvailability(req.user);
  }

  // Exporta todo el inventario a filas planas (para editar y reimportar). Debe
  // ir ANTES de :id para que "export" no se interprete como un id.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Get('export')
  exportInventory(@Req() req, @Query('localId') localId?: string) {
    return this.inventoryService.exportRows(req.user, { localId });
  }

  // Productos publicados en la tienda online con sus FAQ, para el gestor
  // centralizado de "Preguntas frecuentes" (Tienda online → FAQ). Antes de :id.
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get('ecommerce/faq-products')
  faqProducts(@Req() req) {
    return this.inventoryService.faqProducts(req.user);
  }

  // Guarda SOLO las FAQ de un producto (sin tocar el resto del producto).
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch(':id/ecommerce-faq')
  updateFaq(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { faq?: any[] },
    @Req() req,
  ) {
    return this.inventoryService.updateFaq(id, req.user, body?.faq ?? []);
  }

  @Roles(
    'SUPER_ADMIN',
    'ADMIN', 'RECEPCIONISTA',
    'COORDINADOR',
    'AUXILIAR',
    'ASESOR',
    'BODEGUERO',
  )
  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.inventoryService.findOne(id, req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Post()
  create(@Body() dto: CreateInventoryDto, @Req() req) {
    return this.inventoryService.create(dto, req.user);
  }

  // Carga masiva por Excel: el front envía las filas ya normalizadas.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Post('bulk-import')
  bulkImport(@Body() dto: any, @Req() req) {
    return this.inventoryService.bulkImport(req.user, dto);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Put(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateInventoryDto,
    @Req() req,
  ) {
    return this.inventoryService.update(id, dto, req.user);
  }

  // Reponer rápido stock (solo productos de una sola presentación).
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA', 'BODEGUERO')
  @Patch(':id/restock')
  restock(
    @Param('id', ParseIntPipe) id: number,
    @Body('amount') amount: number,
    @Req() req,
  ) {
    return this.inventoryService.restock(id, amount, req.user);
  }

  // Edición rápida del nombre (doble clic en la tabla de inventario): actualiza
  // SOLO el nombre, sin tocar el resto del producto.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Patch(':id/name')
  rename(
    @Param('id', ParseIntPipe) id: number,
    @Body('name') name: string,
    @Req() req,
  ) {
    return this.inventoryService.renameProduct(id, name, req.user);
  }

  // Edición rápida de la cantidad para la tienda online (columna de la tabla de
  // inventario). Bucket virtual: no toca el stock real. null/'' limpia el campo.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Patch(':id/online-stock')
  setOnlineStock(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
    @Req() req,
  ) {
    // Acepta { onlineStock } (número único) o { variants: [...] } (por color).
    return this.inventoryService.setOnlineStock(id, body, req.user);
  }

  // Conecta (en lote) productos con su carpeta de Google Drive.
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch('drive-folders')
  setDriveFolders(@Body() body: any, @Req() req) {
    return this.inventoryService.setDriveFolders(body, req.user);
  }

  // Edición rápida (doble clic en la tabla): precio físico, precio online,
  // precio anterior, categoría y marca. Solo escribe los campos presentes.
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Patch(':id/quick-edit')
  quickEdit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
    @Req() req,
  ) {
    return this.inventoryService.quickEdit(id, body, req.user);
  }

  // Disponibilidad del menú (restaurante): cocina/admin/dueño encienden o apagan
  // un plato de la carta. Avisa a los meseros cuando queda NO disponible.
  @Roles('SUPER_ADMIN', 'ADMIN', 'COCINERO')
  @Patch(':id/availability')
  setAvailability(
    @Param('id', ParseIntPipe) id: number,
    @Body('available') available: boolean,
    @Req() req,
  ) {
    return this.inventoryService.setAvailability(id, !!available, req.user);
  }

  // El ADMIN elimina en SU sede (el servicio valida el aislamiento por local).
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.inventoryService.remove(id, req.user);
  }

  // Endpoint para sincronizar imágenes de un producto
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Put(':id/images')
  // Hasta 10 archivos (fotos o videos cortos del producto). Límite por archivo
  // de 25 MB para que quepa un video de ~15 MB; solo aplica a este endpoint.
  @UseInterceptors(
    FilesInterceptor('images', 10, {
      limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB
    }),
  )
  syncImages(
    @Param('id', ParseIntPipe) id: number,
    @UploadedFiles() files: Express.Multer.File[],
    @Body('keepImageIds') keepImageIds: string[],
    @Body('order') order: string[],
    @Req() req,
  ) {
    const ids = Array.isArray(keepImageIds)
      ? keepImageIds.map(Number)
      : keepImageIds
        ? [Number(keepImageIds)]
        : [];

    // El orden puede llegar como un solo string si hay un único elemento.
    const orderArr = Array.isArray(order) ? order : order ? [order] : [];

    return this.inventoryService.syncProductImages(
      id,
      files,
      ids,
      orderArr,
      req.user,
    );
  }

  // Sube media (imagen/video) para los BLOQUES DE USO de la tienda online y
  // devuelve las URLs (se guardan luego en ecommerceContent.usage al editar).
  @Roles('SUPER_ADMIN', 'ADMIN', 'RECEPCIONISTA')
  @Post(':id/ecommerce-media')
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB
    }),
  )
  uploadEcommerceMedia(
    @Param('id', ParseIntPipe) id: number,
    @UploadedFiles() files: Express.Multer.File[],
    @Req() req,
  ) {
    return this.inventoryService.uploadEcommerceMedia(id, files, req.user);
  }

  @Roles(
    'SUPER_ADMIN',
    'ADMIN', 'RECEPCIONISTA',
    'COORDINADOR',
    'AUXILIAR',
    'ASESOR',
    'BODEGUERO',
    'VENTAS',
    'MESERO',
    'CAJA',
  )
  @Get('search/:term')
  search(
    @Param('term') term: string,
    @Req() req,
    @Query('localId') localId?: string,
  ) {
    return this.inventoryService.search(term, req.user, localId);
  }
}
