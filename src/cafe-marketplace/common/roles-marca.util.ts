import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { esCafeMarketplace } from './es-cafe-marketplace.util';

// Roles propios del marketplace del café. Se declaran como texto (y no con el
// enum generado) para que este archivo no dependa de regenerar el cliente.
export const ROL_MARCA_ALIADA = 'MARCA_ALIADA';
export const ROL_OPERADOR_MARCA = 'OPERADOR_MARCA';
export const ROLES_MARCA: readonly string[] = [
  ROL_MARCA_ALIADA,
  ROL_OPERADOR_MARCA,
];

// Roles que NUNCA se asignan en la empresa del marketplace: un ADMIN de sede
// puede editar productos de otra sede (las operaciones por registro del
// inventario acotan por empresa, no por local) y rompería el aislamiento entre
// marcas. El operador de la plataforma es el SUPER_ADMIN.
export const ROLES_PROHIBIDOS_EN_MARKETPLACE: readonly string[] = ['ADMIN'];

export function esRolMarca(role?: string | null): boolean {
  return ROLES_MARCA.includes(String(role ?? '').toUpperCase());
}

// Valida que un rol se pueda asignar en una empresa:
// - Un rol de marca solo existe en empresas CAFE_MARKETPLACE y exige local
//   (su marca).
// - En el marketplace no se asigna ADMIN.
// Para cualquier otro rol en cualquier otro tipo de negocio no consulta nada y
// no cambia el comportamiento actual.
export async function assertRolAsignableEnEmpresa(
  prisma: PrismaService,
  companyId: number | null | undefined,
  role: string | null | undefined,
  localId?: number | null,
): Promise<void> {
  const r = String(role ?? '').toUpperCase();
  const marca = esRolMarca(r);
  const prohibido = ROLES_PROHIBIDOS_EN_MARKETPLACE.includes(r);
  if (!marca && !prohibido) return;

  const company = companyId
    ? await prisma.company.findUnique({
        where: { id: Number(companyId) },
        select: { type: true },
      })
    : null;
  const esMarketplace = esCafeMarketplace(company);

  if (marca) {
    if (!esMarketplace) {
      throw new BadRequestException('Rol inválido para este tipo de negocio.');
    }
    if (!localId) {
      throw new BadRequestException(
        'Los usuarios de marca deben tener una marca (local) asignada.',
      );
    }
    return;
  }

  if (prohibido && esMarketplace) {
    throw new BadRequestException(
      'En el marketplace no se asigna el rol de administrador de sede.',
    );
  }
}
