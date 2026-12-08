import {
  isComponentEnabled,
  reviewsConfig,
} from './store-components.util';

describe('store-components.util', () => {
  it('componente apagado si no hay storeComponents', () => {
    expect(isComponentEnabled({ storeComponents: null }, 'reviews')).toBe(false);
    expect(isComponentEnabled({}, 'reviews')).toBe(false);
  });

  it('no se rompe con valores basura', () => {
    expect(isComponentEnabled({ storeComponents: 'x' }, 'reviews')).toBe(false);
    expect(isComponentEnabled({ storeComponents: [] }, 'reviews')).toBe(false);
  });

  it('reviews encendido lee enabled=true', () => {
    const company = { storeComponents: { reviews: { enabled: true } } };
    expect(isComponentEnabled(company, 'reviews')).toBe(true);
  });

  it('reviewsConfig aplica defaults (allowGuest true, resto false)', () => {
    const cfg = reviewsConfig({ storeComponents: { reviews: { enabled: true } } });
    expect(cfg).toEqual({
      enabled: true,
      autoApprove: false,
      requirePurchase: false,
      allowGuest: true,
    });
  });

  it('reviewsConfig respeta flags explícitos', () => {
    const cfg = reviewsConfig({
      storeComponents: {
        reviews: {
          enabled: true,
          autoApprove: true,
          requirePurchase: true,
          allowGuest: false,
        },
      },
    });
    expect(cfg.autoApprove).toBe(true);
    expect(cfg.requirePurchase).toBe(true);
    expect(cfg.allowGuest).toBe(false);
  });
});
