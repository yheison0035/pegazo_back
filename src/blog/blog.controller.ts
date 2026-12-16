import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Public } from '@/auth/decorators/public.decorator';
import { JwtAuthGuard } from '@/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@/auth/guards/roles.guard';
import { Roles } from '@/auth/roles.decorator';
import { WebsiteGuard } from '@/common/guards/website.guard';
import { Website } from '@/common/decorators/website.decorator';
import { WebsiteContext } from '@/modules/website/interfaces/website-context.interface';
import { BlogService } from './blog.service';
import { CreateBlogPostDto, UpdateBlogPostDto } from './dto/blog.dto';

@Controller('blog')
export class BlogController {
  constructor(private readonly service: BlogService) {}

  /* ==========================================================
     ADMIN (CRM) — gestionado por el dueño de la empresa.
     ========================================================== */

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get('posts')
  list(@Req() req, @Query() query: any) {
    return this.service.list(req.user, query);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Get('posts/:id')
  getOne(@Req() req, @Param('id', ParseIntPipe) id: number) {
    return this.service.getOne(req.user, id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post('posts')
  create(@Req() req, @Body() dto: CreateBlogPostDto) {
    return this.service.create(req.user, dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put('posts/:id')
  update(
    @Req() req,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBlogPostDto,
  ) {
    return this.service.update(req.user, id, dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Delete('posts/:id')
  remove(@Req() req, @Param('id', ParseIntPipe) id: number) {
    return this.service.remove(req.user, id);
  }

  /* ==========================================================
     PÚBLICO (tienda) — por dominio, solo artículos publicados.
     ========================================================== */

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('public/posts')
  publicList(@Website() website: WebsiteContext) {
    return this.service.publicList(website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('public/posts/:slug')
  publicBySlug(@Website() website: WebsiteContext, @Param('slug') slug: string) {
    return this.service.publicBySlug(website, slug);
  }
}
