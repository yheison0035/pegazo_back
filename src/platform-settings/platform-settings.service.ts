import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma.service';
import { UpdatePlatformSettingsDto } from './dto/update-platform-settings.dto';

const DEFAULTS = {
  landingPhone: '573133274389',
};

// Normaliza un teléfono a solo dígitos con indicativo. Si llegan 10 dígitos
// (celular colombiano sin indicativo), antepone 57. Si ya trae indicativo, lo
// deja. Vacío → el default.
function normalizePhone(input?: string): string {
  const digits = String(input || '').replace(/\D/g, '');
  if (!digits) return DEFAULTS.landingPhone;
  if (digits.length === 10) return `57${digits}`;
  return digits;
}

@Injectable()
export class PlatformSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  private async getRaw() {
    let s = await this.prisma.platformSettings.findUnique({ where: { id: 1 } });
    if (!s) {
      s = await this.prisma.platformSettings.create({
        data: { id: 1, ...DEFAULTS },
      });
    }
    return s;
  }

  /** Config completa (para el panel del super admin). */
  async get() {
    const s = await this.getRaw();
    return { success: true, data: { landingPhone: s.landingPhone } };
  }

  /** Solo lo que la landing necesita (endpoint PÚBLICO, sin datos sensibles). */
  async getPublic() {
    const s = await this.getRaw();
    return { landingPhone: s.landingPhone || DEFAULTS.landingPhone };
  }

  async update(dto: UpdatePlatformSettingsDto) {
    const data: Record<string, unknown> = {};
    if (dto.landingPhone !== undefined) {
      data.landingPhone = normalizePhone(dto.landingPhone);
    }

    await this.prisma.platformSettings.upsert({
      where: { id: 1 },
      update: data,
      create: { id: 1, ...DEFAULTS, ...data },
    });

    return this.get();
  }
}
