import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { CafeMarketplaceGuard } from './common/cafe-marketplace.guard';
import {
  ROL_MARCA_ALIADA,
  ROL_OPERADOR_MARCA,
} from './common/roles-marca.util';

// Endpoints generales del módulo.
@Controller('cafe-mkt')
@UseGuards(JwtAuthGuard, RolesGuard, CafeMarketplaceGuard)
@Roles('SUPER_ADMIN')
export class CafeMarketplaceController {
  // Roles asignables a los usuarios de las marcas (el select genérico
  // /enums/roles no los incluye para no mostrarlos en los demás tipos).
  @Get('roles')
  roles() {
    return {
      success: true,
      data: [
        { id: ROL_MARCA_ALIADA, name: 'Marca aliada' },
        { id: ROL_OPERADOR_MARCA, name: 'Operador de marca' },
      ],
    };
  }
}
