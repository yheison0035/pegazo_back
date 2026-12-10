import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { buscarMarcaPorLocal } from '../common/marca-acceso.util';
import { CreateProcesoPasoDto } from './dto/create-proceso-paso.dto';
import { UpdateProcesoPasoDto } from './dto/update-proceso-paso.dto';

// Pasos de "Conoce nuestro proceso" de una marca (lista ordenada y editable).
@Injectable()
export class PasosService {
  constructor(private prisma: PrismaService) {}

  async findAll(user: any, localId: number) {
    const marca = await buscarMarcaPorLocal(
      this.prisma,
      Number(user.companyId),
      localId,
    );
    const data = await this.prisma.marcaProcesoPaso.findMany({
      where: { marcaId: marca.id },
      orderBy: [{ orden: 'asc' }, { id: 'asc' }],
    });
    return { success: true, data };
  }

  async create(user: any, localId: number, dto: CreateProcesoPasoDto) {
    const marca = await buscarMarcaPorLocal(
      this.prisma,
      Number(user.companyId),
      localId,
    );
    const orden =
      dto.orden ??
      (await this.prisma.marcaProcesoPaso.count({
        where: { marcaId: marca.id },
      }));
    const data = await this.prisma.marcaProcesoPaso.create({
      data: { ...dto, titulo: dto.titulo.trim(), orden, marcaId: marca.id },
    });
    return { success: true, message: 'Paso creado', data };
  }

  async update(user: any, id: number, dto: UpdateProcesoPasoDto) {
    const paso = await this.buscarPaso(user, id);
    const data = await this.prisma.marcaProcesoPaso.update({
      where: { id: paso.id },
      data: {
        ...dto,
        ...(dto.titulo !== undefined ? { titulo: dto.titulo.trim() } : {}),
      },
    });
    return { success: true, message: 'Paso actualizado', data };
  }

  async remove(user: any, id: number) {
    const paso = await this.buscarPaso(user, id);
    await this.prisma.marcaProcesoPaso.delete({ where: { id: paso.id } });
    return { success: true, message: 'Paso eliminado' };
  }

  // Recibe TODOS los pasos de la marca en el nuevo orden.
  async reordenar(user: any, localId: number, ids: number[]) {
    const marca = await buscarMarcaPorLocal(
      this.prisma,
      Number(user.companyId),
      localId,
    );
    const actuales = await this.prisma.marcaProcesoPaso.findMany({
      where: { marcaId: marca.id },
      select: { id: true },
    });
    const set = new Set(actuales.map((p) => p.id));
    if (ids.length !== set.size || ids.some((id) => !set.has(Number(id)))) {
      throw new BadRequestException(
        'Envía todos los pasos de la marca, sin repetir ni agregar otros.',
      );
    }
    await this.prisma.$transaction(
      ids.map((id, i) =>
        this.prisma.marcaProcesoPaso.update({
          where: { id: Number(id) },
          data: { orden: i },
        }),
      ),
    );
    return this.findAll(user, localId);
  }

  // Paso de una marca de la empresa del usuario (404 si es de otra).
  private async buscarPaso(user: any, id: number) {
    const paso = await this.prisma.marcaProcesoPaso.findFirst({
      where: { id: Number(id), marca: { companyId: Number(user.companyId) } },
      select: { id: true },
    });
    if (!paso) throw new NotFoundException('Paso no encontrado');
    return paso;
  }
}
