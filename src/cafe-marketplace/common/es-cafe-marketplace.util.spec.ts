import {
  CAFE_MARKETPLACE_TYPE,
  esCafeMarketplace,
  esTipoCafeMarketplace,
} from './es-cafe-marketplace.util';

// Helper único de aislamiento: solo la empresa CAFE_MARKETPLACE responde true.
describe('esCafeMarketplace', () => {
  it('reconoce la empresa del marketplace', () => {
    expect(esCafeMarketplace({ type: CAFE_MARKETPLACE_TYPE })).toBe(true);
  });

  it('tolera minúsculas y espacios en la clave', () => {
    expect(esCafeMarketplace({ type: ' cafe_marketplace ' })).toBe(true);
    expect(esTipoCafeMarketplace('Cafe_Marketplace')).toBe(true);
  });

  it('ningún tipo existente es marketplace (retail, por peso, citas, comida)', () => {
    for (const type of [
      'COMERCIO',
      'CARNICERIA',
      'BARBERIA',
      'RESTAURANTE',
      'CAFETERIA',
      'ECOMMERCE',
      'FINANCIERA',
    ]) {
      expect({ type, es: esCafeMarketplace({ type }) }).toEqual({
        type,
        es: false,
      });
    }
  });

  it('sin empresa o sin tipo → false', () => {
    expect(esCafeMarketplace(null)).toBe(false);
    expect(esCafeMarketplace(undefined)).toBe(false);
    expect(esCafeMarketplace({})).toBe(false);
    expect(esCafeMarketplace({ type: null })).toBe(false);
    expect(esTipoCafeMarketplace('')).toBe(false);
  });
});
