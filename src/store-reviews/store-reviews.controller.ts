import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { StoreReviewsService } from './store-reviews.service';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { ReplyReviewDto, SetReviewStatusDto } from './dto/moderate-review.dto';

// Moderación de reseñas de la tienda online (panel del dueño).
@Controller('store-reviews')
@UseGuards(JwtAuthGuard, RolesGuard)
export class StoreReviewsController {
  constructor(private readonly service: StoreReviewsService) {}

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get('summary')
  summary(@Req() req) {
    return this.service.summaryForCrm(req.user);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get()
  list(@Req() req, @Query() query) {
    return this.service.listForCrm(req.user, query);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch(':id/status')
  setStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetReviewStatusDto,
    @Req() req,
  ) {
    return this.service.setStatus(req.user, id, dto.status);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Patch(':id/reply')
  reply(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReplyReviewDto,
    @Req() req,
  ) {
    return this.service.reply(req.user, id, dto.reply);
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @Req() req) {
    return this.service.remove(req.user, id);
  }
}
