import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { CreateLeadDto } from './dto/create-lead.dto';
import { UpdateLeadDto } from './dto/update-lead.dto';
import { Role, Prisma, LeadStage } from '@prisma/client';
import { hasRole } from '@/common/role-check.util';
import { AuditService } from '@/audit/audit.service';

// Prospectos / embudo comercial (vertical INMOBILIARIA). Alcance por empresa.
@Injectable()
export class LeadsService {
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

  private async assertRelations(
    dto: { propertyId?: number; agentId?: number },
    companyId: number,
  ) {
    if (dto.propertyId) {
      const p = await this.prisma.property.findFirst({
        where: { id: dto.propertyId, companyId },
        select: { id: true },
      });
      if (!p) throw new BadRequestException('Inmueble inválido');
    }
    if (dto.agentId) {
      const a = await this.prisma.user.findFirst({
        where: { id: dto.agentId, companyId },
        select: { id: true },
      });
      if (!a) throw new BadRequestException('Asesor inválido');
    }
  }

  private buildWhere(user: any, query: any): Prisma.LeadWhereInput {
    const where: Prisma.LeadWhereInput = { companyId: user.companyId };
    if (query.stage) where.stage = query.stage;
    if (query.interest) where.interest = query.interest;
    if (query.agentId) where.agentId = Number(query.agentId);
    if (query.propertyId) where.propertyId = Number(query.propertyId);
    if (query.q) {
      where.OR = [
        { name: { contains: query.q, mode: 'insensitive' } },
        { phone: { contains: query.q, mode: 'insensitive' } },
        { email: { contains: query.q, mode: 'insensitive' } },
      ];
    }
    return where;
  }

  async findAllPaginated(user: any, query: any) {
    const where = this.buildWhere(user, query);
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 10;
    const skip = (page - 1) * limit;

    const [items, total] = await this.prisma.$transaction([
      this.prisma.lead.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          agent: { select: { id: true, name: true } },
          property: { select: { id: true, title: true, code: true } },
        },
      }),
      this.prisma.lead.count({ where }),
    ]);

    return {
      success: true,
      data: items,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  // Vista de embudo: prospectos agrupados por etapa (para el tablero kanban).
  async board(user: any, query: any) {
    const where = this.buildWhere(user, { ...query, stage: undefined });
    const items = await this.prisma.lead.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      include: {
        agent: { select: { id: true, name: true } },
        property: { select: { id: true, title: true, code: true } },
      },
    });
    const stages: Record<string, any[]> = {};
    for (const s of Object.values(LeadStage)) stages[s] = [];
    for (const lead of items) stages[lead.stage].push(lead);
    return { success: true, data: stages };
  }

  async findOne(id: number, user: any) {
    const lead = await this.prisma.lead.findFirst({
      where: { id, companyId: user.companyId },
      include: {
        agent: { select: { id: true, name: true, email: true } },
        property: {
          select: { id: true, title: true, code: true, status: true },
        },
      },
    });
    if (!lead) throw new NotFoundException('Prospecto no encontrado');
    return { success: true, data: lead };
  }

  async create(dto: CreateLeadDto, user: any) {
    if (!this.canWrite(user.role)) {
      throw new ForbiddenException('No tienes permisos');
    }
    await this.assertRelations(dto, user.companyId);

    const lead = await this.prisma.lead.create({
      data: {
        companyId: user.companyId,
        name: dto.name,
        phone: dto.phone,
        email: dto.email,
        stage: dto.stage,
        interest: dto.interest,
        source: dto.source,
        budgetMin: dto.budgetMin,
        budgetMax: dto.budgetMax,
        desiredKind: dto.desiredKind,
        desiredCity: dto.desiredCity,
        desiredZone: dto.desiredZone,
        bedroomsMin: dto.bedroomsMin,
        notes: dto.notes,
        propertyId: dto.propertyId ?? null,
        agentId: dto.agentId ?? null,
        lastContactAt: dto.lastContactAt ? new Date(dto.lastContactAt) : null,
        nextActionAt: dto.nextActionAt ? new Date(dto.nextActionAt) : null,
      },
    });
    await this.audit.log({
      entity: 'lead',
      entityId: lead.id,
      action: 'CREATE',
      user,
    });
    return { success: true, message: 'Prospecto creado', data: lead };
  }

  async update(id: number, dto: UpdateLeadDto, user: any) {
    if (!this.canWrite(user.role)) {
      throw new ForbiddenException('No tienes permisos');
    }
    const found = await this.prisma.lead.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!found) throw new NotFoundException('Prospecto no encontrado');
    await this.assertRelations(dto, user.companyId);

    const data: Prisma.LeadUpdateInput = {};
    const scalar = [
      'name', 'phone', 'email', 'stage', 'interest', 'source', 'budgetMin',
      'budgetMax', 'desiredKind', 'desiredCity', 'desiredZone', 'bedroomsMin',
      'notes',
    ];
    for (const k of scalar) {
      if (dto[k] !== undefined) data[k] = dto[k];
    }
    if (dto.lastContactAt !== undefined) {
      data.lastContactAt = dto.lastContactAt ? new Date(dto.lastContactAt) : null;
    }
    if (dto.nextActionAt !== undefined) {
      data.nextActionAt = dto.nextActionAt ? new Date(dto.nextActionAt) : null;
    }
    if (dto.propertyId !== undefined) {
      data.property = dto.propertyId
        ? { connect: { id: dto.propertyId } }
        : { disconnect: true };
    }
    if (dto.agentId !== undefined) {
      data.agent = dto.agentId
        ? { connect: { id: dto.agentId } }
        : { disconnect: true };
    }

    const updated = await this.prisma.lead.update({ where: { id }, data });
    const changes = this.audit.diff(found, dto, [
      ...scalar,
      'propertyId',
      'agentId',
      'lastContactAt',
      'nextActionAt',
    ]);
    await this.audit.log({
      entity: 'lead',
      entityId: id,
      action: 'UPDATE',
      user,
      changes,
    });
    return { success: true, message: 'Prospecto actualizado', data: updated };
  }

  // Mover el prospecto en el embudo (drag & drop del tablero).
  async setStage(id: number, stage: LeadStage, user: any) {
    if (!this.canWrite(user.role)) {
      throw new ForbiddenException('No tienes permisos');
    }
    if (!Object.values(LeadStage).includes(stage)) {
      throw new BadRequestException('Etapa inválida');
    }
    const found = await this.prisma.lead.findFirst({
      where: { id, companyId: user.companyId },
      select: { id: true, stage: true },
    });
    if (!found) throw new NotFoundException('Prospecto no encontrado');

    const updated = await this.prisma.lead.update({
      where: { id },
      data: { stage, lastContactAt: new Date() },
    });
    await this.audit.log({
      entity: 'lead',
      entityId: id,
      action: 'UPDATE',
      user,
      changes: { stage: { from: found.stage, to: stage } },
    });
    return { success: true, message: 'Etapa actualizada', data: updated };
  }

  async remove(id: number, user: any) {
    if (!hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN])) {
      throw new ForbiddenException('No tienes permisos');
    }
    const found = await this.prisma.lead.findFirst({
      where: { id, companyId: user.companyId },
    });
    if (!found) throw new NotFoundException('Prospecto no encontrado');

    await this.prisma.lead.delete({ where: { id } });
    await this.audit.log({
      entity: 'lead',
      entityId: id,
      action: 'DELETE',
      user,
    });
    return { success: true, message: 'Prospecto eliminado' };
  }
}
