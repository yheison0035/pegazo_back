import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { esCafeMarketplace } from './es-cafe-marketplace.util';

// Exige que el usuario autenticado pertenezca a una empresa CAFE_MARKETPLACE.
// Va DESPUÉS de JwtAuthGuard (necesita req.user). Para cualquier otro tipo de
// negocio responde 404, como si el endpoint no existiera: ningún endpoint del
// módulo responde para los demás tipos.
// El tipo se lee siempre de la BD (no del token), igual que el rol en JwtStrategy.
@Injectable()
export class CafeMarketplaceGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const companyId = Number(req?.user?.companyId);

    if (!companyId) throw new NotFoundException('Recurso no encontrado');

    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true, type: true },
    });

    if (!esCafeMarketplace(company)) {
      throw new NotFoundException('Recurso no encontrado');
    }

    return true;
  }
}
