import { SalesService } from './sales.service';

// Al cancelar/eliminar un pedido de la TIENDA ONLINE, el stock debe volver al
// MISMO sitio del que se descontó: al bucket online (Inventory.onlineStock) si el
// producto lo maneja, o al stock real de la variante si no. Antes solo se
// restauraba la variante, por lo que el bucket online quedaba sin devolver.
function makeSvc(stockIncrement = jest.fn()) {
  return new SalesService(
    {} as any,
    { increment: stockIncrement } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  ) as any;
}

describe('SalesService · restauración de stock (bucket de tienda online)', () => {
  it('pedido ecommerce con bucket online: restaura onlineStock, no la variante', async () => {
    const stockIncrement = jest.fn();
    const inventoryUpdate = jest.fn().mockResolvedValue({});
    const tx = {
      inventoryVariant: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ inventory: { id: 799, onlineStock: 9 } }),
      },
      inventory: { update: inventoryUpdate },
    };
    const svc = makeSvc(stockIncrement);

    await svc.restoreItemStock(tx, 1226, 1, true);

    expect(inventoryUpdate).toHaveBeenCalledWith({
      where: { id: 799 },
      data: { onlineStock: { increment: 1 } },
    });
    expect(stockIncrement).not.toHaveBeenCalled();
  });

  it('pedido ecommerce con bucket POR COLOR: restaura el onlineStock de la variante', async () => {
    const stockIncrement = jest.fn();
    const variantUpdate = jest.fn().mockResolvedValue({});
    const inventoryUpdate = jest.fn();
    const tx = {
      inventoryVariant: {
        findUnique: jest.fn().mockResolvedValue({
          onlineStock: 4,
          inventory: { id: 799, onlineStock: null },
        }),
        update: variantUpdate,
      },
      inventory: { update: inventoryUpdate },
    };
    const svc = makeSvc(stockIncrement);

    await svc.restoreItemStock(tx, 1226, 2, true);

    expect(variantUpdate).toHaveBeenCalledWith({
      where: { id: 1226 },
      data: { onlineStock: { increment: 2 } },
    });
    expect(inventoryUpdate).not.toHaveBeenCalled();
    expect(stockIncrement).not.toHaveBeenCalled();
  });

  it('pedido ecommerce sin bucket (onlineStock null): restaura la variante real', async () => {
    const stockIncrement = jest.fn();
    const tx = {
      inventoryVariant: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ inventory: { id: 5, onlineStock: null } }),
      },
      inventory: { update: jest.fn() },
    };
    const svc = makeSvc(stockIncrement);

    await svc.restoreItemStock(tx, 10, 2, true);

    expect(stockIncrement).toHaveBeenCalledWith(10, 2, tx);
    expect(tx.inventory.update).not.toHaveBeenCalled();
  });

  it('venta física (no ecommerce): siempre restaura la variante real', async () => {
    const stockIncrement = jest.fn();
    const tx = {
      inventoryVariant: { findUnique: jest.fn() },
      inventory: { update: jest.fn() },
    };
    const svc = makeSvc(stockIncrement);

    await svc.restoreItemStock(tx, 10, 3, false);

    expect(stockIncrement).toHaveBeenCalledWith(10, 3, tx);
    expect(tx.inventoryVariant.findUnique).not.toHaveBeenCalled();
  });
});
