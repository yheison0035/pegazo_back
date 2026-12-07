import {
  getReceivedEntries,
  sumReceived,
  byMethod,
} from './money-received.util';

// "Dinero recibido" (base caja): ventas de contado pagadas (sin abonos) por su
// total + abonos/iniciales recibidos en la ventana, cualquier método. Lo clave:
// una venta con abonos NUNCA se cuenta por su total → no hay doble conteo.
function makePrisma(contado: any[], abonos: any[]) {
  return {
    sale: { findMany: jest.fn().mockResolvedValue(contado) },
    salePayment: { findMany: jest.fn().mockResolvedValue(abonos) },
  } as any;
}

const scope = {
  companyId: 1,
  localFilter: {},
  start: new Date('2026-12-07T00:00:00Z'),
  end: new Date('2026-12-08T00:00:00Z'),
};

describe('money-received · getReceivedEntries', () => {
  it('cuenta contado por su total y abonos por su monto (sin doble conteo)', async () => {
    const prisma = makePrisma(
      [
        // Contado puro (sin abonos): cuenta por total.
        {
          id: 1,
          totalAmount: 100,
          paymentMethod: 'EFECTIVO',
          user: { name: 'Ana' },
          payments: [],
        },
        // Venta con abonos (p.ej. crédito): NO debe contarse por su total.
        {
          id: 2,
          totalAmount: 500,
          paymentMethod: 'TARJETA',
          user: { name: 'Ana' },
          payments: [{ id: 9 }],
        },
      ],
      [
        // Abono inicial del separe (sale 5) en transferencia.
        {
          amount: 30,
          method: 'TRANSFERENCIA',
          saleId: 5,
          createdBy: { name: 'Beto' },
          sale: { user: { name: 'Beto' } },
        },
        // Cuota inicial del crédito (sale 2) en efectivo.
        {
          amount: 80,
          method: 'EFECTIVO',
          saleId: 2,
          createdBy: null,
          sale: { user: { name: 'Ana' } },
        },
      ],
    );

    const entries = await getReceivedEntries(prisma, scope);
    // Contado id1 (100) + abono 30 + abono 80. La venta 2 (total 500) NO entra
    // por su total (tiene abonos): solo su abono de 80.
    expect(entries).toHaveLength(3);
    expect(sumReceived(entries)).toBe(210);
    // El total 500 de la venta a crédito no aparece.
    expect(entries.some((e) => e.amount === 500)).toBe(false);
  });

  it('desglosa por método sumando contado y abonos', async () => {
    const prisma = makePrisma(
      [
        {
          id: 1,
          totalAmount: 100,
          paymentMethod: 'EFECTIVO',
          user: { name: 'Ana' },
          payments: [],
        },
      ],
      [
        {
          amount: 80,
          method: 'EFECTIVO',
          saleId: 2,
          createdBy: { name: 'Ana' },
          sale: { user: { name: 'Ana' } },
        },
        {
          amount: 25,
          method: 'TRANSFERENCIA',
          saleId: 3,
          createdBy: { name: 'Ana' },
          sale: { user: { name: 'Ana' } },
        },
      ],
    );
    const m = byMethod(await getReceivedEntries(prisma, scope));
    expect(m.EFECTIVO).toBe(180); // 100 contado + 80 abono
    expect(m.TRANSFERENCIA).toBe(25);
  });

  it('atribuye el abono a quien lo registró (createdBy); si no, al asesor de la venta', async () => {
    const prisma = makePrisma(
      [],
      [
        {
          amount: 40,
          method: 'EFECTIVO',
          saleId: 2,
          createdBy: { name: 'Cajero1' },
          sale: { user: { name: 'Vendedor9' } },
        },
        {
          amount: 10,
          method: 'EFECTIVO',
          saleId: 3,
          createdBy: null,
          sale: { user: { name: 'Vendedor9' } },
        },
      ],
    );
    const entries = await getReceivedEntries(prisma, scope);
    expect(entries.find((e) => e.amount === 40)?.userName).toBe('Cajero1');
    expect(entries.find((e) => e.amount === 10)?.userName).toBe('Vendedor9');
  });

  it('sin movimientos devuelve total 0', async () => {
    const prisma = makePrisma([], []);
    expect(sumReceived(await getReceivedEntries(prisma, scope))).toBe(0);
  });

  // Escenario real: un día con una venta NORMAL, un PLAN SEPARE y un CRÉDITO.
  //  A — Contado $100.000 efectivo (PAGADA, sin abonos).
  //  B — Plan separe total $300.000, inicial $50.000 transferencia (NO es PAGADA;
  //      solo su inicial es un abono).
  //  C — Crédito total $200.000, cuota inicial $80.000 efectivo (FIADO; su inicial
  //      es un abono).
  // Dinero recibido = 100.000 + 50.000 + 80.000 = 230.000 (NO los totales de B/C).
  it('día mixto (normal + separe + crédito): recibido = contado + iniciales', async () => {
    const prisma = makePrisma(
      [
        // Solo la venta de CONTADO llega como PAGADA sin abonos.
        {
          id: 1,
          totalAmount: 100000,
          paymentMethod: 'EFECTIVO',
          user: { name: 'Ana' },
          payments: [],
        },
      ],
      [
        // Inicial del separe (venta B).
        {
          amount: 50000,
          method: 'TRANSFERENCIA',
          saleId: 2,
          createdBy: { name: 'Ana' },
          sale: { user: { name: 'Ana' } },
        },
        // Cuota inicial del crédito (venta C).
        {
          amount: 80000,
          method: 'EFECTIVO',
          saleId: 3,
          createdBy: { name: 'Ana' },
          sale: { user: { name: 'Ana' } },
        },
      ],
    );
    const entries = await getReceivedEntries(prisma, scope);

    // Dinero recibido del día.
    expect(sumReceived(entries)).toBe(230000);
    // Por medio de pago: efectivo 100k (contado) + 80k (inicial crédito) = 180k.
    const m = byMethod(entries);
    expect(m.EFECTIVO).toBe(180000);
    expect(m.TRANSFERENCIA).toBe(50000);
    // Los totales de separe (300k) y crédito (200k) NO se cuentan como recibido.
    expect(entries.some((e) => e.amount === 300000 || e.amount === 200000)).toBe(
      false,
    );
  });

  // Abono POSTERIOR de un separe: entra al dinero recibido del DÍA del abono.
  it('abono posterior de separe cuenta el día en que se paga', async () => {
    // Ese día no hubo ventas de contado; solo el abono del separe.
    const prisma = makePrisma(
      [],
      [
        {
          amount: 70000,
          method: 'EFECTIVO',
          saleId: 2,
          createdBy: { name: 'Ana' },
          sale: { user: { name: 'Ana' } },
        },
      ],
    );
    expect(sumReceived(await getReceivedEntries(prisma, scope))).toBe(70000);
  });
});
