import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { CreateInventoryDto } from './dto/create-inventory.dto';
import { UpdateInventoryDto } from './dto/update-inventory.dto';
import { hasRole } from '@/common/role-check.util';
import { InventoryVariant, Prisma, Role, Status } from '@prisma/client';
import { CloudinaryService } from '@/cloudinary/cloudinary.service';
import { VariantsService } from './variants/variants.service';
import {
  getAccessibleLocalIds,
  assertLocalAccess,
  resolveScopedLocalId,
} from '@/common/access-locals.util';
import { generateSlug } from '@/utils/slug.util';
import { getPagination } from '@/common/pagination.util';
import { generateSku } from '../../utils/sku.util';
import { AuditService } from '@/audit/audit.service';
import { PlanLimitsService } from '@/common/plan-limits.service';
import { NotificationsService } from '@/notifications/notifications.service';
import { DriveService } from '@/drive/drive.service';
import {
  IMAGE_ONLY_WHERE,
  cloudinaryResourceType,
  firstImageUrl,
} from '@/common/media.util';
import { sanitizeEcommerceContent } from '@/ecommerce/ecommerce-content.util';

// Valor a escribir en la columna Json: el objeto saneado, o DbNull si quedó
// vacío (Prisma no acepta `null` directo en columnas Json nullable).
function ecommerceContentWrite(
  input: any,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  const clean = sanitizeEcommerceContent(input);
  return clean
    ? (clean as unknown as Prisma.InputJsonValue)
    : Prisma.DbNull;
}

@Injectable()
export class InventoryService {
  constructor(
    private prisma: PrismaService,
    private cloudinaryService: CloudinaryService,
    private variantsService: VariantsService,
    private audit: AuditService,
    private planLimits: PlanLimitsService,
    private notifications: NotificationsService,
    private drive?: DriveService,
  ) {}

