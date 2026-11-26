import { CreditRemindersService } from './credit-reminders.service';

// Venta a crédito de ejemplo (con cronograma de 3 cuotas y cuota inicial).
const makeSale = (over: any = {}) => ({
  id: 10,
  code: 'SALE-123',
  paymentStatus: 'FIADO',
  saleDate: new Date('2026-02-01T12:00:00.000Z'),
  totalAmount: 300000,
  creditInterestAmount: 30000, // recargo
  creditInterestPercent: 10,
  creditDownPayment: 60000, // cuota inicial
  dueDate: new Date('2026-05-01T12:00:00.000Z'),
  customer: { id: 5, name: 'Ana Pérez', email: 'ana@example.com' },
  payments: [{ amount: 60000 }], // la inicial se registró como abono
  installments: [
    { number: 1, dueDate: new Date('2026-03-01T12:00:00.000Z'), amount: 90000 },
    { number: 2, dueDate: new Date('2026-04-01T12:00:00.000Z'), amount: 90000 },
    { number: 3, dueDate: new Date('2026-05-01T12:00:00.000Z'), amount: 90000 },
  ],
  items: [
    {
      quantity: 2,
      subtotal: 200000,
      taxAmount: 0,
      variant: { inventory: { name: 'Taladro' } },
      service: null,
    },
    {
      quantity: 1,
      subtotal: 100000,
      taxAmount: 0,
      variant: null,
      service: { name: 'Instalación' },
    },
  ],
  local: { companyId: 1 },
  ...over,
});

const makeCompany = (over: any = {}) => ({
  id: 1,
  name: 'FerreMax',
  creditRemindersEnabled: true,
  primaryColor: '#123456',
  logo: null,
  email: 'ventas@example.com',
  phone: '3001234567',
  mailHost: null,
  mailFromName: 'FerreMax',
  mailFromEmail: 'no-reply@example.com',
  ...over,
});

const build = (sale: any, company: any) => {
  const prisma: any = {
    sale: { findUnique: jest.fn().mockResolvedValue(sale) },
    company: { findUnique: jest.fn().mockResolvedValue(company) },
  };
  const mail: any = {
    sendCreditCreated: jest.fn().mockResolvedValue({ ok: true, via: 'test' }),
  };
  const svc = new CreditRemindersService(prisma, mail);
  return { svc, prisma, mail };
};

describe('CreditRemindersService.sendCreatedNow', () => {
  it('envía el correo con el detalle completo del crédito en una venta fiado', async () => {
    const { svc, mail } = build(makeSale(), makeCompany());
    await svc.sendCreatedNow(10, { id: 1 });

    expect(mail.sendCreditCreated).toHaveBeenCalledTimes(1);
    const arg = mail.sendCreditCreated.mock.calls[0][0];
    expect(arg.to).toBe('ana@example.com');
    expect(arg.saleCode).toBe('SALE-123');
    expect(arg.total).toBe(300000);
    expect(arg.interestAmount).toBe(30000);
    expect(arg.downPayment).toBe(60000);
    expect(arg.obligation).toBe(330000); // total + recargo
    expect(arg.saldo).toBe(270000); // obligación - abonos (inicial 60000)
    expect(arg.installments).toHaveLength(3);
    expect(arg.items).toEqual([
      { name: 'Taladro', qty: 2, total: 200000 },
      { name: 'Instalación', qty: 1, total: 100000 },
    ]);
  });

  it('no envía si la venta no es fiado', async () => {
    const { svc, mail } = build(
      makeSale({ paymentStatus: 'PAGADA' }),
      makeCompany(),
    );
    await svc.sendCreatedNow(10, { id: 1 });
    expect(mail.sendCreditCreated).not.toHaveBeenCalled();
  });

  it('no envía si el cliente no tiene correo', async () => {
    const { svc, mail } = build(
      makeSale({ customer: { id: 5, name: 'Ana', email: null } }),
      makeCompany(),
    );
    await svc.sendCreatedNow(10, { id: 1 });
    expect(mail.sendCreditCreated).not.toHaveBeenCalled();
  });

  it('no envía si los recordatorios de la empresa están apagados', async () => {
    const { svc, mail } = build(
      makeSale(),
      makeCompany({ creditRemindersEnabled: false }),
    );
    await svc.sendCreatedNow(10, { id: 1 });
    expect(mail.sendCreditCreated).not.toHaveBeenCalled();
  });

  it('nunca lanza aunque el envío del correo falle', async () => {
    const sale = makeSale();
    const prisma: any = {
      sale: { findUnique: jest.fn().mockResolvedValue(sale) },
      company: { findUnique: jest.fn().mockResolvedValue(makeCompany()) },
    };
    const mail: any = {
      sendCreditCreated: jest.fn().mockRejectedValue(new Error('SMTP caído')),
    };
    const svc = new CreditRemindersService(prisma, mail);
    await expect(svc.sendCreatedNow(10, { id: 1 })).resolves.toBeUndefined();
  });

  it('en fiado simple (sin cuotas) usa la fecha de vencimiento y el saldo total', async () => {
    const { svc, mail } = build(
      makeSale({
        creditInterestAmount: 0,
        creditInterestPercent: 0,
        creditDownPayment: 0,
        installments: [],
        payments: [],
      }),
      makeCompany(),
    );
    await svc.sendCreatedNow(10, { id: 1 });
    const arg = mail.sendCreditCreated.mock.calls[0][0];
    expect(arg.installments).toHaveLength(0);
    expect(arg.obligation).toBe(300000);
    expect(arg.saldo).toBe(300000);
    expect(arg.dueDate).toEqual(new Date('2026-05-01T12:00:00.000Z'));
  });
});
