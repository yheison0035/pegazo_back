import { Module } from '@nestjs/common';
import { AppointmentsService } from './appointments.service';
import { AppointmentsController } from './appointments.controller';
import { PrismaService } from '@/prisma.service';
import { PlanLimitsModule } from '@/common/plan-limits.module';
import { MailService } from '@/mail/mail.service';
import { WhatsappService } from '@/mail/whatsapp.service';

@Module({
  controllers: [AppointmentsController],
  providers: [AppointmentsService, PrismaService, MailService, WhatsappService],
  imports: [PlanLimitsModule],
})
export class AppointmentsModule {}
