import { Module } from '@nestjs/common';
import { PlatformLeadsService } from './platform-leads.service';
import { PlatformLeadsController } from './platform-leads.controller';
import { PlatformLeadsWebhookController } from './platform-leads-webhook.controller';
import { WhatsappBotService } from './whatsapp-bot.service';
import { PrismaService } from '@/prisma.service';

@Module({
  controllers: [PlatformLeadsController, PlatformLeadsWebhookController],
  providers: [PlatformLeadsService, WhatsappBotService, PrismaService],
  exports: [PlatformLeadsService],
})
export class PlatformLeadsModule {}
