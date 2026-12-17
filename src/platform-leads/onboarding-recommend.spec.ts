import {
  recommendSetup,
  recommendSetupFromProfile,
  botProfileToAnswers,
  safeType,
} from './onboarding-recommend';
import type { LeadProfile } from './conversation-engine';

describe('onboarding-recommend (motor compartido web + WhatsApp)', () => {
  it('safeType cae a COMERCIO si el tipo no existe (p. ej. ATIPICO)', () => {
    expect(safeType('ATIPICO')).toBe('COMERCIO');
    expect(safeType(undefined)).toBe('COMERCIO');
    expect(safeType('SERVICIOS')).toBe('SERVICIOS');
  });

  it('botProfileToAnswers: servicios -> citas; fiar -> fiado; vender online -> online', () => {
    expect(
      botProfileToAnswers({
        vertical: 'SERVICIOS',
        sells: 'SERVICIOS',
      } as LeadProfile).refinements,
    ).toMatchObject({ citas: true });
    expect(
      botProfileToAnswers({
        vertical: 'COMERCIO',
        sells: 'PRODUCTOS',
      } as LeadProfile).refinements,
    ).toMatchObject({ citas: false });
    expect(
      botProfileToAnswers({ vertical: 'COMERCIO', pain: 'FIAR' } as LeadProfile)
        .refinements,
    ).toMatchObject({ fiado: true });
    expect(
      botProfileToAnswers({
        vertical: 'COMERCIO',
        pain: 'VENDER_ONLINE',
      } as LeadProfile).refinements,
    ).toMatchObject({ online: true });
  });

  it('COMERCIO que vende productos: trae inventario y ventas, sin agenda de citas', () => {
    const r = recommendSetupFromProfile({
      vertical: 'COMERCIO',
      sells: 'PRODUCTOS',
    } as LeadProfile);
    expect(r.type).toBe('COMERCIO');
    expect(r.modules).toEqual(
      expect.arrayContaining(['sales', 'inventory', 'customers']),
    );
    expect(r.modules).not.toContain('appointments');
    expect(r.modules).not.toContain('services');
  });

  it('SERVICIOS que ofrece servicios: trae agenda de citas, clientes y fidelización', () => {
    const r = recommendSetupFromProfile({
      vertical: 'SERVICIOS',
      sells: 'SERVICIOS',
    } as LeadProfile);
    expect(r.type).toBe('SERVICIOS');
    expect(r.modules).toEqual(
      expect.arrayContaining([
        'services',
        'appointments',
        'customers',
        'loyalty',
      ]),
    );
    expect(r.config).toMatchObject({ loyaltyEnabled: true });
  });

  it('pain VENDER_ONLINE marca el flag websiteWanted', () => {
    const r = recommendSetupFromProfile({
      vertical: 'COMERCIO',
      sells: 'PRODUCTOS',
      pain: 'VENDER_ONLINE',
    } as LeadProfile);
    expect(r.config).toMatchObject({ websiteWanted: true });
  });

  it('INMOBILIARIA no aplica agenda de citas y conserva inmuebles/prospectos', () => {
    const r = recommendSetupFromProfile({
      vertical: 'INMOBILIARIA',
    } as LeadProfile);
    expect(r.type).toBe('INMOBILIARIA');
    expect(r.modules).toEqual(
      expect.arrayContaining(['properties', 'leads', 'customers']),
    );
    expect(r.modules).not.toContain('appointments');
  });

  it('vertical atípico cae a COMERCIO con un set válido', () => {
    const r = recommendSetupFromProfile({ vertical: 'ATIPICO' } as LeadProfile);
    expect(r.type).toBe('COMERCIO');
    expect(r.modules.length).toBeGreaterThan(0);
  });

  it('es una función pura: no muta la base del tipo entre llamadas', () => {
    const a = recommendSetup({
      type: 'COMERCIO',
      refinements: { citas: true },
    });
    const b = recommendSetup({ type: 'COMERCIO', refinements: {} });
    // La primera añadió services/appointments; la segunda NO debe traerlos.
    expect(a.modules).toEqual(
      expect.arrayContaining(['services', 'appointments']),
    );
    expect(b.modules).not.toContain('appointments');
  });
});
