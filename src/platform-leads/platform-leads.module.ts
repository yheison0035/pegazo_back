import { Module } from '@nestjs/common';
import { PlatformLeadsService } from './platform-leads.service';
import { PlatformLeadsController } from './platform-leads.controller';
import { PlatformLeadsWebhookController } from './platform-leads-webhook.controller';
import { WhatsappBotService } from './whatsapp-bot.service';
import { PlatformLeadsReminderService } from './platform-leads-reminder.service';
import { MailService } from '@/mail/mail.service';
import { PrismaService } from '@/prisma.service';
import { AuthModule } from '@/auth/auth.module';

@Module({
  // AuthModule aporta AuthService: el bot crea la cuenta del cliente con el
  // MISMO camino de aprovisionamiento que el register web (selfRegistered).
  imports: [AuthModule],
  controllers: [PlatformLeadsController, PlatformLeadsWebhookController],
  providers: [
    PlatformLeadsService,
    PlatformLeadsReminderService,
    WhatsappBotService,
    MailService,
    PrismaService,
  ],
  exports: [PlatformLeadsService],
})
export class PlatformLeadsModule {}
