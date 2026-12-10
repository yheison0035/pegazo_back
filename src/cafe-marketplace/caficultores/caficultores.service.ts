import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { buscarMarcaPorLocal } from '../common/marca-acceso.util';
import { assertPuedePublicarCaficultor } from './caficultor.rules';
import { CreateCaficultorDto } from './dto/create-caficultor.dto';
import { UpdateCaficultorDto } from './dto/update-caficultor.dto';

// Caficultores aliados de una marca. Regla clave: no se publica ninguno sin su
// autorización firmada (caficultor.rules.ts; la BD lo refuerza con un CHECK).
@Injectable()
export class CaficultoresService {
  constructor(private prisma: PrismaService) {}

  async findAll(user: any, localId: number) {
    const marca = await buscarMarcaPorLocal(
      this.prisma,
      Number(user.companyId),
      localId,
    );
    const data = await this.prisma.caficultor.findMany({
      where: { marcaId: marca.id },
      orderBy: [{ orden: 'asc' }, { id: 'asc' }],
    });
    return { success: true, data };
  }

  async create(user: any, localId: number, dto: CreateCaficultorDto) {
    const marca = await buscarMarcaPorLocal(
      this.prisma,
      Number(user.companyId),
      localId,
    );
    const autorizacionFecha = this.fecha(dto.autorizacionFecha);
    assertPuedePublicarCaficultor({
      publicado: dto.publicado ?? false,
      autorizacionUrl: dto.autorizacionUrl,
      autorizacionFecha,
    });
    const orden =
      dto.orden ??
      (await this.prisma.caficultor.count({ where: { marcaId: marca.id } }));
    const data = await this.prisma.caficultor.create({
      data: {
        ...dto,
        nombre: dto.nombre.trim(),
        autorizacionUrl: dto.autorizacionUrl?.trim() || null,
        autorizacionFecha,
        orden,
        marcaId: marca.id,
      },
    });
    return { success: true, message: 'Caficultor creado', data };
  }

  async update(user: any, id: number, dto: UpdateCaficultorDto) {
    const actual = await this.buscarCaficultor(user, id);

    const data: any = { ...dto };
    if (dto.nombre !== undefined) data.nombre = dto.nombre.trim();
    if (dto.autorizacionUrl !== undefined) {
      data.autorizacionUrl = dto.autorizacionUrl?.trim() || null;
    }
    if (dto.autorizacionFecha !== undefined) {
      data.autorizacionFecha = this.fecha(dto.autorizacionFecha);
    }

    // Se valida el estado FINAL: publicar sin autorización, o quitar la
    // autorización a uno publicado, se rechaza igual.
    assertPuedePublicarCaficultor({
      publicado: data.publicado ?? actual.publicado,
      autorizacionUrl:
        data.autorizacionUrl !== undefined
          ? data.autorizacionUrl
          : actual.autorizacionUrl,
      autorizacionFecha:
        data.autorizacionFecha !== undefined
          ? data.autorizacionFecha
          : actual.autorizacionFecha,
    });

    const updated = await this.prisma.caficultor.update({
      where: { id: actual.id },
      data,
    });
    return { success: true, message: 'Caficultor actualizado', data: updated };
  }

  async remove(user: any, id: number) {
    const actual = await this.buscarCaficultor(user, id);
    await this.prisma.caficultor.delete({ where: { id: actual.id } });
    return { success: true, message: 'Caficultor eliminado' };
  }

  // Recibe TODOS los caficultores de la marca en el nuevo orden.
  async reordenar(user: any, localId: number, ids: number[]) {
    const marca = await buscarMarcaPorLocal(
      this.prisma,
      Number(user.companyId),
      localId,
    );
    const actuales = await this.prisma.caficultor.findMany({
      where: { marcaId: marca.id },
      select: { id: true },
    });
    const set = new Set(actuales.map((c) => c.id));
    if (ids.length !== set.size || ids.some((id) => !set.has(Number(id)))) {
      throw new BadRequestException(
        'Envía todos los caficultores de la marca, sin repetir ni agregar otros.',
      );
    }
    await this.prisma.$transaction(
      ids.map((id, i) =>
        this.prisma.caficultor.update({
          where: { id: Number(id) },
          data: { orden: i },
        }),
      ),
    );
    return this.findAll(user, localId);
  }

  private fecha(v: string | null | undefined): Date | null {
    if (!v) return null;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }

  // Caficultor de una marca de la empresa del usuario (404 si es de otra).
  private async buscarCaficultor(user: any, id: number) {
    const caficultor = await this.prisma.caficultor.findFirst({
      where: { id: Number(id), marca: { companyId: Number(user.companyId) } },
      select: {
        id: true,
        marcaId: true,
        publicado: true,
        autorizacionUrl: true,
        autorizacionFecha: true,
      },
    });
    if (!caficultor) throw new NotFoundException('Caficultor no encontrado');
    return caficultor;
  }
}
