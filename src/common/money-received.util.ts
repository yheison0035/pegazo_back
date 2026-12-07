// "Dinero recibido" (base caja) en una ventana de tiempo. A diferencia de sumar
// el total de las ventas, aquí se cuenta lo que REALMENTE entró: las ventas de
// contado pagadas (sin abonos) por su total, MÁS los abonos/cuotas iniciales
// recibidos en la ventana (plan separe, cuota inicial de crédito y abonos de
// fiado), de CUALQUIER método de pago.
//
// Evita el doble conteo: una venta con abonos (separe/crédito/fiado) nunca se
// cuenta por su total; aporta solo lo abonado. Una venta de contado (sin abonos)
// se cuenta por su total. Así, una venta a crédito que se termina de pagar no
// duplica (tiene abonos → no entra como contado).

export interface MoneyReceivedScope {
  companyId: number;
  // Filtro Prisma sobre `localId` (ej. { localId: 5 } o { localId: { in: [...] } }
  // o {} para todas las sedes accesibles). Se aplica a la venta.
  localFilter?: any;
  start: Date;
  end: Date; // exclusivo
}

export interface ReceivedEntry {
  amount: number;
  method: string; // PaymentMethod (efectivo, transferencia, etc.)
  userName: string; // asesor al que se atribuye
  saleId: number;
  kind: 'contado' | 'abono';
}

const EXCLUDED_SALE_STATUS = ['CANCELADA', 'DEVUELTA', 'RECHAZADA'];

// Devuelve las "entradas de dinero" de la ventana, una por venta de contado y
// una por abono. El total y los desgloses (por método / por asesor) los arma
// quien llama, sumando `amount`.
export async function getReceivedEntries(
  prisma: any,
  scope: MoneyReceivedScope,
): Promise<ReceivedEntry[]> {
  const { companyId, start, end } = scope;
  const localFilter = scope.localFilter || {};

  // (1) CONTADO: ventas pagadas en la ventana que NO tienen abonos → su total
  // entró completo ese día. Se excluyen las anuladas/devueltas.
  const contadoSales = await prisma.sale.findMany({
    where: {
      local: { companyId },
      ...localFilter,
      saleDate: { gte: start, lt: end },
      paymentStatus: 'PAGADA',
      saleStatus: { notIn: EXCLUDED_SALE_STATUS },
    },
    select: {
      id: true,
      totalAmount: true,
      paymentMethod: true,
      user: { select: { name: true } },
      payments: { select: { id: true }, take: 1 },
    },
  });

  const entries: ReceivedEntry[] = [];
  for (const s of contadoSales) {
    if (s.payments.length > 0) continue; // tiene abonos → se cuenta por abonos
    entries.push({
      amount: Number(s.totalAmount) || 0,
      method: s.paymentMethod || 'OTROS',
      userName: s.user?.name || 'SIN ASESOR',
      saleId: s.id,
      kind: 'contado',
    });
  }

  // (2) ABONOS: pagos parciales recibidos en la ventana (inicial de separe,
  // cuota inicial de crédito, abonos de fiado), cualquier método. Se atribuyen
  // al asesor que los registró. Se excluyen los de ventas anuladas/devueltas.
  const abonos = await prisma.salePayment.findMany({
    where: {
      companyId,
      paidAt: { gte: start, lt: end },
      sale: {
        ...localFilter,
        saleStatus: { notIn: EXCLUDED_SALE_STATUS },
      },
    },
    select: {
      amount: true,
      method: true,
      saleId: true,
      createdBy: { select: { name: true } },
      sale: { select: { user: { select: { name: true } } } },
    },
  });

  for (const p of abonos) {
    entries.push({
      amount: Number(p.amount) || 0,
      method: p.method || 'OTROS',
      userName: p.createdBy?.name || p.sale?.user?.name || 'SIN ASESOR',
      saleId: p.saleId,
      kind: 'abono',
    });
  }

  return entries;
}

// Suma total de las entradas.
export function sumReceived(entries: ReceivedEntry[]): number {
  return Math.round(entries.reduce((a, e) => a + e.amount, 0) * 100) / 100;
}

// Desglose por método de pago: { EFECTIVO: 120000, ... }.
export function byMethod(entries: ReceivedEntry[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of entries) out[e.method] = (out[e.method] || 0) + e.amount;
  for (const k of Object.keys(out)) out[k] = Math.round(out[k] * 100) / 100;
  return out;
}
