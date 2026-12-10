import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Status } from '@prisma/client';
import { PrismaService } from '@/prisma.service';
import { buscarProductoDeMarca } from '../common/marca-acceso.util';

// Panel de la marca (rol MARCA_ALIADA). La marca se resuelve SIEMPRE desde el
// usuario autenticado (req.user.localId), nunca desde parámetros de la URL, así
// una marca no puede ver ni tocar otra. Aquí no hay ningún dato de clientes:
// el cliente es de la plataforma, no de la marca.
@Injectable()
export class PanelMarcaService {
  constructor(private prisma: PrismaService) {}

  async perfil(user: any) {
    const marca = await this.marcaDelUsuario(user);
    const perfil = await this.prisma.marcaPerfil.findUnique({
      where: { id: marca.id },
      include: {
        pasos: { orderBy: [{ orden: 'asc' }, { id: 'asc' }] },
        colecciones: { orderBy: [{ orden: 'asc' }, { id: 'asc' }] },
        caficultores: {
          orderBy: [{ orden: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            nombre: true,
            fotoUrl: true,
            vereda: true,
            municipio: true,
            finca: true,
            publicado: true,
            esLaMarca: true,
            orden: true,
          },
        },
      },
    });
    if (!perfil) throw new NotFoundException('Marca no encontrada');
    return { success: true, data: ocultarDatosSensibles(perfil) };
  }

  // Productos del local de la marca, con su disponibilidad. Solo lectura de
  // nombre y estado: la marca no edita precios, fotos ni textos.
  async productos(user: any) {
    const marca = await this.marcaDelUsuario(user);
    const items = await this.prisma.inventory.findMany({
      where: {
        companyId: Number(user.companyId),
        localId: marca.localId,
        status: { not: Status.ELIMINADO },
      },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        status: true,
        productoCafe: {
          select: { disponible: true, estadoAprobacion: true },
        },
      },
    });
    const data = items.map((p) => ({
      inventoryId: p.id,
      nombre: p.name,
      estado: p.status,
      disponible: p.productoCafe?.disponible ?? true,
      estadoAprobacion: p.productoCafe?.estadoAprobacion ?? null,
    }));
    return { success: true, data };
  }

  // Marca un producto propio como agotado (false) o disponible (true).
  async marcarDisponibilidad(
    user: any,
    inventoryId: number,
    disponible: boolean,
  ) {
    const marca = await this.marcaDelUsuario(user);
    const producto = await buscarProductoDeMarca(
      this.prisma,
      Number(user.companyId),
      marca.localId,
      inventoryId,
    );
    const ficha = await this.prisma.productoCafe.upsert({
      where: { inventoryId: producto.id },
      create: { inventoryId: producto.id, marcaId: marca.id, disponible },
      update: { disponible },
      select: { inventoryId: true, disponible: true },
    });
    return {
      success: true,
      message: disponible
        ? 'Producto marcado como disponible'
        : 'Producto marcado como agotado',
      data: ficha,
    };
  }

  private async marcaDelUsuario(user: any) {
    if (!user?.localId) {
      throw new ForbiddenException('Tu usuario no tiene una marca asignada.');
    }
    const marca = await this.prisma.marcaPerfil.findFirst({
      where: {
        localId: Number(user.localId),
        companyId: Number(user.companyId),
      },
      select: { id: true, localId: true },
    });
    if (!marca) throw new NotFoundException('Marca no encontrada');
    return marca;
  }
}

// La marca ve sus datos bancarios solo enmascarados (últimos 4 dígitos).
export function ocultarDatosSensibles<
  T extends { numeroCuenta?: string | null },
>(perfil: T): T {
  const cuenta = perfil.numeroCuenta ? String(perfil.numeroCuenta) : null;
  return {
    ...perfil,
    numeroCuenta: cuenta ? `****${cuenta.slice(-4)}` : null,
  };
}
