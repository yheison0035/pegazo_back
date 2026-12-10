import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaService } from '@/prisma.service';
import { CafeMarketplaceController } from './cafe-marketplace.controller';
import { CafeMarketplaceGuard } from './common/cafe-marketplace.guard';
import { RolesMarcaInterceptor } from './common/roles-marca.interceptor';
import { MarcasController } from './marcas/marcas.controller';
import { MarcasService } from './marcas/marcas.service';
import { PasosService } from './marcas/pasos.service';
import { ColeccionesService } from './marcas/colecciones.service';
import { CaficultoresController } from './caficultores/caficultores.controller';
import { CaficultoresService } from './caficultores/caficultores.service';
import { ProductosCafeController } from './productos-cafe/productos-cafe.controller';
import { ProductosCafeService } from './productos-cafe/productos-cafe.service';
import { PanelMarcaController } from './panel-marca/panel-marca.controller';
import { PanelMarcaService } from './panel-marca/panel-marca.service';

// Marketplace del café ("De la Finca a tu Taza"), tipo CAFE_MARKETPLACE.
// Todo el módulo responde solo para empresas de ese tipo (CafeMarketplaceGuard).
// El RolesMarcaInterceptor es global, pero solo actúa sobre los roles de marca:
// para los roles de los demás tipos de negocio no hace nada.
@Module({
  controllers: [
    CafeMarketplaceController,
    MarcasController,
    CaficultoresController,
    ProductosCafeController,
    PanelMarcaController,
  ],
  providers: [
    PrismaService,
    CafeMarketplaceGuard,
    MarcasService,
    PasosService,
    ColeccionesService,
    CaficultoresService,
    ProductosCafeService,
    PanelMarcaService,
    { provide: APP_INTERCEPTOR, useClass: RolesMarcaInterceptor },
  ],
})
export class CafeMarketplaceModule {}
