import { Module } from '@nestjs/common';
import { BankService } from './bank.service';
import { BankController } from './bank.controller';
import { BankHealthRemindersService } from './bank-health-reminders.service';
import { PrismaService } from '@/prisma.service';
import { MailService } from '@/mail/mail.service';

@Module({
  controllers: [BankController],
  providers: [BankService, PrismaService, MailService, BankHealthRemindersService],
})
export class BankModule {}
