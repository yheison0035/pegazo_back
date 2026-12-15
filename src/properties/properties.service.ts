import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { CreatePropertyDto } from './dto/create-property.dto';
import { UpdatePropertyDto } from './dto/update-property.dto';
import { Role, Prisma, PropertyStatus } from '@prisma/client';
import { hasRole } from '@/common/role-check.util';
import { AuditService } from '@/audit/audit.service';

// Catálogo de inmuebles (vertical INMOBILIARIA). Alcance por empresa.
@Injectable()
export class PropertiesService {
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

  // Valida que el propietario y el asesor (si vienen) pertenezcan a la empresa.
  private async assertRelations(
    dto: { ownerId?: number; agentId?: number },
    companyId: number,
  ) {
    if (dto.ownerId) {
      const owner = await this.prisma.propertyOwner.findFirst({
        where: { id: dto.ownerId, companyId },
        select: { id: true },
      });
      if (!owner) throw new BadRequestException('Propietario inválido');
    }
    if (dto.agentId) {
      const agent = await this.prisma.user.findFirst({
        where: { id: dto.agentId, companyId },
        select: { id: true },
      });
      if (!agent) throw new BadRequestException('Asesor inválido');
    }
  }

  async findAllPaginated(user: any, query: any) {
    const where: Prisma.PropertyWhereInput = { companyId: user.companyId };

    if (query.kind) where.kind = query.kind;
    if (query.operation) where.operation = query.operation;
    if (query.status) where.status = query.status;
    if (query.city)
      where.city = { contains: query.city, mode: 'insensitive' };
    if (query.neighborhood)
      where.neighborhood = { contains: query.neighborhood, mode: 'insensitive' };
    if (query.ownerId) where.ownerId = Number(query.ownerId);
    if (query.agentId) where.agentId = Number(query.agentId);
    if (query.featured === 'true') where.featured = true;

    // Búsqueda libre: título, código o dirección.
    if (query.q) {
      where.OR = [
        { title: { contains: query.q, mode: 'insensitive' } },
        { code: { contains: query.q, mode: 'insensitive' } },
        { address: { contains: query.q, mode: 'insensitive' } },
      ];
    }

    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 12;
    const skip = (page - 1) * limit;

    const [items, total] = await this.prisma.$transaction([
      this.prisma.property.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ featured: 'desc' }, { createdAt: 'desc' }],
        include: {
          owner: { select: { id: true, name: true, phone: true } },
          agent: { select: { id: true, name: true } },
        },
      }),
      this.prisma.property.count({ where }),
    ]);

    return {
      success: true,
      data: items,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(id: number, user: any) {
    const property = await this.prisma.property.findFirst({
      where: { id, companyId: user.companyId },
      include: {
        owner: true,
        agent: { select: { id: true, name: true, email: true } },
        _count: { select: { leads: true } },
      },
    });
    if (!property) throw new NotFoundException('Inmueble no encontrado');
    return { success: true, data: property };
  }

  async create(dto: CreatePropertyDto, user: any) {
    if (!this.canWrite(user.role)) {
      throw new ForbiddenException('No tienes permisos');
    }
    await this.assertRelations(dto, user.companyId);

    const property = await this.prisma.property.create({
      data: {
        companyId: user.companyId,
        title: dto.title,
        code: dto.code,
        kind: dto.kind,
        operation: dto.operation,
        status: dto.status,
        salePrice: dto.salePrice,
        rentPrice: dto.rentPrice,
        adminFee: dto.adminFee,
        area: dto.area,
        landArea: dto.landArea,
        bedrooms: dto.bedrooms,
        bathrooms: dto.bathrooms,
        parkingSpots: dto.parkingSpots,
        stratum: dto.stratum,
        floor: dto.floor,
        yearBuilt: dto.yearBuilt,
        city: dto.city,
        neighborhood: dto.neighborhood,
        address: dto.address,
        latitude: dto.latitude,
        longitude: dto.longitude,
        description: dto.description,
        amenities: dto.amenities ?? [],
        images: dto.images ?? [],
        featured: dto.featured ?? false,
        ownerId: dto.ownerId ?? null,
        agentId: dto.agentId ?? null,
      },
    });
    await this.audit.log({
      entity: 'property',
      entityId: property.id,
      action: 'CREATE',
      user,
    });
    return { success: true, message: 'Inmueble creado', data: property };
  }

  async update(id: number, dto: UpdatePropertyDto, user: any) {
    if (!this.canWrite(user.role)) {
      throw new ForbiddenException('No tienes permisos');
    }
    const found = await this.prisma.property.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!found) throw new NotFoundException('Inmueble no encontrado');
    await this.assertRelations(dto, user.companyId);

    const data: Prisma.PropertyUpdateInput = {};
    const scalar = [
      'title', 'code', 'kind', 'operation', 'status', 'salePrice', 'rentPrice',
      'adminFee', 'area', 'landArea', 'bedrooms', 'bathrooms', 'parkingSpots',
      'stratum', 'floor', 'yearBuilt', 'city', 'neighborhood', 'address',
      'latitude', 'longitude', 'description', 'amenities', 'images', 'featured',
    ];
    for (const k of scalar) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    if (dto.ownerId !== undefined) {
      data.owner = dto.ownerId
        ? { connect: { id: dto.ownerId } }
        : { disconnect: true };
    }
    if (dto.agentId !== undefined) {
      data.agent = dto.agentId
        ? { connect: { id: dto.agentId } }
        : { disconnect: true };
    }

    const updated = await this.prisma.property.update({ where: { id }, data });
    const changes = this.audit.diff(found, dto, [...scalar, 'ownerId', 'agentId']);
    await this.audit.log({
      entity: 'property',
      entityId: id,
      action: 'UPDATE',
      user,
      changes,
    });
    return { success: true, message: 'Inmueble actualizado', data: updated };
  }

  // Cambio rápido de estado (disponible/reservado/arrendado/vendido/inactivo).
  async setStatus(id: number, status: PropertyStatus, user: any) {
    if (!this.canWrite(user.role)) {
      throw new ForbiddenException('No tienes permisos');
    }
    if (!Object.values(PropertyStatus).includes(status)) {
      throw new BadRequestException('Estado inválido');
    }
    const found = await this.prisma.property.findFirst({
      where: { id, companyId: user.companyId },
      select: { id: true, status: true },
    });
    if (!found) throw new NotFoundException('Inmueble no encontrado');

    const updated = await this.prisma.property.update({
      where: { id },
      data: { status },
    });
    await this.audit.log({
      entity: 'property',
      entityId: id,
      action: 'UPDATE',
      user,
      changes: { status: { from: found.status, to: status } },
    });
    return { success: true, message: 'Estado actualizado', data: updated };
  }

  async remove(id: number, user: any) {
    if (!hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN])) {
      throw new ForbiddenException('No tienes permisos');
    }
    const found = await this.prisma.property.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!found) throw new NotFoundException('Inmueble no encontrado');

    // Los prospectos asociados quedan sin inmueble (propertyId -> null por FK).
    await this.prisma.property.delete({ where: { id } });
    await this.audit.log({
      entity: 'property',
      entityId: id,
      action: 'DELETE',
      user,
    });
    return { success: true, message: 'Inmueble eliminado' };
  }
}
