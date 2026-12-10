import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Status } from '@prisma/client';
import { PrismaService } from '@/prisma.service';
import { normalizarSlug } from '../common/slug.util';
import { buscarMarcaPorLocal } from '../common/marca-acceso.util';
import { assertPuedeQuedarEnEstado } from './marca.rules';
import { CreateMarcaPerfilDto } from './dto/create-marca-perfil.dto';
import { UpdateMarcaPerfilDto } from './dto/update-marca-perfil.dto';

const LOCAL_SELECT = {
  id: true,
  name: true,
  city: true,
  department: true,
  status: true,
} as const;

// Perfil de marca (alta asistida). Solo lo usa el SUPER_ADMIN de la empresa del
// marketplace; el controlador ya exige rol y tipo de negocio.
@Injectable()
export class MarcasService {
  constructor(private prisma: PrismaService) {}

  async findAll(user: any) {
    const data = await this.prisma.marcaPerfil.findMany({
      where: { companyId: Number(user.companyId) },
      orderBy: { nombrePublico: 'asc' },
      include: { local: { select: LOCAL_SELECT } },
    });
    return { success: true, data };
  }

  async findOne(user: any, localId: number) {
    const data = await this.prisma.marcaPerfil.findFirst({
      where: { localId: Number(localId), companyId: Number(user.companyId) },
      include: {
        local: { select: LOCAL_SELECT },
        pasos: { orderBy: [{ orden: 'asc' }, { id: 'asc' }] },
        colecciones: { orderBy: [{ orden: 'asc' }, { id: 'asc' }] },
        caficultores: { orderBy: [{ orden: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!data) throw new NotFoundException('Marca no encontrada');
    return { success: true, data };
  }

  async create(user: any, dto: CreateMarcaPerfilDto) {
    const companyId = Number(user.companyId);

    // El local lo crea el dueño desde el CRM (pantalla de sedes); aquí solo se
    // le agrega el perfil público.
    const local = await this.prisma.local.findFirst({
      where: {
        id: Number(dto.localId),
        companyId,
        status: { not: Status.ELIMINADO },
      },
      select: { id: true },
    });
    if (!local) throw new NotFoundException('Local no encontrado');

    const yaTiene = await this.prisma.marcaPerfil.findUnique({
      where: { localId: local.id },
      select: { id: true },
    });
    if (yaTiene) {
      throw new ConflictException('Ese local ya tiene perfil de marca.');
    }

    const slug = normalizarSlug(dto.slug || dto.nombrePublico);
    await this.assertSlugLibre(companyId, slug);

    const { localId: _, ...campos } = dto;
    const estadoMarca = dto.estadoMarca ?? 'BORRADOR';
    assertPuedeQuedarEnEstado({ ...campos, slug, estadoMarca });

    try {
      const data = await this.prisma.marcaPerfil.create({
        data: {
          ...campos,
          nombrePublico: dto.nombrePublico.trim(),
          slug,
          estadoMarca,
          companyId,
          localId: local.id,
        },
      });
      return { success: true, message: 'Marca creada', data };
    } catch (e) {
      throw this.traducirErrorUnico(e);
    }
  }

  async update(user: any, localId: number, dto: UpdateMarcaPerfilDto) {
    const companyId = Number(user.companyId);
    const actual = await buscarMarcaPorLocal(this.prisma, companyId, localId);

    const data: any = { ...dto };
    if (dto.slug !== undefined) {
      data.slug = normalizarSlug(dto.slug);
      if (data.slug !== actual.slug) {
        await this.assertSlugLibre(companyId, data.slug, actual.id);
      }
    }
    if (dto.nombrePublico !== undefined) {
      data.nombrePublico = dto.nombrePublico.trim();
    }

    assertPuedeQuedarEnEstado({
      estadoMarca: data.estadoMarca ?? actual.estadoMarca,
      nombrePublico: data.nombrePublico ?? actual.nombrePublico,
      slug: data.slug ?? actual.slug,
      comisionPct:
        data.comisionPct !== undefined ? data.comisionPct : actual.comisionPct,
    });

    try {
      const updated = await this.prisma.marcaPerfil.update({
        where: { id: actual.id },
        data,
      });
      return { success: true, message: 'Marca actualizada', data: updated };
    } catch (e) {
      throw this.traducirErrorUnico(e);
    }
  }

  // Solo se borra una marca en BORRADOR (alta que no siguió). Una marca que ya
  // operó se SUSPENDE, para conservar su historial.
  async remove(user: any, localId: number) {
    const actual = await buscarMarcaPorLocal(
      this.prisma,
      Number(user.companyId),
      localId,
    );
    if (actual.estadoMarca !== 'BORRADOR') {
      throw new BadRequestException(
        'Solo se puede eliminar una marca en borrador. Para retirarla, suspéndela.',
      );
    }
    await this.prisma.marcaPerfil.delete({ where: { id: actual.id } });
    return { success: true, message: 'Marca eliminada' };
  }

  // El slug es único por empresa (la tienda vive en /marcas/{slug}).
  private async assertSlugLibre(
    companyId: number,
    slug: string,
    exceptoId?: number,
  ) {
    const dup = await this.prisma.marcaPerfil.findFirst({
      where: {
        companyId,
        slug,
        ...(exceptoId ? { NOT: { id: exceptoId } } : {}),
      },
      select: { id: true },
    });
    if (dup) {
      throw new ConflictException(`Ya existe una marca con el slug "${slug}".`);
    }
  }

  // Carrera entre dos altas con el mismo slug/local: el índice único de la BD
  // responde P2002; lo devolvemos como 409 legible.
  private traducirErrorUnico(e: any) {
    if (e?.code === 'P2002') {
      return new ConflictException(
        'Ya existe una marca con ese slug o ese local ya tiene perfil.',
      );
    }
    return e;
  }
}
