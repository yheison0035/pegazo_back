import { Module } from '@nestjs/common';
import { WebsiteModule } from '@/modules/website/website.module';
import { BlogController } from './blog.controller';
import { BlogService } from './blog.service';

@Module({
  // BlogController usa WebsiteGuard (endpoints públicos por dominio), que depende
  // de WebsiteService. WebsiteModule lo exporta: importarlo lo hace resoluble.
  imports: [WebsiteModule],
  controllers: [BlogController],
  providers: [BlogService],
  exports: [BlogService],
})
export class BlogModule {}
