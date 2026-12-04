import { EcommerceService } from './ecommerce.service';

// Reglas de display de la tienda online. Modelo nuevo: por defecto la tienda usa
// el STOCK REAL (sincronizado al inventario); el bucket "cantidad tienda online"
// (producto o por color), si se fija, es un override/tope. "Backorder" permite
// vender en 0 solo cuando se usa el stock real.
const svc = new EcommerceService({} as any, {} as any) as any;

const product = (over: any = {}) => ({
  trackStock: true,
  onlineStock: null,
  allowBackorder: false,
  variants: [
    { id: 1, color: 'Rojo', size: 'M', stock: 0 },
    { id: 2, color: 'Azul', size: 'L', stock: 3 },
  ],
  ...over,
});

describe('EcommerceService · stock de la tienda (real + override)', () => {
  it('sin bucket usa el STOCK REAL (sincronizado al inventario)', () => {
    // 0 (Rojo) + 3 (Azul) = 3
    expect(svc.displayStock(product())).toBe(3);
  });

  it('con bucket de producto usa ESA cantidad como tope, no el stock real', () => {
    expect(svc.displayStock(product({ onlineStock: 50 }))).toBe(50);
    // Aunque el stock real sea 0, el bucket manda.
    expect(
      svc.displayStock(
        product({
          onlineStock: 25,
          variants: [{ id: 1, color: 'Rojo', size: 'M', stock: 0 }],
        }),
      ),
    ).toBe(25);
  });

  it('bucket de producto = 0 muestra 0 (tope explícito), no cae al real', () => {
    expect(svc.displayStock(product({ onlineStock: 0 }))).toBe(0);
  });

  it('sin bucket, cada color muestra su STOCK REAL', () => {
    const colors = svc.displayColors(product());
    expect(colors.map((c: any) => [c.name, c.stock])).toEqual([
      ['Rojo', 0],
      ['Azul', 3],
    ]);
  });

  it('con bucket de producto, todas las variantes muestran ese número (tope compartido)', () => {
    const colors = svc.displayColors(product({ onlineStock: 50 }));
    expect(colors.map((c: any) => c.name)).toEqual(['Rojo', 'Azul']);
    expect(colors.every((c: any) => c.stock === 50)).toBe(true);
  });

  it('onlineStockValue normaliza a entero >= 0 y respeta null', () => {
    expect(svc.onlineStockValue(product())).toBeNull();
    expect(svc.onlineStockValue(product({ onlineStock: 7.9 }))).toBe(7);
    expect(svc.onlineStockValue(product({ onlineStock: -4 }))).toBe(0);
  });

  // ---- Stock online POR COLOR (bucket por variante) ----
  it('por color: cada variante muestra SU cantidad online', () => {
    const p = product({
      onlineStock: null,
      variants: [
        { id: 1, color: 'Rojo', size: 'M', stock: 0, onlineStock: 4 },
        { id: 2, color: 'Azul', size: 'L', stock: 3, onlineStock: 9 },
      ],
    });
    const colors = svc.displayColors(p);
    expect(colors.map((c: any) => [c.name, c.stock])).toEqual([
      ['Rojo', 4],
      ['Azul', 9],
    ]);
    // El total del producto es la suma de los buckets por color.
    expect(svc.displayStock(p)).toBe(13);
  });

  it('por color: una variante sin bucket cae al STOCK REAL de esa variante', () => {
    const p = product({
      onlineStock: null,
      variants: [
        { id: 1, color: 'Rojo', size: 'M', stock: 2, onlineStock: 7 },
        { id: 2, color: 'Azul', size: 'L', stock: 3, onlineStock: null },
      ],
    });
    const colors = svc.displayColors(p);
    expect(colors.map((c: any) => [c.name, c.stock])).toEqual([
      ['Rojo', 7],
      ['Azul', 3],
    ]);
    // 7 (bucket Rojo) + 3 (stock real Azul) = 10
    expect(svc.displayStock(p)).toBe(10);
  });

  it('por color tiene prioridad sobre el bucket del producto', () => {
    const p = product({
      onlineStock: 50,
      variants: [{ id: 1, color: 'Rojo', size: 'M', stock: 0, onlineStock: 2 }],
    });
    expect(svc.displayColors(p)[0].stock).toBe(2);
    expect(svc.displayStock(p)).toBe(2);
  });

  it('elaborados (trackStock=false) no controlan stock: conservan su comportamiento', () => {
    const p = product({
      trackStock: false,
      onlineStock: null,
      variants: [
        { id: 1, color: 'Único', size: null, stock: 0 },
        { id: 2, color: 'Grande', size: null, stock: 5 },
      ],
    });
    expect(svc.displayColors(p).map((c: any) => [c.name, c.stock])).toEqual([
      ['Único', 0],
      ['Grande', 5],
    ]);
    expect(svc.displayStock(p)).toBe(5);
  });
});

