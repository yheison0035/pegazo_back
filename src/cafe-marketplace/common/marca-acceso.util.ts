import { NotFoundException } from '@nestjs/common';
import { Status } from '@prisma/client';
import { PrismaService } from '@/prisma.service';

// Búsquedas de marca SIEMPRE acotadas a la empresa del usuario: un id de otra
// empresa responde 404 (no revela que exista).

export async function buscarMarcaPorLocal(
  prisma: PrismaService,
  companyId: number,
  localId: number,
) {
  const marca = await prisma.marcaPerfil.findFirst({
    where: { localId: Number(localId), companyId: Number(companyId) },
  });
  if (!marca) throw new NotFoundException('Marca no encontrada');
  return marca;
}

export async function buscarMarcaPorId(
  prisma: PrismaService,
  companyId: number,
  marcaId: number,
) {
  const marca = await prisma.marcaPerfil.findFirst({
    where: { id: Number(marcaId), companyId: Number(companyId) },
  });
  if (!marca) throw new NotFoundException('Marca no encontrada');
  return marca;
}

// Producto de inventario que pertenece al local de la marca (y a su empresa).
export async function buscarProductoDeMarca(
  prisma: PrismaService,
  companyId: number,
  localId: number,
  inventoryId: number,
) {
  const producto = await prisma.inventory.findFirst({
    where: {
      id: Number(inventoryId),
      companyId: Number(companyId),
      localId: Number(localId),
      status: { not: Status.ELIMINADO },
    },
    select: { id: true, name: true, localId: true },
  });
  if (!producto) throw new NotFoundException('Producto no encontrado');
  return producto;
}
