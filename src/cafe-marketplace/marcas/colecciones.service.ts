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
import { CreateColeccionDto } from './dto/create-coleccion.dto';
import { UpdateColeccionDto } from './dto/update-coleccion.dto';

// Colecciones propias de cada marca ("Premium", "Excelso"…) y sus productos.
@Injectable()
export class ColeccionesService {
  constructor(private prisma: PrismaService) {}

  async findAll(user: any, localId: number) {
    const marca = await buscarMarcaPorLocal(
      this.prisma,
      Number(user.companyId),
      localId,
    );
    const data = await this.prisma.marcaColeccion.findMany({
      where: { marcaId: marca.id },
      orderBy: [{ orden: 'asc' }, { id: 'asc' }],
      include: {
        productos: {
          orderBy: { orden: 'asc' },
          select: {
            orden: true,
            productoCafe: {
              select: {
                inventoryId: true,
                inventory: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    });
    return { success: true, data };
  }

  async create(user: any, localId: number, dto: CreateColeccionDto) {
    const marca = await buscarMarcaPorLocal(
      this.prisma,
      Number(user.companyId),
      localId,
    );
    const slug = normalizarSlug(dto.slug || dto.nombre);
    await this.assertSlugLibre(marca.id, slug);
    const orden =
      dto.orden ??
      (await this.prisma.marcaColeccion.count({
        where: { marcaId: marca.id },
      }));
    const data = await this.prisma.marcaColeccion.create({
      data: {
        ...dto,
        nombre: dto.nombre.trim(),
        slug,
        orden,
        marcaId: marca.id,
      },
    });
    return { success: true, message: 'Colección creada', data };
  }

  async update(user: any, id: number, dto: UpdateColeccionDto) {
    const actual = await this.buscarColeccion(user, id);
    const data: any = { ...dto };
    if (dto.nombre !== undefined) data.nombre = dto.nombre.trim();
    if (dto.slug !== undefined) {
      data.slug = normalizarSlug(dto.slug);
      if (data.slug !== actual.slug) {
        await this.assertSlugLibre(actual.marcaId, data.slug, actual.id);
      }
    }
    const updated = await this.prisma.marcaColeccion.update({
      where: { id: actual.id },
      data,
    });
    return { success: true, message: 'Colección actualizada', data: updated };
  }

  async remove(user: any, id: number) {
    const actual = await this.buscarColeccion(user, id);
    await this.prisma.marcaColeccion.delete({ where: { id: actual.id } });
    return { success: true, message: 'Colección eliminada' };
  }

  // Reemplaza los productos de la colección por `inventoryIds`, en ese orden.
  // Todos deben ser productos del local de la marca. Si un producto aún no
  // tiene ficha de café, se le crea (vacía, en PENDIENTE de aprobación).
  async asignarProductos(user: any, id: number, inventoryIds: number[]) {
    const coleccion = await this.buscarColeccion(user, id);
    const marca = await this.prisma.marcaPerfil.findUnique({
      where: { id: coleccion.marcaId },
      select: { id: true, localId: true, companyId: true },
    });
    if (!marca) throw new NotFoundException('Marca no encontrada');

    const ids = inventoryIds.map(Number);
    if (ids.length) {
      const validos = await this.prisma.inventory.findMany({
        where: {
          id: { in: ids },
          companyId: marca.companyId,
          localId: marca.localId,
          status: { not: Status.ELIMINADO },
        },
        select: { id: true },
      });
      if (validos.length !== ids.length) {
        throw new BadRequestException(
          'Hay productos que no existen o no son de esta marca.',
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      const fichas: number[] = [];
      for (const inventoryId of ids) {
        const ficha = await tx.productoCafe.upsert({
          where: { inventoryId },
          create: { inventoryId, marcaId: marca.id },
          update: { marcaId: marca.id },
          select: { id: true },
        });
        fichas.push(ficha.id);
      }
      await tx.productoColeccion.deleteMany({
        where: { coleccionId: coleccion.id },
      });
      if (fichas.length) {
        await tx.productoColeccion.createMany({
          data: fichas.map((productoCafeId, orden) => ({
            coleccionId: coleccion.id,
            productoCafeId,
            orden,
          })),
        });
      }
    });

    return this.findAll(user, marca.localId);
  }

  // El slug de la colección es único dentro de la marca.
  private async assertSlugLibre(
    marcaId: number,
    slug: string,
    exceptoId?: number,
  ) {
    const dup = await this.prisma.marcaColeccion.findFirst({
      where: {
        marcaId,
        slug,
        ...(exceptoId ? { NOT: { id: exceptoId } } : {}),
      },
      select: { id: true },
    });
    if (dup) {
      throw new ConflictException(
        `La marca ya tiene una colección con el slug "${slug}".`,
      );
    }
  }

  private async buscarColeccion(user: any, id: number) {
    const coleccion = await this.prisma.marcaColeccion.findFirst({
      where: { id: Number(id), marca: { companyId: Number(user.companyId) } },
      select: { id: true, marcaId: true, slug: true },
    });
    if (!coleccion) throw new NotFoundException('Colección no encontrada');
    return coleccion;
  }
}
