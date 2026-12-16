import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { WebsiteContext } from '@/modules/website/interfaces/website-context.interface';
import { CreateBlogPostDto, UpdateBlogPostDto } from './dto/blog.dto';

// Convierte un texto en slug URL (minúsculas, sin acentos, guiones).
function slugify(raw: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 180);
}

@Injectable()
export class BlogService {
  constructor(private prisma: PrismaService) {}

  // Slug único por empresa: si choca, agrega -2, -3, … (ignora el propio id).
  private async uniqueSlug(
    companyId: number,
    base: string,
    ignoreId?: number,
  ): Promise<string> {
    const root = slugify(base) || 'articulo';
    let slug = root;
    let n = 1;
    // Busca hasta encontrar uno libre.
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const clash = await this.prisma.blogPost.findFirst({
        where: {
          companyId,
          slug,
          ...(ignoreId ? { id: { not: ignoreId } } : {}),
        },
        select: { id: true },
      });
      if (!clash) return slug;
      n += 1;
      slug = `${root}-${n}`;
    }
  }

  // ---------------- ADMIN (CRM, por empresa) ----------------

  async list(user: any, query: any = {}) {
    const status = query?.status ? String(query.status).toUpperCase() : null;
    const rows = await this.prisma.blogPost.findMany({
      where: {
        companyId: user.companyId,
        ...(status === 'BORRADOR' || status === 'PUBLICADO' ? { status } : {}),
      },
      select: {
        id: true,
        title: true,
        slug: true,
        excerpt: true,
        coverImage: true,
        status: true,
        publishedAt: true,
        updatedAt: true,
      },
      orderBy: [{ updatedAt: 'desc' }],
    });
    return { success: true, data: rows };
  }

  async getOne(user: any, id: number) {
    const row = await this.prisma.blogPost.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!row) throw new NotFoundException('Artículo no encontrado');
    return { success: true, data: row };
  }

  async create(user: any, dto: CreateBlogPostDto) {
    const title = (dto.title || '').trim();
    if (!title) throw new BadRequestException('El título es obligatorio');
    const status = dto.status === 'PUBLICADO' ? 'PUBLICADO' : 'BORRADOR';
    const slug = await this.uniqueSlug(
      user.companyId,
      dto.slug?.trim() || title,
    );
    const row = await this.prisma.blogPost.create({
      data: {
        companyId: user.companyId,
        title,
        slug,
        excerpt: dto.excerpt?.trim() || null,
        content: dto.content ?? null,
        coverImage: dto.coverImage?.trim() || null,
        status,
        publishedAt: status === 'PUBLICADO' ? new Date() : null,
        metaTitle: dto.metaTitle?.trim() || null,
        metaDescription: dto.metaDescription?.trim() || null,
        createdById: user.id ?? null,
      },
    });
    return { success: true, data: row };
  }

  async update(user: any, id: number, dto: UpdateBlogPostDto) {
    const current = await this.prisma.blogPost.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!current) throw new NotFoundException('Artículo no encontrado');

    const data: any = {};
    if (dto.title !== undefined) {
      const t = dto.title.trim();
      if (!t) throw new BadRequestException('El título es obligatorio');
      data.title = t;
    }
    if (dto.slug !== undefined || dto.title !== undefined) {
      data.slug = await this.uniqueSlug(
        user.companyId,
        dto.slug?.trim() || data.title || current.title,
        id,
      );
    }
    if (dto.excerpt !== undefined) data.excerpt = dto.excerpt?.trim() || null;
    if (dto.content !== undefined) data.content = dto.content ?? null;
    if (dto.coverImage !== undefined)
      data.coverImage = dto.coverImage?.trim() || null;
    if (dto.metaTitle !== undefined)
      data.metaTitle = dto.metaTitle?.trim() || null;
    if (dto.metaDescription !== undefined)
      data.metaDescription = dto.metaDescription?.trim() || null;
    if (dto.status !== undefined) {
      const status = dto.status === 'PUBLICADO' ? 'PUBLICADO' : 'BORRADOR';
      data.status = status;
      // Fija la fecha de publicación la primera vez que se publica.
      if (status === 'PUBLICADO' && !current.publishedAt) {
        data.publishedAt = new Date();
      }
    }

    const row = await this.prisma.blogPost.update({ where: { id }, data });
    return { success: true, data: row };
  }

  async remove(user: any, id: number) {
    const current = await this.prisma.blogPost.findFirst({
      where: { id, companyId: user.companyId },
      select: { id: true },
    });
    if (!current) throw new NotFoundException('Artículo no encontrado');
    await this.prisma.blogPost.delete({ where: { id } });
    return { success: true };
  }

  // ---------------- PÚBLICO (tienda, por dominio) ----------------

  private blogOn(website: WebsiteContext): boolean {
    return !!(website?.settings as any)?.blogEnabled;
  }

  async publicList(website: WebsiteContext) {
    if (!this.blogOn(website)) return { success: true, data: [] };
    const rows = await this.prisma.blogPost.findMany({
      where: { companyId: website.companyId, status: 'PUBLICADO' },
      select: {
        title: true,
        slug: true,
        excerpt: true,
        coverImage: true,
        publishedAt: true,
      },
      orderBy: [{ publishedAt: 'desc' }],
    });
    return { success: true, data: rows };
  }

  async publicBySlug(website: WebsiteContext, slug: string) {
    if (!this.blogOn(website)) throw new NotFoundException('Blog no disponible');
    const row = await this.prisma.blogPost.findFirst({
      where: {
        companyId: website.companyId,
        slug,
        status: 'PUBLICADO',
      },
      select: {
        title: true,
        slug: true,
        excerpt: true,
        content: true,
        coverImage: true,
        publishedAt: true,
        metaTitle: true,
        metaDescription: true,
      },
    });
    if (!row) throw new NotFoundException('Artículo no encontrado');
    return { success: true, data: row };
  }
}
