import { Module } from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { PlatformSettingsController } from './platform-settings.controller';
import { PlatformSettingsService } from './platform-settings.service';

@Module({
  controllers: [PlatformSettingsController],
  providers: [PlatformSettingsService, PrismaService],
  exports: [PlatformSettingsService],
})
export class PlatformSettingsModule {}
