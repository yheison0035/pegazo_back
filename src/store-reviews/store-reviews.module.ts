import { Module } from '@nestjs/common';
import { StoreReviewsService } from './store-reviews.service';
import { StoreReviewsController } from './store-reviews.controller';
import { PrismaService } from '@/prisma.service';
import { CloudinaryModule } from '@/cloudinary/cloudinary.module';

@Module({
  imports: [CloudinaryModule],
  controllers: [StoreReviewsController],
  providers: [StoreReviewsService, PrismaService],
  exports: [StoreReviewsService],
})
export class StoreReviewsModule {}