describe('EcommerceService · backorder (seguir vendiendo sin stock)', () => {
  it('inactivo por defecto', () => {
    expect(svc.backorderActive(product())).toBe(false);
  });

  it('activo cuando allowBackorder=true y se usa el stock real', () => {
    expect(svc.backorderActive(product({ allowBackorder: true }))).toBe(true);
  });

  it('NO aplica si hay bucket de producto (tope explícito)', () => {
    expect(
      svc.backorderActive(product({ allowBackorder: true, onlineStock: 5 })),
    ).toBe(false);
  });

  it('NO aplica si hay bucket por color (tope explícito)', () => {
    const p = product({
      allowBackorder: true,
      variants: [{ id: 1, color: 'Rojo', size: 'M', stock: 0, onlineStock: 3 }],
    });
    expect(svc.backorderActive(p)).toBe(false);
  });

  it('NO aplica a elaborados (trackStock=false)', () => {
    expect(
      svc.backorderActive(product({ allowBackorder: true, trackStock: false })),
    ).toBe(false);
  });

  it('no infla el total: displayStock sigue siendo el stock real', () => {
    expect(svc.displayStock(product({ allowBackorder: true }))).toBe(3);
  });
});

describe('EcommerceService · consolidación de colores (datos reales)', () => {
  it('fusiona variantes duplicadas del mismo color sumando su stock', () => {
    const p = product({
      variants: [
        { id: 1, color: 'Negro', size: null, stock: 8 },
        { id: 2, color: 'Negro', size: null, stock: 0 },
        { id: 3, color: 'Negro', size: null, stock: 0 },
      ],
    });
    const colors = svc.displayColors(p);
    expect(colors).toHaveLength(1);
    expect(colors[0].name).toBe('Negro');
    expect(colors[0].stock).toBe(8);
    // Usa un variantId con stock para el carrito.
    expect(colors[0].variantId).toBe(1);
  });

  it('fusiona mismo color en distinta mayúscula (AMARILLO + Amarillo)', () => {
    const p = product({
      variants: [
        { id: 1, color: 'AMARILLO', size: null, stock: 2 },
        { id: 2, color: 'Amarillo', size: null, stock: 3 },
      ],
    });
    const colors = svc.displayColors(p);
    expect(colors).toHaveLength(1);
    expect(colors[0].name).toBe('Amarillo'); // normalizado a Tipo Título
    expect(colors[0].stock).toBe(5);
  });

  it('prefiere un variantId con stock al fusionar (primera sin stock)', () => {
    const p = product({
      variants: [
        { id: 10, color: 'Verde', size: null, stock: 0 },
        { id: 11, color: 'Verde', size: null, stock: 6 },
      ],
    });
    const colors = svc.displayColors(p);
    expect(colors).toHaveLength(1);
    expect(colors[0].stock).toBe(6);
    expect(colors[0].variantId).toBe(11);
  });

  it('mantiene las tallas como entradas distintas y fusiona duplicados por talla', () => {
    const p = product({
      variants: [
        { id: 1, color: 'Rojo', size: 'M', stock: 2 },
        { id: 2, color: 'Rojo', size: 'M', stock: 1 }, // duplicado talla M
        { id: 3, color: 'Rojo', size: 'L', stock: 4 },
      ],
    });
    const colors = svc.displayColors(p);
    expect(colors).toHaveLength(2);
    const m = colors.find((c: any) => c.size === 'M');
    const l = colors.find((c: any) => c.size === 'L');
    expect(m.stock).toBe(3);
    expect(l.stock).toBe(4);
  });
});

