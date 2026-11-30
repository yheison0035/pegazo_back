import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { PlatformSettingsService } from './platform-settings.service';
import { UpdatePlatformSettingsDto } from './dto/update-platform-settings.dto';

@Controller('platform-settings')
export class PlatformSettingsController {
  constructor(private readonly service: PlatformSettingsService) {}

  // PÚBLICO: la landing (pegazo.co) lo lee sin sesión para el botón de cotizar.
  // Solo expone datos no sensibles (el teléfono).
  @Get('public')
  getPublic() {
    return this.service.getPublic();
  }

  // Config completa: solo la plataforma.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('SUPER_PLATFORM_ADMIN')
  @Get('settings')
  get() {
    return this.service.get();
  }

  // Editar la config: solo la plataforma.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('SUPER_PLATFORM_ADMIN')
  @Put('settings')
  update(@Body() dto: UpdatePlatformSettingsDto) {
    return this.service.update(dto);
  }
}