  // Catálogo PÚBLICO (solo lectura) de un negocio por su slug — para la página
  // /booking/:slug cuando es de productos (restaurante, supermercado, zapatería…).
  // Agrupa por categoría; no expone costos ni stock. Sin carrito (eso es la
  // tienda online). Respeta el flag publicPageEnabled.
  async publicCatalog(slug: string) {
    const clean = (slug || '').trim().toLowerCase();
    if (!clean) throw new NotFoundException('Catálogo no disponible');
    const company = await this.prisma.company.findUnique({
      where: { slug: clean },
      select: { id: true, publicPageEnabled: true },
    });
    if (!company || company.publicPageEnabled === false) {
      throw new NotFoundException('Catálogo no disponible');
    }

    // Incluye TODOS los activos (también los NO disponibles): el front los
    // muestra marcados — "Agotado" (productos con stock) o "No disponible"
    // (menú). No oculta, para que el cliente vea la carta/catálogo completo.
    const products = await this.prisma.inventory.findMany({
      where: {
        companyId: company.id,
        status: 'ACTIVO' as any,
      },
      select: {
        id: true,
        name: true,
        description: true,
        salePrice: true,
        onlinePrice: true,
        available: true,
        trackStock: true,
        category: { select: { id: true, name: true } },
        images: {
          orderBy: { position: 'asc' },
          select: { url: true },
        },
        variants: {
          where: { isActive: true },
          select: { id: true, color: true, size: true, stock: true },
        },
        features: {
          where: { visible: true },
          orderBy: { order: 'asc' },
          select: { title: true },
        },
        specifications: {
          where: { visible: true },
          orderBy: { order: 'asc' },
          select: { key: true, value: true },
        },
      },
      orderBy: [{ categoryId: 'asc' }, { name: 'asc' }],
    });

    // Quita etiquetas HTML de la descripción (viene de editor enriquecido) para
    // que NO aparezca markup "impreso" en la página pública.
    const stripHtml = (s: string | null) =>
      s
        ? s
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<\/p>/gi, ' ')
            .replace(/<[^>]*>/g, '')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/gi, '&')
            .replace(/\s+/g, ' ')
            .trim() || null
        : null;

    const groups = new Map<number, any>();
    for (const p of products) {
      const key = p.category?.id ?? 0;
      if (!groups.has(key)) {
        groups.set(key, {
          id: key,
          title: p.category?.name || 'Otros',
          products: [],
        });
      }
      const imgs = (p.images || []).map((im) => im.url).filter(Boolean);
      const activeVariants = p.variants || [];
      const stock = activeVariants.reduce(
        (a, v) => a + (Number(v.stock) || 0),
        0,
      );
      // Colores/variantes del producto para que el cliente elija en el catálogo.
      // El front muestra el selector solo cuando hay más de un color real.
      const variants = activeVariants.map((v) => ({
        id: v.id,
        color: v.color,
        size: v.size ?? null,
        stock: Number(v.stock) || 0,
      }));
      groups.get(key).products.push({
        id: p.id,
        name: p.name,
        description: stripHtml(p.description),
        price: p.onlinePrice ?? p.salePrice,
        // Principal para la card: la primera foto (los videos quedan en images).
        image: firstImageUrl(imgs),
        images: imgs,
        // "Etiquetas" (features visibles) para las cards y el detalle (PDP).
        tags: (p.features || []).map((f) => f.title).filter(Boolean),
        specs: (p.specifications || []).map((s) => ({
          key: s.key,
          value: s.value,
        })),
        // Disponibilidad: menú usa `available`; productos usan `stock`.
        available: p.available !== false,
        trackStock: p.trackStock !== false,
        stock,
        variants,
      });
    }

    return { success: true, data: Array.from(groups.values()) };
  }

  // Carta ligera para gestionar disponibilidad (cocina): solo id, nombre y
  // disponible — sin costos ni datos sensibles.
  async menuAvailability(user: any) {
    const data = await this.prisma.inventory.findMany({
      where: { companyId: user.companyId, status: 'ACTIVO' as any },
      select: { id: true, name: true, available: true },
      orderBy: { name: 'asc' },
    });
    return { success: true, data };
  }

  // Disponibilidad del menú (restaurante): cocina/admin/dueño marcan un plato
  // como disponible o no. NO borra ni inactiva el producto; es un apagado
  // temporal de la carta. Al dejarlo NO disponible, avisa a los meseros.
  async setAvailability(id: number, available: boolean, user: any) {
    if (!hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN, Role.COCINERO])) {
      throw new ForbiddenException('No autorizado');
    }
    const product = await this.prisma.inventory.findFirst({
      where: { id, companyId: user.companyId },
      select: { id: true, name: true },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    await this.prisma.inventory.update({
      where: { id },
      data: { available },
    });

    await this.audit.log({
      entity: 'inventory',
      entityId: id,
      action: 'UPDATE',
      user,
      changes: { available: { before: !available, after: available } },
    });

    // Aviso a los meseros cuando un plato queda NO disponible.
    if (!available) {
      await this.notifications.createForRoles(user.companyId, ['MESERO'], {
        type: 'MENU_ITEM_UNAVAILABLE',
        title: 'Plato no disponible',
        body: `"${product.name}" se marcó como NO disponible en la carta.`,
        url: '/dashboard/mesas',
      });
    }

    return {
      success: true,
      message: available
        ? 'Producto disponible'
        : 'Producto marcado como no disponible',
    };
  }

  // Edición rápida SOLO del nombre desde la tabla de inventario (doble clic en
  // el nombre). No toca variantes, precios ni ninguna otra propiedad: sirve de
  // atajo para corregir el nombre sin abrir la edición completa. Aplica a
  // cualquier tipo de negocio con inventario (el scoping es por empresa).
  async renameProduct(id: number, name: string, user: any) {
    if (
      !hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN, Role.RECEPCIONISTA])
    ) {
      throw new ForbiddenException('No autorizado');
    }
    const clean = String(name ?? '').trim();
    if (!clean) {
      throw new BadRequestException('El nombre no puede estar vacío.');
    }
    if (clean.length > 200) {
      throw new BadRequestException('El nombre es demasiado largo.');
    }

    const product = await this.prisma.inventory.findFirst({
      where: { id, companyId: user.companyId },
      select: { id: true, name: true },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    if (clean === product.name) {
      return { success: true, data: { id, name: product.name } };
    }

    const updated = await this.prisma.inventory.update({
      where: { id },
      data: { name: clean },
      select: { id: true, name: true },
    });

    await this.audit.log({
      entity: 'inventory',
      entityId: id,
      action: 'UPDATE',
      user,
      changes: { name: { before: product.name, after: clean } },
    });

    return { success: true, data: updated };
  }

  // Edición rápida de la CANTIDAD de la tienda online (columna "Cantidad tienda
  // online" en la tabla de inventario). Guarda un bucket virtual SOLO para la
  // tienda: no toca el stock real. `value` null/'' vacía el campo → la tienda
  // vuelve a usar el stock real. Scoping por empresa + auditoría. Aplica a
  // cualquier tipo de negocio con inventario (la visibilidad de la columna en el
  // CRM depende de que la empresa tenga tienda online con dominio).
  // Normaliza un valor de cantidad online: null/'' → null (limpiar); si no, un
  // entero >= 0. Lanza 400 si es inválido.
  private parseOnlineQty(value: any): number | null {
    if (value === null || value === undefined || String(value).trim() === '') {
      return null;
    }
    const n = Math.floor(Number(value));
    if (!Number.isFinite(n) || n < 0) {
      throw new BadRequestException(
        'La cantidad de la tienda online debe ser un número entero mayor o igual a 0.',
      );
    }
    return n;
  }

  // Edición rápida de la cantidad para la tienda online. Acepta dos modos
  // (excluyentes), además del valor crudo legado:
  //   - { onlineStock }  → número ÚNICO del producto (bucket compartido); limpia
  //                        los buckets por color de todas las variantes.
  //   - { variants: [{ variantId, onlineStock }] } → cantidad POR COLOR; limpia
  //                        el bucket del producto para no mezclar los dos modos.
  // null/'' en cualquiera limpia ese bucket (la tienda vuelve al stock real).
  async setOnlineStock(id: number, input: any, user: any) {
    if (
      !hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN, Role.RECEPCIONISTA])
    ) {
      throw new ForbiddenException('No autorizado');
    }

    // Admite el shape { onlineStock }, { variants } o un valor crudo (legado).
    let variants: Array<{ variantId: any; onlineStock: any }> | undefined;
    let singleValue: any;
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      if (Array.isArray(input.variants)) variants = input.variants;
      else singleValue = input.onlineStock;
    } else {
      singleValue = input;
    }

    const product = await this.prisma.inventory.findFirst({
      where: { id, companyId: user.companyId },
      select: {
        id: true,
        onlineStock: true,
        variants: { select: { id: true, onlineStock: true } },
      },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    // ---- Modo POR COLOR ----
    if (variants) {
      const ownIds = new Set(product.variants.map((v) => v.id));
      const updates: Array<{ variantId: number; next: number | null }> = [];
      for (const row of variants) {
        const variantId = Number(row?.variantId);
        if (!ownIds.has(variantId)) continue; // ignora variantes ajenas
        updates.push({ variantId, next: this.parseOnlineQty(row?.onlineStock) });
      }

      await this.prisma.$transaction([
        // Limpia el bucket del producto (no se mezclan los dos modos).
        this.prisma.inventory.update({
          where: { id },
          data: { onlineStock: null },
        }),
        ...updates.map((u) =>
          this.prisma.inventoryVariant.update({
            where: { id: u.variantId },
            data: { onlineStock: u.next },
          }),
        ),
      ]);

      await this.audit.log({
        entity: 'inventory',
        entityId: id,
        action: 'UPDATE',
        user,
        changes: {
          onlineStockByColor: updates.map((u) => ({
            variantId: u.variantId,
            onlineStock: u.next,
          })),
        },
      });

      return this.onlineStockResult(id);
    }

    // ---- Modo NÚMERO ÚNICO (legado) ----
    const next = this.parseOnlineQty(singleValue);
    const hadVariantBuckets = product.variants.some(
      (v) => v.onlineStock != null,
    );

    if (next === product.onlineStock && !hadVariantBuckets) {
      return this.onlineStockResult(id);
    }

    await this.prisma.$transaction([
      this.prisma.inventory.update({
        where: { id },
        data: { onlineStock: next },
      }),
      // Al fijar un número único se limpian los buckets por color.
      this.prisma.inventoryVariant.updateMany({
        where: { inventoryId: id, onlineStock: { not: null } },
        data: { onlineStock: null },
      }),
    ]);

    await this.audit.log({
      entity: 'inventory',
      entityId: id,
      action: 'UPDATE',
      user,
      changes: {
        onlineStock: { before: product.onlineStock, after: next },
      },
    });

    return this.onlineStockResult(id);
  }

  // Precio: null/'' → null (si se permite); si no, número >= 0.
  private parsePrice(value: any, allowNull: boolean): number | null {
    if (value === null || value === undefined || String(value).trim() === '') {
      if (allowNull) return null;
      throw new BadRequestException('El precio es obligatorio.');
    }
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) {
      throw new BadRequestException(
        'El precio debe ser un número mayor o igual a 0.',
      );
    }
    return n;
  }

  // Edición rápida (doble clic en la tabla de inventario) de campos sueltos:
  // precio de venta (físico), precio online, precio anterior (tachado online),
  // categoría y marca. Solo escribe los campos que llegan; aislamiento por
  // empresa + auditoría. No toca variantes ni stock.
  async quickEdit(id: number, dto: any, user: any) {
    if (
      !hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN, Role.RECEPCIONISTA])
    ) {
      throw new ForbiddenException('No autorizado');
    }

    const product = await this.prisma.inventory.findFirst({
      where: { id, companyId: user.companyId },
      select: {
        id: true,
        salePrice: true,
        onlinePrice: true,
        oldPrice: true,
        categoryId: true,
        brandId: true,
        barcode: true,
      },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    const data: Record<string, unknown> = {};
    const changes: Record<string, unknown> = {};

    if (dto.salePrice !== undefined) {
      const v = this.parsePrice(dto.salePrice, false);
      data.salePrice = v;
      changes.salePrice = { before: product.salePrice, after: v };
    }
    if (dto.onlinePrice !== undefined) {
      const v = this.parsePrice(dto.onlinePrice, true);
      data.onlinePrice = v;
      changes.onlinePrice = { before: product.onlinePrice, after: v };
    }
    if (dto.oldPrice !== undefined) {
      const v = this.parsePrice(dto.oldPrice, true);
      data.oldPrice = v;
      changes.oldPrice = { before: product.oldPrice, after: v };
    }
    if (dto.categoryId !== undefined) {
      const cid =
        dto.categoryId === null || String(dto.categoryId).trim() === ''
          ? null
          : Number(dto.categoryId);
      if (cid != null) {
        const cat = await this.prisma.category.findFirst({
          where: { id: cid, companyId: user.companyId },
          select: { id: true },
        });
        if (!cat) throw new BadRequestException('Categoría no válida.');
      }
      data.categoryId = cid;
      changes.categoryId = { before: product.categoryId, after: cid };
    }
    if (dto.brandId !== undefined) {
      const bid =
        dto.brandId === null || String(dto.brandId).trim() === ''
          ? null
          : Number(dto.brandId);
      if (bid != null) {
        const br = await this.prisma.brand.findFirst({
          where: { id: bid, companyId: user.companyId },
          select: { id: true },
        });
        if (!br) throw new BadRequestException('Marca no válida.');
      }
      data.brandId = bid;
      changes.brandId = { before: product.brandId, after: bid };
    }

    // Codigo de barras: edicion parcial segura. NO toca variantes/stock ni la
    // cantidad de tienda online (solo escribe el campo barcode). Vacio lo limpia.
    if (dto.barcode !== undefined) {
      const bc = String(dto.barcode ?? '').trim();
      if (bc) {
        const dup = await this.prisma.inventory.findFirst({
          where: { barcode: bc, id: { not: id } },
          select: { id: true },
        });
        if (dup) {
          throw new BadRequestException('El código de barras ya existe');
        }
      }
      data.barcode = bc || null;
      changes.barcode = { before: product.barcode, after: bc || null };
    }

    // Códigos de barras POR VARIANTE (color). Edición parcial segura: solo
    // escribe variant.barcode de las variantes de ESTE producto; no toca stock
    // ni ningún otro dato. Permite que al escanear salga el color exacto.
    let variantTouched = false;
    if (Array.isArray(dto.variantBarcodes) && dto.variantBarcodes.length) {
      const own = await this.prisma.inventoryVariant.findMany({
        where: { inventoryId: id },
        select: { id: true, barcode: true, color: true },
      });
      const ownById = new Map(own.map((v) => [v.id, v]));
      const variantChanges: Record<string, unknown> = {};
      for (const row of dto.variantBarcodes) {
        const vId = Number(row?.variantId);
        const existing = ownById.get(vId);
        if (!existing) continue; // ignora variantes ajenas
        const bc = String(row?.barcode ?? '').trim();
        if (bc === (existing.barcode ?? '')) continue; // sin cambios
        if (bc) {
          const dup = await this.prisma.inventoryVariant.findFirst({
            where: { barcode: bc, id: { not: vId } },
            select: { id: true },
          });
          if (dup) {
            throw new BadRequestException(
              `El código de barras ${bc} ya existe`,
            );
          }
          const dupProduct = await this.prisma.inventory.findFirst({
            where: { barcode: bc },
            select: { id: true },
          });
          if (dupProduct) {
            throw new BadRequestException(
              `El código de barras ${bc} ya existe`,
            );
          }
        }
        await this.prisma.inventoryVariant.update({
          where: { id: vId },
          data: { barcode: bc || null },
        });
        variantTouched = true;
        variantChanges[`variant:${vId}`] = {
          before: existing.barcode ?? null,
          after: bc || null,
        };
      }
      if (variantTouched) {
        changes.variantBarcodes = variantChanges;
      }
    }

    if (Object.keys(data).length === 0 && !variantTouched) {
      return { success: true, data: { id } };
    }

    if (Object.keys(data).length === 0) {
      await this.audit.log({
        entity: 'inventory',
        entityId: id,
        action: 'UPDATE',
        user,
        changes,
      });
      const only = await this.prisma.inventory.findUnique({
        where: { id },
        select: {
          id: true,
          barcode: true,
          variants: {
            where: { isActive: true },
            select: { id: true, color: true, size: true, barcode: true },
          },
        },
      });
      return { success: true, data: only };
    }

    const updated = await this.prisma.inventory.update({
      where: { id },
      data,
      select: {
        id: true,
        salePrice: true,
        onlinePrice: true,
        oldPrice: true,
        barcode: true,
        category: { select: { id: true, name: true } },
        brand: { select: { id: true, name: true } },
        variants: {
          where: { isActive: true },
          select: { id: true, color: true, size: true, barcode: true },
        },
      },
    });

    await this.audit.log({
      entity: 'inventory',
      entityId: id,
      action: 'UPDATE',
      user,
      changes,
    });

    return { success: true, data: updated };
  }

  // Conecta (en lote) productos con su carpeta de Google Drive. Items:
  // [{ id, driveFolderId?, driveFolderUrl? }]. Solo toca productos de la empresa
  // del usuario. Se usa para enlazar el catálogo con las carpetas del Drive.
  async setDriveFolders(items: any, user: any) {
    if (!hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN])) {
      throw new ForbiddenException('No autorizado');
    }
    const list = Array.isArray(items) ? items : items?.items;
    if (!Array.isArray(list)) {
      throw new BadRequestException('Se esperaba una lista de productos.');
    }

    const ids = list
      .map((i) => Number(i?.id))
      .filter((n) => Number.isInteger(n));
    const own = await this.prisma.inventory.findMany({
      where: { id: { in: ids }, companyId: user.companyId },
      select: { id: true },
    });
    const ownSet = new Set(own.map((o) => o.id));

    // Solo se actualizan los campos presentes en cada item (así la IA de
    // contenido puede marcar driveHasFiles sin borrar el link de la carpeta).
    const ops = list
      .filter((i) => ownSet.has(Number(i?.id)))
      .map((i) => {
        const data: Record<string, unknown> = {};
        if ('driveFolderId' in i)
          data.driveFolderId = i.driveFolderId ? String(i.driveFolderId) : null;
        if ('driveFolderUrl' in i)
          data.driveFolderUrl = i.driveFolderUrl
            ? String(i.driveFolderUrl)
            : null;
        if ('driveHasFiles' in i) data.driveHasFiles = !!i.driveHasFiles;
        return { id: Number(i.id), data };
      })
      .filter((u) => Object.keys(u.data).length > 0);

    await this.prisma.$transaction(
      ops.map((u) =>
        this.prisma.inventory.update({ where: { id: u.id }, data: u.data }),
      ),
    );
    return { success: true, data: { updated: ops.length } };
  }

  // Devuelve el estado actual del stock online del producto (número del producto
  // + bucket por color de cada variante), para que la tabla del CRM se refresque.
  private async onlineStockResult(id: number) {
    const fresh = await this.prisma.inventory.findUnique({
      where: { id },
      select: {
        id: true,
        onlineStock: true,
        variants: {
          where: { isActive: true },
          select: { id: true, color: true, size: true, onlineStock: true },
        },
      },
    });
    return { success: true, data: fresh };
  }

  // Búsqueda avanzada de productos y servicios
  async search(term: string, user: any, localIdRaw?: string) {
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const scopedSearch = resolveScopedLocalId(localIds, localIdRaw);

    const searchTerm = term.trim();

    if (!searchTerm) {
      return {
        success: true,
        data: [],
      };
    }

    const words = searchTerm
      .split(' ')
      .map((w) => w.trim())
      .filter(Boolean);

    if (localIds !== null && localIds.length === 0) {
      return {
        success: true,
        data: [],
      };
    }

    // ==========================
    // PRODUCTOS
    // ==========================

    const productWhere: any = {
      local: {
        companyId: user.companyId,
      },

      ...(scopedSearch
        ? { localId: scopedSearch }
        : localIds !== null && {
            localId: {
              in: localIds,
            },
          }),

      AND: words.map((word) => ({
        OR: [
          {
            name: {
              contains: word,
              mode: 'insensitive',
            },
          },

          {
            description: {
              contains: word,
              mode: 'insensitive',
            },
          },

          {
            barcode: {
              contains: word,
              mode: 'insensitive',
            },
          },

          {
            variants: {
              some: {
                sku: {
                  contains: word,
                  mode: 'insensitive',
                },
              },
            },
          },

          {
            variants: {
              some: {
                color: {
                  contains: word,
                  mode: 'insensitive',
                },
              },
            },
          },

          {
            variants: {
              some: {
                barcode: {
                  contains: word,
                  mode: 'insensitive',
                },
              },
            },
          },
        ],
      })),
    };

    const products = await this.prisma.inventory.findMany({
      where: productWhere,

      include: {
        variants: {
          where: {
            isActive: true,
          },
        },
        // Miniatura del buscador: solo fotos (nunca un video).
        images: {
          where: IMAGE_ONLY_WHERE,
          orderBy: { position: 'asc' },
          take: 1,
        },
      },

      take: 20,
    });

    const productResults = products.flatMap((product) =>
      product.variants.map((variant) => {
        let score = 0;

        const termLower = searchTerm.toLowerCase();

        if (product.name.toLowerCase().startsWith(termLower)) {
          score += 100;
        }

        if (product.name.toLowerCase().includes(termLower)) {
          score += 50;
        }

        if (product.description?.toLowerCase().includes(termLower)) {
          score += 20;
        }

        if (variant.sku?.toLowerCase().includes(termLower)) {
          score += 80;
        }

        if (variant.color?.toLowerCase().includes(termLower)) {
          score += 15;
        }

        if (product.barcode?.toLowerCase().includes(termLower)) {
          score += 90;
        }

        if (variant.barcode?.toLowerCase().includes(termLower)) {
          score += 90;
        }

        // Escaneo exacto del codigo de barras: gana de forma contundente para
        // que SIEMPRE aparezca el producto exacto primero (lector + Enter).
        if (product.barcode && product.barcode.toLowerCase() === termLower) {
          score += 200;
        }

        // Escaneo exacto del codigo POR COLOR: gana por encima del codigo de
        // producto para que salga el COLOR exacto (no empatan todos los colores).
        if (variant.barcode && variant.barcode.toLowerCase() === termLower) {
          score += 300;
        }

        // Escaneo EXACTO (lector + Enter): este resultado coincide al 100% con
        // un codigo de barras concreto (por color, o del producto). Sirve para
        // devolver SOLO el color escaneado y no sus hermanos.
        const exact =
          (variant.barcode && variant.barcode.toLowerCase() === termLower) ||
          (product.barcode && product.barcode.toLowerCase() === termLower);

        return {
          type: 'product',
          id: variant.id,
          name: product.name,
          color: variant.color,
          size: variant.size,
          sku: variant.sku,
          barcode: variant.barcode ?? product.barcode ?? null,
          stock: variant.stock,
          price: product.salePrice,
          unit: product.unit,
          trackStock: product.trackStock,
          available: product.available !== false,
          image: product.images?.[0]?.url ?? null,
          localId: product.localId,
          score,
          _exact: Boolean(exact),
        };
      }),
    );

    // ==========================
    // SERVICIOS
    // ==========================

    const serviceWhere: any = {
      companyId: user.companyId,

      AND: words.map((word) => ({
        OR: [
          {
            name: {
              contains: word,
              mode: 'insensitive',
            },
          },

          {
            description: {
              contains: word,
              mode: 'insensitive',
            },
          },
        ],
      })),
    };

    const services = await this.prisma.service.findMany({
      where: serviceWhere,

      include: {
        serviceLocals: true,
      },

      take: 20,
    });

    const serviceResults = services.flatMap((service) =>
      service.serviceLocals
        .filter((local) =>
          localIds === null ? true : localIds.includes(local.localId),
        )
        .map((local) => {
          let score = 0;

          const termLower = searchTerm.toLowerCase();

          if (service.name.toLowerCase().startsWith(termLower)) {
            score += 100;
          }

          if (service.name.toLowerCase().includes(termLower)) {
            score += 50;
          }

          if (service.description?.toLowerCase().includes(termLower)) {
            score += 20;
          }

          return {
            type: 'service',
            id: service.id,
            name: service.name,
            duration: service.duration,
            price: local.price,
            localId: local.localId,
            score,
            _exact: false,
          };
        }),
    );

    // ==========================
    // UNIÓN + RELEVANCIA
    // ==========================

    // Si el termino coincide EXACTAMENTE con un codigo de barras (escaneo con
    // lector), devolvemos SOLO ese resultado exacto. Asi, al escanear el codigo
    // de un color concreto, NO aparecen los demas colores del mismo producto.
    const exactHits = productResults.filter((r) => r._exact);

    const merged = exactHits.length
      ? exactHits
      : [...productResults, ...serviceResults];

    const data = merged
      .sort((a, b) => b.score - a.score)
      .slice(0, 20)
      .map(({ score, _exact, ...item }) => item);

    return {
      success: true,
      data,
    };
  }

  async findAllPaginated(user: any, query: any) {
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const { limit } = getPagination(query);
    const requestedPage = Math.max(Number(query.page) || 1, 1);

    const where: any = {
      local: {
        companyId: user.companyId,
      },
    };

    if (localIds !== null) {
      if (localIds.length === 0) {
        where.localId = -1;
      } else {
        where.localId = { in: localIds };
      }
    }

    if (query.name) {
      where.name = { contains: query.name, mode: 'insensitive' };
    }

    if (query.barcode) {
      where.barcode = { contains: query.barcode, mode: 'insensitive' };
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.localId) {
      const v = String(query.localId).trim();
      if (/^\d+$/.test(v)) {
        // Desplegable del dueño: acota a esa sede (respetando el acceso).
        const req = Number(v);
        if (localIds === null || localIds.includes(req)) {
          where.localId = req;
        } else {
          where.localId = -1;
        }
      } else {
        where.local = {
          ...where.local,
          name: { contains: v, mode: 'insensitive' },
        };
      }
    }

    if (query.providerId) {
      where.provider = {
        is: { name: { contains: query.providerId, mode: 'insensitive' } },
      };
    }

    // Filtro por CATEGORÍA (por nombre, igual que local/proveedor).
    if (query.categoryId) {
      where.category = {
        is: { name: { contains: query.categoryId, mode: 'insensitive' } },
      };
    }

    // Filtro "faltan fotos": productos cuya CARPETA DE DRIVE aún no tiene
    // archivos (driveHasFiles=false). Lo usa el flujo de contenido para trabajar
    // solo los pendientes de subir fotos/videos.
    if (
      query.noDriveFiles === 'true' ||
      query.noDriveFiles === true ||
      query.noDriveFiles === '1'
    ) {
      where.driveHasFiles = false;
    }

    // Filtro por CANTIDAD (stock TOTAL = suma de variantes activas). Como el
    // total no vive en una columna, se agrupa el stock por producto y se filtran
    // los IDs que cumplen. Soporta operadores: 5, =5, <=5, >=10, <3, >0.
    if (query.stock !== undefined && String(query.stock).trim() !== '') {
      const raw = String(query.stock).trim();
      const m = raw.match(/^(<=|>=|<|>|=)?\s*(-?\d+(?:[.,]\d+)?)$/);
      if (m) {
        const op = m[1] || '=';
        const n = Number(m[2].replace(',', '.'));
        const grouped = await this.prisma.inventoryVariant.groupBy({
          by: ['inventoryId'],
          where: { isActive: true, inventory: where },
          _sum: { stock: true },
        });
        const cmp = (s: number) => {
          switch (op) {
            case '<=':
              return s <= n;
            case '>=':
              return s >= n;
            case '<':
              return s < n;
            case '>':
              return s > n;
            default:
              return s === n;
          }
        };
        const ids = grouped
          .filter((g) => cmp(Number(g._sum.stock) || 0))
          .map((g) => g.inventoryId);
        where.id = { in: ids.length ? ids : [-1] };
      }
    }

    if (query.oldPrice) {
      const oldPrice = Number(query.oldPrice);
      if (!Number.isNaN(oldPrice)) {
        where.oldPrice = oldPrice;
      }
    }

    if (query.salePrice) {
      const salePrice = Number(query.salePrice);
      if (!Number.isNaN(salePrice)) {
        where.salePrice = salePrice;
      }
    }

    // Blindaje de paginación: si piden una página fuera de rango (p. ej. estaban
    // en la 2 y un filtro deja los resultados en 1 sola página), se recorta a la
    // última página CON datos, para no devolver una lista vacía.
    const total = await this.prisma.inventory.count({ where });
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(requestedPage, totalPages);
    const skip = (page - 1) * limit;

    const items = await this.prisma.inventory.findMany({
      where,
      skip,
      take: limit,
      orderBy: { updatedAt: 'desc' },
      include: {
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        brand: true,
        provider: true,
        local: true,
        category: true,
      },
    });

    const canSeePurchasePrice = hasRole(user.role, [
      Role.SUPER_ADMIN,
      Role.ADMIN,
      Role.COORDINADOR,
      Role.AUXILIAR,
    ]);

    const data = items.map((product) => {
      const stock = product.variants.reduce((sum, v) => sum + v.stock, 0);

      if (!canSeePurchasePrice) {
        const { purchasePrice, ...rest } = product;
        return { ...rest, stock };
      }

      return { ...product, stock };
    });

    const auditMap = await this.audit.latestFor(
      'inventory',
      data.map((p) => p.id),
      user.companyId,
    );

    // Productos con una solicitud de disminución PENDIENTE (estado en la tabla).
    const pendingReqs = await this.prisma.stockChangeRequest.findMany({
      where: {
        companyId: user.companyId,
        status: 'PENDING',
        inventoryId: { in: data.map((p) => p.id) },
      },
      select: { inventoryId: true },
    });
    const pendingSet = new Set(pendingReqs.map((r) => r.inventoryId));

    return {
      success: true,
      data: data.map((p) => ({
        ...p,
        lastAudit: auditMap[p.id] || null,
        stockRequestPending: pendingSet.has(p.id),
      })),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: number, user: any) {
    const product = await this.prisma.inventory.findFirst({
      // Scoping por EMPRESA (ancla de tenant). No por local.companyId: si se
      // borró la sede, localId queda null y el producto seguiría siendo editable.
      where: {
        id,
        companyId: user.companyId,
      },
      include: {
        images: { orderBy: { position: 'asc' } },
        variants: { where: { isActive: true } },
        brand: true,
        category: true,
        provider: true,
        local: true,
        features: true,
        specifications: true,
      },
    });

    if (!product) throw new NotFoundException('Producto no encontrado');

    const stock = product.variants.reduce((sum, v) => sum + v.stock, 0);

    return { success: true, data: { ...product, stock } };
  }

  // Productos publicados en la tienda online con sus FAQ (gestor centralizado de
  // "Preguntas frecuentes"). Lista ligera: id, nombre, imagen y faq.
  async faqProducts(user: any) {
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const where: any = {
      companyId: user.companyId,
      publishInEcommerce: true,
    };
    if (localIds !== null) {
      where.localId = localIds.length ? { in: localIds } : -1;
    }
    const items = await this.prisma.inventory.findMany({
      where,
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        ecommerceContent: true,
        images: { orderBy: { position: 'asc' }, take: 1, select: { url: true } },
      },
    });
    return {
      success: true,
      data: items.map((p) => {
        const content = sanitizeEcommerceContent(p.ecommerceContent);
        return {
          id: p.id,
          name: p.name,
          image: p.images?.[0]?.url || null,
          faq: content?.faq || [],
        };
      }),
    };
  }

  // Guarda SOLO las FAQ del producto, preservando el resto de ecommerceContent.
  async updateFaq(id: number, user: any, faq: any[]) {
    const product = await this.prisma.inventory.findFirst({
      where: { id, companyId: user.companyId },
      select: { id: true, ecommerceContent: true },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    const current =
      product.ecommerceContent && typeof product.ecommerceContent === 'object'
        ? (product.ecommerceContent as any)
        : {};
    const merged = { ...current, faq: Array.isArray(faq) ? faq : [] };

    await this.prisma.inventory.update({
      where: { id },
      data: { ecommerceContent: ecommerceContentWrite(merged) },
    });

    const clean = sanitizeEcommerceContent(merged);
    return { success: true, data: { faq: clean?.faq || [] } };
  }

  // Productos con alerta de stock bajo: minStock > 0 y stock total <= minStock.
  // Ordenados por los más críticos primero (mayor faltante).
  async getLowStock(user: any, query: any = {}) {
    // Umbral por defecto de "por agotarse" cuando el producto no tiene alerta
    // de stock configurada (le quedan 1, 2 o 3).
    const LOW_STOCK_DEFAULT = 3;
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    // Sede activa del selector global (si se eligió una accesible).
    const scoped = resolveScopedLocalId(localIds, query?.localId);

    const where: any = {
      status: 'ACTIVO',
      // Excluye elaborados sin control de stock (platos): trackStock false.
      NOT: { trackStock: false },
      local: { companyId: user.companyId },
    };
    if (scoped) {
      where.localId = scoped;
    } else if (localIds !== null) {
      where.localId = localIds.length === 0 ? -1 : { in: localIds };
    }

    const products = await this.prisma.inventory.findMany({
      where,
      include: {
        variants: { where: { isActive: true }, select: { stock: true } },
        local: { select: { name: true } },
      },
    });

    const low = products
      .map((p) => {
        const stock = p.variants.reduce((s, v) => s + v.stock, 0);
        return {
          id: p.id,
          name: p.name,
          stock,
          minStock: p.minStock,
          unit: p.unit || 'UNIDAD',
          local: p.local?.name || null,
          // nº de presentaciones activas: 1 = se puede reponer rápido; >1 (con
          // colores/tallas) hay que editarlo para saber a cuál sumar.
          variantsCount: p.variants.length,
        };
      })
      // Sale si:
      //  - está AGOTADO (stock <= 0), o
      //  - tiene alerta configurada y está por debajo (stock <= minStock), o
      //  - NO tiene alerta pero le quedan pocos (<= 3): "por agotarse".
      .filter(
        (p) =>
          p.stock <= 0 ||
          (p.minStock > 0 && p.stock <= p.minStock) ||
          (p.minStock <= 0 && p.stock > 0 && p.stock <= LOW_STOCK_DEFAULT),
      )
      // Los agotados primero; luego los de menor stock.
      .sort((a, b) => {
        const sa = a.stock <= 0 ? -1e9 : a.stock;
        const sb = b.stock <= 0 ? -1e9 : b.stock;
        return sa - sb;
      });

    return { success: true, data: low };
  }

  // Reponer rápido: suma `amount` al stock de un producto de UNA sola
  // presentación (sin color/talla). Para productos con varias variantes hay que
  // usar la edición completa.
  async restock(id: number, amount: any, user: any) {
    const qty = Number(amount);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new BadRequestException('La cantidad a reponer debe ser mayor a 0.');
    }
    const product = await this.prisma.inventory.findFirst({
      where: { id, companyId: user.companyId },
      include: { variants: { where: { isActive: true } } },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');
    if (product.variants.length !== 1) {
      throw new BadRequestException(
        'Este producto tiene varias presentaciones; edítalo para reponer.',
      );
    }
    const variant = product.variants[0];
    const updated = await this.prisma.inventoryVariant.update({
      where: { id: variant.id },
      data: { stock: { increment: qty } },
    });
    return {
      success: true,
      data: { id, stock: updated.stock, minStock: product.minStock },
    };
  }

  // Productos por vencer: con fecha de vencimiento dentro de los próximos
  // `days` días (o ya vencidos). Ordenados por el más próximo a vencer.
  async getExpiring(user: any, days = 30) {
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const now = new Date();
    const limit = new Date(now.getTime() + days * 86400000);

    const where: any = {
      status: 'ACTIVO',
      expiryDate: { not: null, lte: limit },
      local: { companyId: user.companyId },
    };
    if (localIds !== null) {
      where.localId = localIds.length === 0 ? -1 : { in: localIds };
    }

    const products = await this.prisma.inventory.findMany({
      where,
      select: {
        id: true,
        name: true,
        expiryDate: true,
        lot: true,
        local: { select: { name: true } },
      },
      orderBy: { expiryDate: 'asc' },
    });

    const data = products.map((p) => {
      const exp = p.expiryDate as Date;
      const daysLeft = Math.ceil((exp.getTime() - now.getTime()) / 86400000);
      return {
        id: p.id,
        name: p.name,
        expiryDate: exp.toISOString(),
        lot: p.lot,
        local: p.local?.name || null,
        daysLeft,
      };
    });

    return { success: true, data };
  }

  // Verifica que la categoría, marca y proveedor indicados pertenezcan a la
  // empresa del usuario (evita asignar referencias de otra empresa).
  private async assertRefsOwnership(dto: any, companyId: number) {
    if (dto.categoryId) {
      const ok = await this.prisma.category.findFirst({
        where: { id: dto.categoryId, companyId },
        select: { id: true },
      });
      if (!ok) throw new ForbiddenException('La categoría no es de tu empresa');
    }
    if (dto.brandId) {
      const ok = await this.prisma.brand.findFirst({
        where: { id: dto.brandId, companyId },
        select: { id: true },
      });
      if (!ok) throw new ForbiddenException('La marca no es de tu empresa');
    }
    if (dto.providerId) {
      const ok = await this.prisma.provider.findFirst({
        where: { id: dto.providerId, companyId },
        select: { id: true },
      });
      if (!ok) throw new ForbiddenException('El proveedor no es de tu empresa');
    }
  }

  async create(dto: CreateInventoryDto, user: any) {
    if (!hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN, Role.RECEPCIONISTA])) {
      throw new ForbiddenException('No autorizado');
    }

    // Límite de productos según el plan de la empresa.
    await this.planLimits.assertCanCreate(user.companyId, 'products');

    // La categoría/marca/proveedor deben ser de la empresa.
    await this.assertRefsOwnership(dto, user.companyId);

    if (dto.localId) {
      const local = await this.prisma.local.findFirst({
        where: {
          id: dto.localId,
          companyId: user.companyId,
        },
      });

      if (!local) throw new ForbiddenException('Local no permitido');
    }

    if (dto.barcode) {
      const existing = await this.prisma.inventory.findFirst({
        where: { barcode: dto.barcode },
      });

      if (existing) {
        throw new BadRequestException('El código de barras ya existe');
      }
    }

    const baseSlug = generateSlug(dto.name);
    let slug = baseSlug;
    let counter = 1;

    while (await this.prisma.inventory.findFirst({ where: { slug } })) {
      slug = `${baseSlug}-${counter++}`;
    }

    // Unidad de medida: si llega del catálogo, su code define `unit` (UNIDAD/PESO).
    let unitId: number | null = null;
    let unitCode = dto.unit ?? 'UNIDAD';
    if (dto.unitId) {
      const u = await this.prisma.unitOfMeasure.findFirst({
        where: { id: Number(dto.unitId), companyId: user.companyId },
      });
      if (u) {
        unitId = u.id;
        unitCode = u.code;
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const product = await tx.inventory.create({
        data: {
          name: dto.name,
          description: dto.description,
          barcode: dto.barcode?.trim() ? dto.barcode : null,
          purchasePrice: dto.purchasePrice,
          oldPrice: dto.oldPrice ?? null,
          salePrice: dto.salePrice,
          onlinePrice: dto.onlinePrice ?? null,
          publishInEcommerce: dto.publishInEcommerce ?? false,
          status: dto.status,
          minStock: dto.minStock ?? 0,
          unit: unitCode,
          ...(unitId ? { unitOfMeasure: { connect: { id: unitId } } } : {}),
          trackStock: dto.trackStock ?? true,
          allowBackorder: dto.allowBackorder ?? false,
          ecommerceContent: ecommerceContentWrite(dto.ecommerceContent),
          ...(dto.expiryDate ? { expiryDate: new Date(dto.expiryDate) } : {}),
          ...(dto.lot !== undefined && { lot: dto.lot || null }),
          slug,

          // Ancla de tenant: el producto siempre pertenece a la empresa.
          company: { connect: { id: user.companyId } },

          ...(dto.localId && {
            local: { connect: { id: dto.localId } },
          }),

          ...(dto.categoryId && {
            category: { connect: { id: dto.categoryId } },
          }),

          ...(dto.brandId && {
            brand: { connect: { id: dto.brandId } },
          }),

          ...(dto.providerId && {
            provider: { connect: { id: dto.providerId } },
          }),

          createdBy: { connect: { id: user.id } },
          updatedBy: { connect: { id: user.id } },
        },
      });

      const variants: InventoryVariant[] = [];

      for (const v of dto.variants ?? []) {
        const created = await tx.inventoryVariant.create({
          data: {
            inventoryId: product.id,
            color: v.color,
            size: v.size ?? null,
            stock: v.stock,
            sku: 'PENDING',
          },
        });

        const sku = generateSku(dto.name, created.sequence, created.color);

        const updated = await tx.inventoryVariant.update({
          where: { id: created.id },
          data: { sku },
        });

        variants.push(updated);
      }

      // Características y especificaciones (para la ficha/PDP).
      if (Array.isArray(dto.features) && dto.features.length) {
        await tx.inventoryFeature.createMany({
          data: dto.features
            .filter((f) => f.title?.trim())
            .map((f, i) => ({
              inventoryId: product.id,
              title: f.title.trim(),
              order: f.order ?? i,
              visible: f.visible !== false,
            })),
        });
      }
      if (Array.isArray(dto.specifications) && dto.specifications.length) {
        await tx.inventorySpecification.createMany({
          data: dto.specifications
            .filter((s) => s.key?.trim() && s.value?.trim())
            .map((s, i) => ({
              inventoryId: product.id,
              key: s.key.trim(),
              value: s.value.trim(),
              order: s.order ?? i,
              visible: s.visible !== false,
            })),
        });
      }

      return {
        success: true,
        message: 'Producto creado correctamente',
        data: { ...product, variants },
      };
    });

    await this.audit.log({
      entity: 'inventory',
      entityId: result.data.id,
      action: 'CREATE',
      user,
    });

    // Carpeta de Google Drive del producto (best-effort): si la empresa tiene
    // carpeta padre configurada y el servicio de Drive está activo, se crea la
    // carpeta "{id} - {nombre}" y se guarda su link en el producto. Si algo
    // falla, NO se cae la creación del producto (solo se registra el aviso).
    try {
      await this.createDriveFolderFor(
        result.data.id,
        result.data.name,
        user.companyId,
      );
    } catch {
      /* ignorado a propósito: la carpeta es un extra, no bloquea el alta */
    }

    return result;
  }

  // Crea (si aplica) la carpeta de Drive del producto y guarda el link. Se llama
  // best-effort desde create(); devuelve el link o null si no aplica.
  private async createDriveFolderFor(
    productId: number,
    productName: string,
    companyId: number,
  ): Promise<string | null> {
    if (!this.drive?.isEnabled()) return null;

    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { driveParentFolderId: true },
    });
    const parentId = company?.driveParentFolderId;
    if (!parentId) return null;

    const folder = await this.drive.createFolder(
      parentId,
      `${productId} - ${productName}`,
    );
    if (!folder) return null;

    await this.prisma.inventory.update({
      where: { id: productId },
      data: { driveFolderId: folder.id, driveFolderUrl: folder.url },
    });
    return folder.url;
  }

  // CARGA MASIVA desde Excel (el front parsea y mapea las columnas del cliente a
  // estos campos normalizados). Resuelve categoría/marca/proveedor/local POR
  // NOMBRE (los crea si no existen), genera slug y SKU, y crea el producto con su
  // variante. Devuelve un resumen con creados y errores por fila (no aborta todo
  // por una fila mala). Se adapta a cualquier vertical: los campos que no apliquen
  // simplemente llegan vacíos.
  async bulkImport(
    user: any,
    dto: {
      items: Array<{
        row?: number;
        // Si viene `id` (producto) o `sku` (variante), la fila ACTUALIZA ese
        // producto/variante en vez de crear uno nuevo. Sin id/sku = crear.
        id?: number | string;
        sku?: string;
        // Si la columna "Eliminar" trae SÍ/SI/X/1/TRUE (con ID o SKU), la fila
        // BORRA ese producto del inventario (no lo actualiza). El historial de
        // ventas se conserva (la variante queda desligada, no se borra la venta).
        delete?: boolean | string;
        status?: string; // ACTIVO | INACTIVO (para "sacar de inventario")
        name?: string;
        salePrice?: number | string;
        purchasePrice?: number | string;
        stock?: number | string;
        categoryName?: string;
        brandName?: string;
        providerName?: string;
        localName?: string;
        barcode?: string;
        color?: string;
        unit?: string;
        minStock?: number | string;
        description?: string;
        // Stock por variante (color/talla) según la vertical. Si no viene, se usa
        // color/stock de arriba como una sola variante.
        variants?: Array<{
          color?: string;
          size?: string;
          stock?: number | string;
        }>;
      }>;
    },
  ) {
    const items = Array.isArray(dto?.items) ? dto.items : [];
    if (!items.length)
      throw new BadRequestException('No hay filas para importar.');
    if (items.length > 3000)
      throw new BadRequestException('Máximo 3000 filas por carga.');

    const num = (v: any) => {
      if (v === null || v === undefined || v === '') return 0;
      const n =
        typeof v === 'number' ? v : Number(String(v).replace(/[^\d.-]/g, ''));
      return Number.isFinite(n) ? n : 0;
    };
    const clean = (v: any) => String(v ?? '').trim();

    const defaultLocal = await this.prisma.local.findFirst({
      where: { companyId: user.companyId },
      orderBy: { id: 'asc' },
      select: { id: true },
    });

    // Cachés para no repetir consultas por cada fila.
    const localCache = new Map<string, number>();
    const catCache = new Map<string, number>();
    const brandCache = new Map<string, number>();
    const provCache = new Map<string, number>();

    const resolveLocal = async (name?: string) => {
      const key = clean(name).toLowerCase();
      if (!key) return defaultLocal?.id ?? null;
      if (localCache.has(key)) return localCache.get(key)!;
      let l = await this.prisma.local.findFirst({
        where: {
          companyId: user.companyId,
          name: { equals: clean(name), mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (!l)
        l = await this.prisma.local.create({
          data: { name: clean(name), companyId: user.companyId },
          select: { id: true },
        });
      localCache.set(key, l.id);
      return l.id;
    };
    const resolveCategory = async (name: string, localId: number | null) => {
      const key = clean(name).toLowerCase();
      if (catCache.has(key)) return catCache.get(key)!;
      let c = await this.prisma.category.findFirst({
        where: {
          companyId: user.companyId,
          name: { equals: clean(name), mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (!c)
        c = await this.prisma.category.create({
          data: { name: clean(name), companyId: user.companyId, localId },
          select: { id: true },
        });
      catCache.set(key, c.id);
      return c.id;
    };
    const resolveBrand = async (name: string) => {
      const key = clean(name).toLowerCase();
      if (brandCache.has(key)) return brandCache.get(key)!;
      let b = await this.prisma.brand.findFirst({
        where: {
          companyId: user.companyId,
          name: { equals: clean(name), mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (!b)
        b = await this.prisma.brand.create({
          data: { name: clean(name), companyId: user.companyId },
          select: { id: true },
        });
      brandCache.set(key, b.id);
      return b.id;
    };
    const resolveProvider = async (name: string) => {
      const key = clean(name).toLowerCase();
      if (provCache.has(key)) return provCache.get(key)!;
      let p = await this.prisma.provider.findFirst({
        where: {
          companyId: user.companyId,
          name: { equals: clean(name), mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (!p)
        p = await this.prisma.provider.create({
          data: { name: clean(name), companyId: user.companyId },
          select: { id: true },
        });
      provCache.set(key, p.id);
      return p.id;
    };

    // "Eliminar" = SÍ/SI/X/1/TRUE/VERDADERO (tolerante a tildes y espacios).
    const isDeleteFlag = (v: any) => {
      const s = String(v ?? '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '');
      return ['si', 'x', '1', 'true', 'verdadero', 'eliminar', 'borrar'].includes(
        s,
      );
    };

    const errors: Array<{ row: number; name: string; message: string }> = [];
    let created = 0;
    let updated = 0;
    let deleted = 0;

    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {};
      const rowNum = Number(it.row) || i + 2; // fila de Excel (encabezado = 1)
      const name = clean(it.name);
      try {
        // ─── ACTUALIZAR: la fila trae ID (producto) o SKU (variante) ───
        const sku = clean(it.sku);
        const prodId = Number(it.id) || 0;
        if (sku || prodId) {
          // Variante por SKU (único) o producto por ID, siempre de la empresa.
          let variant: { id: number; invId: number } | null = null;
          let productId = 0;
          if (sku) {
            const v = await this.prisma.inventoryVariant.findFirst({
              where: { sku, inventory: { companyId: user.companyId } },
              select: { id: true, inventoryId: true },
            });
            if (v) {
              variant = { id: v.id, invId: v.inventoryId };
              productId = v.inventoryId;
            }
          }
          if (!productId && prodId) {
            const p = await this.prisma.inventory.findFirst({
              where: { id: prodId, companyId: user.companyId },
              select: { id: true },
            });
            if (p) productId = p.id;
          }
          if (!productId) {
            errors.push({
              row: rowNum,
              name,
              message: 'No se encontró el producto (ID/SKU) para actualizar',
            });
            continue;
          }

          // ─── ELIMINAR: columna "Eliminar" = SÍ (con ID/SKU) ───
          // Borra el producto del inventario. Las variantes y sus imágenes se
          // eliminan en cascada; las ventas pasadas se conservan (el item de
          // venta queda sin variante asociada, no se borra la venta). No se
          // llama a Cloudinary por fila para no frenar la carga masiva.
          if (isDeleteFlag(it.delete)) {
            await this.prisma.inventory.delete({ where: { id: productId } });
            deleted++;
            continue;
          }

          // Referencias por NOMBRE: solo se cambian si la columna trae valor.
          const uLocalId = clean(it.localName)
            ? await resolveLocal(it.localName)
            : undefined;
          const uCatId = clean(it.categoryName)
            ? await resolveCategory(it.categoryName!, uLocalId ?? null)
            : undefined;
          const uBrandId = clean(it.brandName)
            ? await resolveBrand(it.brandName!)
            : undefined;
          const uProvId = clean(it.providerName)
            ? await resolveProvider(it.providerName!)
            : undefined;

          const statusVal = clean(it.status).toUpperCase();
          const pData: any = { updatedBy: { connect: { id: user.id } } };
          if (name) pData.name = name;
          if (it.salePrice !== undefined && clean(it.salePrice) !== '')
            pData.salePrice = num(it.salePrice);
          if (it.purchasePrice !== undefined && clean(it.purchasePrice) !== '')
            pData.purchasePrice = num(it.purchasePrice);
          if (it.barcode !== undefined)
            pData.barcode = clean(it.barcode) || null;
          if (it.minStock !== undefined && clean(it.minStock) !== '')
            pData.minStock = num(it.minStock);
          if (clean(it.unit)) pData.unit = clean(it.unit).toUpperCase();
          if (it.description !== undefined)
            pData.description = clean(it.description) || null;
          if (statusVal === 'ACTIVO' || statusVal === 'INACTIVO')
            pData.status = statusVal;
          if (uLocalId !== undefined)
            pData.local = uLocalId
              ? { connect: { id: uLocalId } }
              : { disconnect: true };
          if (uCatId !== undefined)
            pData.category = uCatId
              ? { connect: { id: uCatId } }
              : { disconnect: true };
          if (uBrandId !== undefined)
            pData.brand = uBrandId
              ? { connect: { id: uBrandId } }
              : { disconnect: true };
          if (uProvId !== undefined)
            pData.provider = uProvId
              ? { connect: { id: uProvId } }
              : { disconnect: true };

          await this.prisma.$transaction(async (tx) => {
            await tx.inventory.update({
              where: { id: productId },
              data: pData,
            });
            if (variant && it.stock !== undefined && clean(it.stock) !== '') {
              await tx.inventoryVariant.update({
                where: { id: variant.id },
                data: { stock: num(it.stock) },
              });
            }
          });
          updated++;
          continue;
        }

        // ─── CREAR: fila nueva (sin ID/SKU) ───
        if (!name) {
          errors.push({ row: rowNum, name: '', message: 'Falta el nombre' });
          continue;
        }
        const salePrice = num(it.salePrice);
        if (!(salePrice > 0)) {
          errors.push({
            row: rowNum,
            name,
            message: 'Falta el precio de venta (o es 0)',
          });
          continue;
        }
        const purchasePrice = num(it.purchasePrice);
        const stock = num(it.stock);

        const localId = await resolveLocal(it.localName);
        const categoryId = clean(it.categoryName)
          ? await resolveCategory(it.categoryName!, localId)
          : null;
        const brandId = clean(it.brandName)
          ? await resolveBrand(it.brandName!)
          : null;
        const providerId = clean(it.providerName)
          ? await resolveProvider(it.providerName!)
          : null;

        // Slug único.
        const base = generateSlug(name);
        let slug = base;
        let c = 1;
        while (await this.prisma.inventory.findFirst({ where: { slug } })) {
          slug = `${base}-${c++}`;
        }

        await this.prisma.$transaction(async (tx) => {
          const product = await tx.inventory.create({
            data: {
              name,
              description: clean(it.description) || null,
              barcode: clean(it.barcode) || null,
              purchasePrice,
              salePrice,
              publishInEcommerce: false,
              status: 'ACTIVO',
              minStock: num(it.minStock),
              unit: clean(it.unit).toUpperCase() || 'UNIDAD',
              slug,
              company: { connect: { id: user.companyId } },
              ...(localId && { local: { connect: { id: localId } } }),
              ...(categoryId && {
                category: { connect: { id: categoryId } },
              }),
              ...(brandId && { brand: { connect: { id: brandId } } }),
              ...(providerId && {
                provider: { connect: { id: providerId } },
              }),
              createdBy: { connect: { id: user.id } },
              updatedBy: { connect: { id: user.id } },
            },
          });
          // Variantes según la vertical: si llega `variants` (color/talla), se
          // crean todas; si no, una sola variante con el stock de la fila.
          const variantList =
            Array.isArray(it.variants) && it.variants.length
              ? it.variants.map((v) => ({
                  color: clean(v.color) || 'ÚNICO',
                  size: clean(v.size) || null,
                  stock: num(v.stock),
                }))
              : [{ color: clean(it.color) || 'ÚNICO', size: null, stock }];

          for (const v of variantList) {
            const variant = await tx.inventoryVariant.create({
              data: {
                inventoryId: product.id,
                color: v.color,
                size: v.size,
                stock: v.stock,
                sku: 'PENDING',
              },
            });
            const sku = generateSku(name, variant.sequence, variant.color);
            await tx.inventoryVariant.update({
              where: { id: variant.id },
              data: { sku },
            });
          }
        });
        created++;
      } catch (e: any) {
        errors.push({
          row: rowNum,
          name,
          message: e?.message || 'No se pudo crear el producto',
        });
      }
    }

    return {
      success: true,
      data: {
        total: items.length,
        created,
        updated,
        deleted,
        failed: errors.length,
        errors,
      },
    };
  }

  // Exporta TODO el inventario de la empresa a filas planas (una por variante)
  // para editar masivamente y reimportar. Incluye ID (producto) y SKU (variante)
  // como llaves para que al reimportar se ACTUALICE en vez de duplicar.
  async exportRows(user: any, query: any = {}) {
    // Aislamiento por local: se exporta solo el inventario de los locales
    // accesibles (el dueño, el de toda su empresa) o de la sede activa.
    const localIds = await getAccessibleLocalIds(this.prisma, user);
    const where: any = {
      companyId: user.companyId,
      status: { not: Status.ELIMINADO },
    };
    if (localIds !== null) {
      where.localId = localIds.length ? { in: localIds } : -1;
    }
    const scoped = resolveScopedLocalId(localIds, query?.localId);
    if (scoped) where.localId = scoped;

    const products = await this.prisma.inventory.findMany({
      where,
      orderBy: { name: 'asc' },
      include: {
        category: { select: { name: true } },
        brand: { select: { name: true } },
        provider: { select: { name: true } },
        local: { select: { name: true } },
        variants: { orderBy: { sequence: 'asc' } },
      },
    });

    const rows: any[] = [];
    for (const p of products) {
      const vs = p.variants.length ? p.variants : [null];
      for (const v of vs) {
        rows.push({
          id: p.id,
          sku: v?.sku || '',
          name: p.name,
          categoryName: p.category?.name || '',
          brandName: p.brand?.name || '',
          providerName: p.provider?.name || '',
          localName: p.local?.name || '',
          barcode: p.barcode || '',
          color: v?.color || '',
          size: v?.size || '',
          purchasePrice: p.purchasePrice,
          salePrice: p.salePrice,
          stock: v?.stock ?? 0,
          minStock: p.minStock,
          unit: p.unit,
          status: p.status,
          description: p.description || '',
        });
      }
    }
    return { success: true, data: rows };
  }

  async update(id: number, dto: UpdateInventoryDto, user: any) {
    if (!hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN, Role.RECEPCIONISTA])) {
      throw new ForbiddenException('No autorizado');
    }

    const before = (await this.findOne(id, user)).data;

    // La categoría/marca/proveedor deben ser de la empresa.
    await this.assertRefsOwnership(dto, user.companyId);

    // Unidad de medida del catálogo: deriva `unit` (UNIDAD/PESO).
    let unitPatch: any = {};
    if (dto.unitId !== undefined) {
      if (dto.unitId) {
        const u = await this.prisma.unitOfMeasure.findFirst({
          where: { id: Number(dto.unitId), companyId: user.companyId },
        });
        if (u) unitPatch = { unitId: u.id, unit: u.code };
      } else {
        unitPatch = { unitId: null };
      }
    }

    const updated = await this.prisma.inventory.update({
      where: { id },
      data: {
        ...unitPatch,
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.barcode !== undefined && { barcode: dto.barcode }),
        ...(dto.purchasePrice !== undefined && {
          purchasePrice: dto.purchasePrice,
        }),
        ...(dto.oldPrice !== undefined && { oldPrice: dto.oldPrice }),
        ...(dto.salePrice !== undefined && { salePrice: dto.salePrice }),
        ...(dto.onlinePrice !== undefined && { onlinePrice: dto.onlinePrice }),
        ...(dto.publishInEcommerce !== undefined && {
          publishInEcommerce: dto.publishInEcommerce,
        }),
        ...(dto.status !== undefined && { status: dto.status }),
        ...(dto.minStock !== undefined && { minStock: dto.minStock }),
        ...(dto.unit !== undefined && { unit: dto.unit }),
        ...(dto.trackStock !== undefined && { trackStock: dto.trackStock }),
        ...(dto.allowBackorder !== undefined && {
          allowBackorder: dto.allowBackorder,
        }),
        ...(dto.ecommerceContent !== undefined && {
          ecommerceContent: ecommerceContentWrite(dto.ecommerceContent),
        }),
        ...(dto.expiryDate !== undefined && {
          expiryDate: dto.expiryDate ? new Date(dto.expiryDate) : null,
        }),
        ...(dto.lot !== undefined && { lot: dto.lot || null }),

        ...(dto.localId && {
          local: { connect: { id: dto.localId } },
        }),

        ...(dto.categoryId && {
          category: { connect: { id: dto.categoryId } },
        }),

        ...(dto.brandId && {
          brand: { connect: { id: dto.brandId } },
        }),

        ...(dto.providerId && {
          provider: { connect: { id: dto.providerId } },
        }),

        updatedBy: { connect: { id: user.id } },
      },
    });

    if (Array.isArray(dto.variants)) {
      // Solo dueño/administrador pueden bajar stock desde la edición. Para los
      // demás roles el stock nunca disminuye por aquí (se conserva); las bajas
      // van por la solicitud de aprobación (POST /stock-requests).
      const allowDecrease = hasRole(user.role, [Role.SUPER_ADMIN, Role.ADMIN]);
      await this.variantsService.syncVariants(id, dto.variants, user, {
        allowDecrease,
      });
    }

    // Características / especificaciones: se sincroniza reemplazando (maneja
    // crear, editar y eliminar por ítem en una sola operación). Solo si vienen
    // en el DTO (undefined = no tocar).
    if (Array.isArray(dto.features)) {
      await this.prisma.inventoryFeature.deleteMany({ where: { inventoryId: id } });
      const rows = dto.features
        .filter((f) => f.title?.trim())
        .map((f, i) => ({
          inventoryId: id,
          title: f.title.trim(),
          order: f.order ?? i,
          visible: f.visible !== false,
        }));
      if (rows.length) await this.prisma.inventoryFeature.createMany({ data: rows });
    }
    if (Array.isArray(dto.specifications)) {
      await this.prisma.inventorySpecification.deleteMany({
        where: { inventoryId: id },
      });
      const rows = dto.specifications
        .filter((s) => s.key?.trim() && s.value?.trim())
        .map((s, i) => ({
          inventoryId: id,
          key: s.key.trim(),
          value: s.value.trim(),
          order: s.order ?? i,
          visible: s.visible !== false,
        }));
      if (rows.length)
        await this.prisma.inventorySpecification.createMany({ data: rows });
    }

    const changes = this.audit.diff(before, dto, [
      'name',
      'barcode',
      'description',
      'purchasePrice',
      'salePrice',
      'oldPrice',
      'onlinePrice',
      'status',
      'localId',
      'providerId',
      'categoryId',
      'brandId',
    ]);
    await this.audit.log({
      entity: 'inventory',
      entityId: id,
      action: 'UPDATE',
      user,
      changes,
    });

    return {
      success: true,
      message: 'Producto actualizado correctamente',
      data: updated,
    };
  }

  async remove(id: number, user: any) {
    const product = await this.prisma.inventory.findFirst({
      where: {
        id,
        companyId: user.companyId,
      },
      include: { images: true },
    });

    if (!product) throw new NotFoundException('Producto no encontrado');

    // Aislamiento por local: el ADMIN solo elimina productos de SU sede; el
    // dueño, de cualquiera de su empresa.
    await assertLocalAccess(this.prisma, user, product.localId);

    for (const img of product.images) {
      await this.cloudinaryService
        .deleteImage(img.publicId, cloudinaryResourceType(img.url))
        .catch(() => null);
    }

    await this.prisma.inventory.delete({ where: { id } });

    await this.audit.log({
      entity: 'inventory',
      entityId: id,
      action: 'DELETE',
      user,
    });

    return { success: true, message: 'Producto eliminado' };
  }

  async syncProductImages(
    inventoryId: number,
    files: Express.Multer.File[],
    keepImageIds: number[],
    order: string[],
    user: any,
  ) {
    const product = await this.prisma.inventory.findFirst({
      where: {
        id: inventoryId,
        companyId: user.companyId,
      },
      include: {
        images: true,
        category: true,
        brand: true,
      },
    });

    if (!product) throw new NotFoundException('Producto no encontrado');

    const folder = `inventory/${product.category?.name || 'general'}`;

    const toDelete = Array.isArray(keepImageIds)
      ? product.images.filter((img) => !keepImageIds.includes(img.id))
      : [];

    // Subidas a Cloudinary ANTES de la transacción: un video (~15 MB) puede
    // tardar más que el tiempo máximo de una transacción de Prisma, y así no se
    // tiene la conexión a la BD ocupada mientras sube. Si algo falla, se borran
    // las ya subidas para no dejar archivos huérfanos.
    const uploads: { url: string; publicId: string }[] = [];
    const discardUploads = async () => {
      for (const up of uploads) {
        await this.cloudinaryService
          .deleteImage(up.publicId, cloudinaryResourceType(up.url))
          .catch(() => null);
      }
    };
    try {
      for (const file of files || []) {
        uploads.push(await this.cloudinaryService.uploadImage(file, folder));
      }
    } catch (error) {
      await discardUploads();
      throw error;
    }

    const synced = this.prisma.$transaction(async (tx) => {
      // 1) Eliminar de la BD las que ya no se conservan (de Cloudinary se borran
      // al confirmar la transacción).
      for (const img of toDelete) {
        await tx.inventoryImage.delete({ where: { id: img.id } });
      }

      // 2) Registrar las nuevas (posición temporal alta para no chocar).
      const newImageIds: number[] = [];
      for (let i = 0; i < uploads.length; i++) {
        const created = await tx.inventoryImage.create({
          data: {
            inventoryId,
            url: uploads[i].url,
            publicId: uploads[i].publicId,
            position: 1000 + i,
          },
        });
        newImageIds.push(created.id);
      }

      // 3) Reposicionar TODO según el orden final (id existente o 'NEW'). Así se
      // persiste el reordenar y la imagen "Principal" (posición 0).
      if (Array.isArray(order) && order.length) {
        let newIdx = 0;
        for (let pos = 0; pos < order.length; pos++) {
          const token = order[pos];
          if (token === 'NEW') {
            const imgId = newImageIds[newIdx++];
            if (imgId != null) {
              await tx.inventoryImage.update({
                where: { id: imgId },
                data: { position: pos },
              });
            }
          } else {
            const imgId = Number(token);
            if (keepImageIds.includes(imgId)) {
              await tx.inventoryImage.update({
                where: { id: imgId },
                data: { position: pos },
              });
            }
          }
        }
      } else {
        // Compatibilidad: sin orden, las nuevas quedan al final.
        const start = keepImageIds?.length ?? 0;
        for (let i = 0; i < newImageIds.length; i++) {
          await tx.inventoryImage.update({
            where: { id: newImageIds[i] },
            data: { position: start + i },
          });
        }
      }
    });

    try {
      await synced;
    } catch (error) {
      // La BD quedó como estaba: se descartan las subidas nuevas.
      await discardUploads();
      throw error;
    }

    // Confirmado en la BD: ahora sí se borran de Cloudinary las retiradas (los
    // videos con resource_type 'video', si no Cloudinary no los encuentra).
    for (const img of toDelete) {
      await this.cloudinaryService
        .deleteImage(img.publicId, cloudinaryResourceType(img.url))
        .catch(() => null);
    }

    return { success: true, message: 'Imágenes sincronizadas' };
  }

  // Sube media (imágenes o videos cortos) para los BLOQUES DE USO de la tienda
  // online y devuelve sus URLs. No crea filas de galería: las URLs se guardan
  // dentro de Inventory.ecommerceContent.usage al editar el producto. Reutiliza
  // Cloudinary (mismo pipeline que la galería).
  async uploadEcommerceMedia(
    inventoryId: number,
    files: Express.Multer.File[],
    user: any,
  ) {
    const product = await this.prisma.inventory.findFirst({
      where: { id: inventoryId, companyId: user.companyId },
      select: { id: true, category: { select: { name: true } } },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    const folder = `inventory/${product.category?.name || 'general'}/uso`;

    const media: { url: string; type: 'image' | 'video' }[] = [];
    for (const file of files || []) {
      const { url } = await this.cloudinaryService.uploadImage(file, folder);
      const type = String(file?.mimetype || '').startsWith('video/')
        ? 'video'
        : 'image';
      media.push({ url, type });
    }

    return { success: true, data: media };
  }
}