describe('EcommerceService · descuento por pago en línea', () => {
  it('aplica el % al subtotal solo cuando el pago es en línea', () => {
    // 5% de 100.000 = 5.000
    expect(svc.onlinePaymentDiscount(true, 100000, 5)).toBe(5000);
    // Contra entrega (no online): sin descuento.
    expect(svc.onlinePaymentDiscount(false, 100000, 5)).toBe(0);
  });

  it('sin % configurado no hay descuento', () => {
    expect(svc.onlinePaymentDiscount(true, 100000, 0)).toBe(0);
    expect(svc.onlinePaymentDiscount(true, 100000, null)).toBe(0);
    expect(svc.onlinePaymentDiscount(true, 100000, undefined)).toBe(0);
  });

  it('redondea a pesos y acota el % a [0,100]', () => {
    // 5% de 99.999 = 4999,95 → 5000
    expect(svc.onlinePaymentDiscount(true, 99999, 5)).toBe(5000);
    // % fuera de rango se acota (negativo → 0; >100 → 100 = todo el subtotal).
    expect(svc.onlinePaymentDiscount(true, 100000, -10)).toBe(0);
    expect(svc.onlinePaymentDiscount(true, 100000, 150)).toBe(100000);
  });
});

describe('EcommerceService · aviso de pedido nuevo', () => {
  const ROLES = ['SUPER_ADMIN', 'ADMIN'];

  it('crea notificación (campana) y push al dueño/admins con el detalle', async () => {
    const createForRoles = jest.fn().mockResolvedValue({ count: 1 });
    const sendToCompanyRoles = jest.fn().mockResolvedValue(undefined);
    const s = new EcommerceService(
      {} as any,
      {} as any,
      {} as any,
      { createForRoles } as any,
      { sendToCompanyRoles } as any,
    ) as any;

    await s.notifyNewOrder(7, {
      orderCode: 'ABC-1',
      total: 120000,
      customerName: 'Ana Pérez',
      online: false,
    });

    expect(createForRoles).toHaveBeenCalledWith(
      7,
      ROLES,
      expect.objectContaining({ type: 'NEW_ORDER', url: '/dashboard/orders' }),
    );
    expect(sendToCompanyRoles).toHaveBeenCalledWith(
      7,
      ROLES,
      expect.objectContaining({ tag: 'orders-new', url: '/dashboard/orders' }),
    );
    const body = createForRoles.mock.calls[0][2].body;
    expect(body).toContain('ABC-1');
    expect(body).toContain('Ana Pérez');
    expect(body).toContain('$120.000');
    expect(body).toContain('contra entrega');
  });

  it('en pago en línea el cuerpo lo indica', async () => {
    const createForRoles = jest.fn().mockResolvedValue({ count: 1 });
    const s = new EcommerceService(
      {} as any,
      {} as any,
      {} as any,
      { createForRoles } as any,
      { sendToCompanyRoles: jest.fn().mockResolvedValue(undefined) } as any,
    ) as any;
    await s.notifyNewOrder(3, { orderCode: 'X-9', total: 50000, online: true });
    expect(createForRoles.mock.calls[0][2].body).toContain('pago en línea');
  });

  it('no falla sin companyId ni con deps ausentes', async () => {
    const s = new EcommerceService({} as any, {} as any) as any;
    await expect(
      s.notifyNewOrder(0, { orderCode: 'X', total: 0, online: true }),
    ).resolves.toBeUndefined();
    await expect(
      s.notifyNewOrder(5, { orderCode: 'Y', total: 10, online: false }),
    ).resolves.toBeUndefined();
  });
});
