import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { CreatePropertyOwnerDto } from './dto/create-property-owner.dto';
import { UpdatePropertyOwnerDto } from './dto/update-property-owner.dto';
import { Role } from '@prisma/client';
import { hasRole } from '@/common/role-check.util';
import { AuditService } from '@/audit/audit.service';

// Propietarios de inmuebles (vertical INMOBILIARIA). Alcance por empresa.
@Injectable()
export class PropertyOwnersService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  private canWrite(role: Role) {
    return hasRole(role, [
      Role.SUPER_ADMIN,
      Role.ADMIN,
      Role.RECEPCIONISTA,
      Role.ASESOR,
    ]);
  }

  async findAllPaginated(user: any, query: any) {
    const where: any = { companyId: user.companyId };

    if (query.name) {
      where.OR = [
        { name: { contains: query.name, mode: 'insensitive' } },
        { document: { contains: query.name, mode: 'insensitive' } },
        { phone: { contains: query.name, mode: 'insensitive' } },
      ];
    }

    if (query.all === 'true' || query.all === true) {
      const items = await this.prisma.propertyOwner.findMany({
        where,
        orderBy: { name: 'asc' },
        select: { id: true, name: true, phone: true },
      });
      return { success: true, data: items };
    }

    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    const [items, total] = await this.prisma.$transaction([
      this.prisma.propertyOwner.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { properties: true } } },
      }),
      this.prisma.propertyOwner.count({ where }),
    ]);

    return {
      success: true,
      data: items,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(id: number, user: any) {
    const owner = await this.prisma.propertyOwner.findFirst({
      where: { id, companyId: user.companyId },
      include: {
        properties: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            title: true,
            code: true,
            kind: true,
            operation: true,
            status: true,
          },
        },
      },
    });
    if (!owner) throw new NotFoundException('Propietario no encontrado');
    return { success: true, data: owner };
  }

  async create(dto: CreatePropertyOwnerDto, user: any) {
    if (!this.canWrite(user.role)) {
      throw new ForbiddenException('No tienes permisos');
    }
    const owner = await this.prisma.propertyOwner.create({
      data: {
        companyId: user.companyId,
        name: dto.name,
        document: dto.document,
        phone: dto.phone,
        email: dto.email,
        address: dto.address,
        notes: dto.notes,
      },
    });
    await this.audit.log({
      entity: 'property_owner',
      entityId: owner.id,
      action: 'CREATE',
      user,
    });
    return { success: true, message: 'Propietario creado', data: owner };
  }

  async update(id: number, dto: UpdatePropertyOwnerDto, user: any) {
    if (!this.canWrite(user.role)) {
      throw new ForbiddenException('No tienes permisos');
    }
    const found = await this.prisma.propertyOwner.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!found) throw new NotFoundException('Propietario no encontrado');

    const updated = await this.prisma.propertyOwner.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.document !== undefined && { document: dto.document }),
        ...(dto.phone !== undefined && { phone: dto.phone }),
        ...(dto.email !== undefined && { email: dto.email }),
        ...(dto.address !== undefined && { address: dto.address }),
        ...(dto.notes !== undefined && { notes: dto.notes }),
      },
    });
    const changes = this.audit.diff(found, dto, [
      'name',
      'document',
      'phone',
      'email',
      'address',
      'notes',
    ]);
    await this.audit.log({
      entity: 'property_owner',
      entityId: id,
      action: 'UPDATE',
      user,
      changes,
    });
    return { success: true, message: 'Propietario actualizado', data: updated };
  }

  async remove(id: number, user: any) {
    if (!hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN])) {
      throw new ForbiddenException('No tienes permisos');
    }
    const found = await this.prisma.propertyOwner.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!found) throw new NotFoundException('Propietario no encontrado');

    // Los inmuebles del propietario quedan sin dueño (ownerId -> null por FK).
    await this.prisma.propertyOwner.delete({ where: { id } });
    await this.audit.log({
      entity: 'property_owner',
      entityId: id,
      action: 'DELETE',
      user,
    });
    return { success: true, message: 'Propietario eliminado' };
  }
}
