import { Module } from '@nestjs/common';
import { StoreReviewsService } from './store-reviews.service';
import { StoreReviewsController } from './store-reviews.controller';
import { PrismaService } from '@/prisma.service';
import { CloudinaryModule } from '@/cloudinary/cloudinary.module';
import { NotificationsModule } from '@/notifications/notifications.module';

@Module({
  imports: [CloudinaryModule, NotificationsModule],
  controllers: [StoreReviewsController],
  providers: [StoreReviewsService, PrismaService],
  exports: [StoreReviewsService],
})
export class StoreReviewsModule {}
