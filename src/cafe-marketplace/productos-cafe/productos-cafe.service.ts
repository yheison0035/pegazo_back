import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Status } from '@prisma/client';
import { PrismaService } from '@/prisma.service';
import { UpsertProductoCafeDto } from './dto/upsert-producto-cafe.dto';

// Ficha de café de los productos del marketplace (1:1 con Inventory). Solo
// aplica a productos de un local que tenga perfil de marca.
@Injectable()
export class ProductosCafeService {
  constructor(private prisma: PrismaService) {}

  async findOne(user: any, inventoryId: number) {
    const producto = await this.prisma.inventory.findFirst({
      where: {
        id: Number(inventoryId),
        companyId: Number(user.companyId),
        status: { not: Status.ELIMINADO },
      },
      select: {
        id: true,
        name: true,
        localId: true,
        productoCafe: {
          include: {
            caficultores: {
              select: {
                caficultor: {
                  select: { id: true, nombre: true, publicado: true },
                },
              },
            },
            colecciones: {
              select: {
                coleccion: { select: { id: true, nombre: true, slug: true } },
              },
            },
          },
        },
      },
    });
    if (!producto) throw new NotFoundException('Producto no encontrado');
    return { success: true, data: producto };
  }

  async upsert(user: any, inventoryId: number, dto: UpsertProductoCafeDto) {
    const { producto, marcaId } = await this.productoConMarca(
      user,
      inventoryId,
    );
    const data = await this.prisma.productoCafe.upsert({
      where: { inventoryId: producto.id },
      create: { ...dto, inventoryId: producto.id, marcaId },
      update: { ...dto, marcaId },
    });
    return { success: true, message: 'Datos de café guardados', data };
  }

  // Reemplaza los caficultores del producto. Deben ser de la misma marca.
  async asignarCaficultores(
    user: any,
    inventoryId: number,
    caficultorIds: number[],
  ) {
    const { producto, marcaId } = await this.productoConMarca(
      user,
      inventoryId,
    );
    const ids = caficultorIds.map(Number);
    if (ids.length) {
      const validos = await this.prisma.caficultor.count({
        where: { id: { in: ids }, marcaId },
      });
      if (validos !== ids.length) {
        throw new BadRequestException(
          'Hay caficultores que no existen o no son de esta marca.',
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      const ficha = await tx.productoCafe.upsert({
        where: { inventoryId: producto.id },
        create: { inventoryId: producto.id, marcaId },
        update: { marcaId },
        select: { id: true },
      });
      await tx.productoCaficultor.deleteMany({
        where: { productoCafeId: ficha.id },
      });
      if (ids.length) {
        await tx.productoCaficultor.createMany({
          data: ids.map((caficultorId) => ({
            productoCafeId: ficha.id,
            caficultorId,
          })),
        });
      }
    });

    return this.findOne(user, producto.id);
  }

  // Producto de la empresa + la marca de su local. Si el local no es una marca
  // del marketplace, el producto no admite ficha de café.
  private async productoConMarca(user: any, inventoryId: number) {
    const companyId = Number(user.companyId);
    const producto = await this.prisma.inventory.findFirst({
      where: {
        id: Number(inventoryId),
        companyId,
        status: { not: Status.ELIMINADO },
      },
      select: { id: true, localId: true },
    });
    if (!producto) throw new NotFoundException('Producto no encontrado');

    const marca = producto.localId
      ? await this.prisma.marcaPerfil.findFirst({
          where: { localId: producto.localId, companyId },
          select: { id: true },
        })
      : null;
    if (!marca) {
      throw new BadRequestException(
        'El producto no pertenece a una marca del marketplace.',
      );
    }
    return { producto, marcaId: marca.id };
  }
}
