import { Module } from '@nestjs/common';
import { PropertyOwnersService } from './property-owners.service';
import { PropertyOwnersController } from './property-owners.controller';
import { PrismaService } from '@/prisma.service';

@Module({
  controllers: [PropertyOwnersController],
  providers: [PropertyOwnersService, PrismaService],
})
export class PropertyOwnersModule {}
