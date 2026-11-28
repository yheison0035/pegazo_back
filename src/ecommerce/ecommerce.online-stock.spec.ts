import { EcommerceService } from './ecommerce.service';

// Reglas de display de la tienda online con el "bucket virtual" (onlineStock):
// cuando un producto tiene cantidad online definida, la tienda muestra ESA (y
// todas sus variantes como disponibles); cuando es null, usa el stock real.
const svc = new EcommerceService({} as any, {} as any) as any;

const product = (over: any = {}) => ({
  trackStock: true,
  onlineStock: null,
  variants: [
    { id: 1, color: 'Rojo', size: 'M', stock: 0 },
    { id: 2, color: 'Azul', size: 'L', stock: 3 },
  ],
  ...over,
});

describe('EcommerceService · stock de la tienda (bucket virtual)', () => {
  it('sin cantidad online usa el stock real (suma de variantes)', () => {
    expect(svc.displayStock(product())).toBe(3);
  });

  it('con cantidad online definida usa ESA cantidad, no el stock real', () => {
    expect(svc.displayStock(product({ onlineStock: 50 }))).toBe(50);
    // Incluso con stock real 0, la tienda muestra la cantidad online.
    expect(
      svc.displayStock(
        product({
          onlineStock: 25,
          variants: [{ id: 1, color: 'Rojo', size: 'M', stock: 0 }],
        }),
      ),
    ).toBe(25);
  });

  it('cantidad online = 0 muestra 0 (agotado), no cae al stock real', () => {
    expect(svc.displayStock(product({ onlineStock: 0 }))).toBe(0);
  });

  it('sin cantidad online, los colores ocultan variantes sin stock (comportamiento actual)', () => {
    const colors = svc.displayColors(product());
    expect(colors.map((c: any) => c.name)).toEqual(['Azul']);
  });

  it('con cantidad online, TODAS las variantes se muestran con el stock virtual', () => {
    const colors = svc.displayColors(product({ onlineStock: 50 }));
    expect(colors.map((c: any) => c.name)).toEqual(['Rojo', 'Azul']);
    expect(colors.every((c: any) => c.stock === 50)).toBe(true);
  });

  it('onlineStockValue normaliza a entero >= 0 y respeta null', () => {
    expect(svc.onlineStockValue(product())).toBeNull();
    expect(svc.onlineStockValue(product({ onlineStock: 7.9 }))).toBe(7);
    expect(svc.onlineStockValue(product({ onlineStock: -4 }))).toBe(0);
  });
});
