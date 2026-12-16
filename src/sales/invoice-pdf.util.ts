// Genera el PDF de la factura de una venta con pdfmake (sin navegador headless).
// Usa las 14 fuentes estándar de PDF (Helvetica), así que no requiere archivos
// .ttf ni vfs. Sirve para ventas normales y electrónicas.
//
// Replica EXACTAMENTE los datos que imprime la factura POS
// (src/utils/printInvoice.js del CRM): logo, datos de la empresa/local, régimen
// de IVA, sello de factura/plan separe, forma y método de pago, efectivo
// recibido y cambio, vendedor, cliente, detalle de ítems, totales (base + IVA o
// subtotal, descuento, total, abonado/saldo), observaciones, QR de verificación
// y pie legal. La marca (logo/NIT/etc.) la resuelve el servicio antes de llamar
// (regla multi-sede) y se pasa en `opts`.
//
// pdfmake 0.3.x exporta un singleton como `module.exports`. Usamos
// `import = require` para obtener la instancia real (no un namespace de
// solo-lectura), de modo que `this` se enlace bien en setFonts/createPdf/etc.
import type { TDocumentDefinitions } from 'pdfmake/interfaces';

// Las 14 fuentes estándar de PDF; pdfkit las resuelve por nombre internamente.
const STANDARD_FONTS = new Set([
  'Courier',
  'Courier-Bold',
  'Courier-Oblique',
  'Courier-BoldOblique',
  'Helvetica',
  'Helvetica-Bold',
  'Helvetica-Oblique',
  'Helvetica-BoldOblique',
  'Times-Roman',
  'Times-Bold',
  'Times-Italic',
  'Times-BoldItalic',
  'Symbol',
  'ZapfDingbats',
]);

// Carga pdfmake de forma PEREZOSA (require en caliente, configurado una sola
// vez). Importar este módulo ya no carga pdfmake/fontkit al evaluarse: fontkit
// es ESM y rompía la CARGA de las pruebas que importan el servicio de ventas
// (Jest no parsea ESM de node_modules). El PDF se genera igual en producción:
// la instancia se crea en la primera factura y se reutiliza.
let pdfMakeInstance: typeof import('pdfmake') | null = null;
function getPdfMake(): typeof import('pdfmake') {
  if (pdfMakeInstance) return pdfMakeInstance;
  // pdfmake 0.3.x exporta un singleton como `module.exports`; `require` da la
  // instancia real (no un namespace de solo-lectura), para que `this` se enlace
  // bien en setFonts/createPdf/etc. `typeof import(...)` es solo tipo (no carga
  // el módulo al evaluar este archivo; la carga real ocurre en el require).
  const pdfMake: typeof import('pdfmake') =
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('pdfmake');

  // Registra las fuentes estándar de PDF (no necesitan archivos .ttf/vfs).
  pdfMake.setFonts({
    Helvetica: {
      normal: 'Helvetica',
      bold: 'Helvetica-Bold',
      italics: 'Helvetica-Oblique',
      bolditalics: 'Helvetica-BoldOblique',
    },
  });

  // Bloqueamos cualquier descarga por URL (evita SSRF si algún dato llegara con
  // una URL). Las imágenes (logo y QR) se pasan ya como data URI base64,
  // resueltas por el servicio; no requieren acceso por URL ni a disco. En local,
  // permitimos solo los nombres/archivos de las fuentes estándar que pdfkit carga.
  pdfMake.setUrlAccessPolicy(() => false);
  pdfMake.setLocalAccessPolicy((path: string) => {
    const p = String(path);
    return STANDARD_FONTS.has(p) || /\.afm$/i.test(p);
  });

  pdfMakeInstance = pdfMake;
  return pdfMakeInstance;
}

const ORANGE = '#EA5B0C';
const GRAY = '#6b7280';
const INK = '#111827';

const cop = (n: any) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');

const fmtDate = (d: any) => {
  try {
    return new Date(d).toLocaleString('es-CO', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
};

const hidePlaceholder = (c?: string | null) =>
  c && !['ÚNICO', 'UNICO', 'GENERAL'].includes(String(c).toUpperCase())
    ? c
    : null;

export interface InvoicePdfBrand {
  name?: string | null;
  logo?: string | null;
  nit?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
}

export interface InvoicePdfOptions {
  // Marca ya resuelta por el servicio (regla multi-sede: local vs empresa).
  brand?: InvoicePdfBrand;
  // Logo y QR ya descargados y convertidos a data URI base64 (o null si falló).
  logoDataUri?: string | null;
  qrDataUri?: string | null;
  // Régimen de IVA de la empresa/venta (true = responsable de IVA).
  responsableIVA?: boolean | null;
  // Nombre del vendedor (sale.user.name).
  sellerName?: string | null;
  // Plan separe: abonado y saldo pendiente (si se conocen).
  paid?: number | null;
  saldo?: number | null;
}

export function buildSaleInvoicePdf(
  sale: any,
  opts: InvoicePdfOptions = {},
): Promise<Buffer> {
  const brand = opts.brand || {};
  const cust = sale?.customer || sale?.ecommerceCustomer || null;
  const items = sale?.items || [];

  const taxTotal = Number(sale?.taxTotal) || 0;
  const total = Number(sale?.totalAmount) || 0;
  const subtotal = sale?.subtotal != null ? Number(sale.subtotal) : total;
  const discountTotal = items.reduce(
    (a: number, i: any) => a + (Number(i?.discount) || 0),
    0,
  );
  const showTax = taxTotal > 0;
  const isElectronic = sale?.invoiceType === 'ELECTRONICA';

  // Régimen de IVA (igual que el POS): venta > empresa > "hay IVA cobrado".
  const responsableIVA =
    opts.responsableIVA != null ? opts.responsableIVA : showTax;
  const regimenText = responsableIVA
    ? 'Responsable de IVA'
    : 'No responsable de IVA';

  // Forma de pago (igual que el POS).
  const isLayaway = sale?.paymentStatus === 'PLAN_SEPARE';
  const isCredito = sale?.paymentStatus === 'FIADO';
  const formaPago = isLayaway ? 'Plan separe' : isCredito ? 'Crédito' : 'Contado';

  // Efectivo recibido y cambio (solo ventas en efectivo con recibido guardado).
  const cashReceived = Number(sale?.cashReceived) || 0;
  const showCash = sale?.paymentMethod === 'EFECTIVO' && cashReceived > 0;
  const changeDue = showCash ? Math.max(0, cashReceived - total) : 0;

  // Plan separe: abonado / saldo pendiente.
  const paid = Number(opts.paid) || 0;
  const saldo =
    opts.saldo != null ? Number(opts.saldo) : Math.max(0, total - paid);

  // Sello del comprobante.
  const stamp = isLayaway
    ? 'PLAN SEPARE'
    : isElectronic
      ? 'FACTURA ELECTRÓNICA DE VENTA'
      : 'FACTURA DE VENTA';

  // Filas de la tabla de ítems.
  const itemRows = items.map((it: any) => {
    const name = it?.variant?.inventory?.name || it?.service?.name || 'Ítem';
    const color = hidePlaceholder(it?.variant?.color);
    const disc = Number(it?.discount) || 0;
    const label = [
      { text: name, bold: true },
      color ? { text: `\n${color}`, color: GRAY, fontSize: 8 } : null,
      disc > 0
        ? { text: `\nDescuento ${cop(disc)}`, color: ORANGE, fontSize: 8 }
        : null,
    ].filter(Boolean);
    return [
      { text: label },
      { text: String(it?.quantity ?? ''), alignment: 'center' },
      { text: cop(it?.price), alignment: 'right' },
      { text: cop(it?.subtotal), alignment: 'right', bold: true },
    ];
  });

  // Bloque de totales.
  const totalsBody: any[] = [];
  if (showTax) {
    totalsBody.push(['Base gravable', cop(subtotal)]);
    totalsBody.push(['IVA', cop(taxTotal)]);
  } else {
    totalsBody.push(['Subtotal', cop(total)]);
  }
  if (discountTotal > 0)
    totalsBody.push(['Descuento', `- ${cop(discountTotal)}`]);

  // Datos del cliente.
  const custName = cust?.name || null;
  const custDoc = cust ? cust.document || cust.documentNumber : null;
  const custAddr = cust?.address || null;
  const custCity = cust?.city || null;
  const custPhone = cust?.phone || null;
  const custEmail = cust?.email || null;
  const customerLines = cust
    ? [
        custName ? `Cliente: ${custName}` : null,
        custDoc ? `Documento: ${custDoc}` : null,
        custAddr ? `Dirección: ${custAddr}` : null,
        custCity ? `Ciudad: ${custCity}` : null,
        custPhone ? `Teléfono: ${custPhone}` : null,
        custEmail ? `Correo: ${custEmail}` : null,
      ].filter(Boolean)
    : ['Cliente: Consumidor final'];

  // Líneas de "clave: valor" para la cabecera de la venta.
  const kv = (k: string, v: string) => ({
    columns: [
      { text: k, color: GRAY, fontSize: 9, width: 120 },
      { text: v, fontSize: 9, bold: true, width: '*', alignment: 'right' },
    ],
    margin: [0, 1, 0, 1] as [number, number, number, number],
  });

  const metaLines: any[] = [
    kv('N° de factura', String(sale?.code || '—')),
  ];
  if (isElectronic && sale?.eInvoiceNumber)
    metaLines.push(kv('N° electrónica', String(sale.eInvoiceNumber)));
  metaLines.push(kv('Fecha', fmtDate(sale?.saleDate || sale?.createdAt)));
  metaLines.push(kv('Forma de pago', formaPago));
  metaLines.push(kv('Método de pago', sale?.paymentMethod || '—'));
  if (showCash) {
    metaLines.push(kv('Efectivo recibido', cop(cashReceived)));
    metaLines.push(kv('Cambio', cop(changeDue)));
  }
  metaLines.push(kv('Vendedor', opts.sellerName || '—'));

  // Encabezado de la empresa (centrado, estilo recibo).
  const headerStack: any[] = [];
  if (opts.logoDataUri) {
    headerStack.push({
      image: opts.logoDataUri,
      fit: [140, 90],
      alignment: 'center',
      margin: [0, 0, 0, 8],
    });
  }
  headerStack.push({
    text: brand.name || 'Tienda',
    style: 'bizName',
    alignment: 'center',
  });
  if (brand.nit)
    headerStack.push({
      text: `NIT: ${brand.nit}`,
      alignment: 'center',
      color: GRAY,
      fontSize: 9,
    });
  if (brand.address)
    headerStack.push({
      text: brand.address,
      alignment: 'center',
      color: GRAY,
      fontSize: 9,
    });
  if (brand.phone)
    headerStack.push({
      text: `Tel: +57 ${brand.phone}`,
      alignment: 'center',
      color: GRAY,
      fontSize: 9,
    });
  if (brand.email)
    headerStack.push({
      text: brand.email,
      alignment: 'center',
      color: GRAY,
      fontSize: 9,
    });
  headerStack.push({
    text: regimenText,
    alignment: 'center',
    color: GRAY,
    fontSize: 8,
    margin: [0, 2, 0, 0],
  });

  const dd: TDocumentDefinitions = {
    pageSize: 'A4',
    pageMargins: [40, 40, 40, 60],
    defaultStyle: { font: 'Helvetica', fontSize: 10, color: '#1f2937' },
    content: [
      ...headerStack,
      // Sello del comprobante.
      {
        table: {
          widths: ['*'],
          body: [[{ text: stamp, style: 'stamp', alignment: 'center' }]],
        },
        layout: {
          hLineWidth: () => 1,
          vLineWidth: () => 1,
          hLineColor: () => ORANGE,
          vLineColor: () => ORANGE,
          paddingTop: () => 5,
          paddingBottom: () => 5,
        },
        margin: [120, 14, 120, 10],
      },
      // Cabecera de la venta (factura, fecha, pago, vendedor).
      {
        stack: metaLines,
        margin: [0, 0, 0, 6],
      },
      {
        canvas: [
          {
            type: 'line',
            x1: 0,
            y1: 0,
            x2: 515,
            y2: 0,
            lineWidth: 0.6,
            lineColor: '#e5e7eb',
          },
        ],
      },
      // Datos del cliente.
      {
        text: customerLines.join('\n'),
        margin: [0, 10, 0, 10],
        fontSize: 9,
      },
      // Detalle de ítems.
      {
        table: {
          headerRows: 1,
          widths: ['*', 40, 70, 70],
          body: [
            [
              { text: 'Descripción', style: 'th' },
              { text: 'Cant.', style: 'th', alignment: 'center' },
              { text: 'Precio', style: 'th', alignment: 'right' },
              { text: 'Subtotal', style: 'th', alignment: 'right' },
            ],
            ...itemRows,
          ],
        },
        layout: {
          hLineWidth: (i: number, node: any) =>
            i === 0 || i === 1 || i === node.table.body.length ? 0.8 : 0.4,
          hLineColor: () => '#e5e7eb',
          vLineWidth: () => 0,
          paddingTop: () => 6,
          paddingBottom: () => 6,
        },
      },
      // Totales.
      {
        columns: [
          { text: '', width: '*' },
          {
            width: 240,
            margin: [0, 14, 0, 0],
            table: {
              widths: ['*', 'auto'],
              body: [
                ...totalsBody.map((r) => [
                  {
                    text: r[0],
                    color: GRAY,
                    border: [false, false, false, false],
                  },
                  {
                    text: r[1],
                    alignment: 'right',
                    border: [false, false, false, false],
                  },
                ]),
                [
                  {
                    text: 'TOTAL',
                    bold: true,
                    fontSize: 12,
                    fillColor: '#fff7ed',
                    border: [false, true, false, false],
                    borderColor: ['', ORANGE, '', ''],
                    margin: [0, 4, 0, 0],
                  },
                  {
                    text: cop(total),
                    bold: true,
                    fontSize: 12,
                    alignment: 'right',
                    fillColor: '#fff7ed',
                    color: ORANGE,
                    border: [false, true, false, false],
                    borderColor: ['', ORANGE, '', ''],
                    margin: [0, 4, 0, 0],
                  },
                ],
                ...(isLayaway
                  ? [
                      [
                        {
                          text: 'Abonado',
                          color: GRAY,
                          border: [false, false, false, false],
                          margin: [0, 2, 0, 0],
                        },
                        {
                          text: cop(paid),
                          alignment: 'right',
                          bold: true,
                          color: INK,
                          border: [false, false, false, false],
                          margin: [0, 2, 0, 0],
                        },
                      ],
                      [
                        {
                          text: 'Saldo pendiente',
                          bold: true,
                          border: [false, false, false, false],
                        },
                        {
                          text: cop(saldo),
                          alignment: 'right',
                          bold: true,
                          color: ORANGE,
                          border: [false, false, false, false],
                        },
                      ],
                    ]
                  : []),
              ],
            },
            layout: { paddingTop: () => 3, paddingBottom: () => 3 },
          },
        ],
      },
      // Estado DIAN (electrónica).
      isElectronic && sale?.eInvoiceStatus
        ? {
            text: `Estado DIAN: ${sale.eInvoiceStatus}`,
            margin: [0, 14, 0, 0],
            color: GRAY,
            fontSize: 9,
          }
        : null,
      // Observaciones.
      sale?.notes
        ? {
            stack: [
              { text: 'Observaciones', style: 'th', margin: [0, 14, 0, 2] },
              { text: String(sale.notes), fontSize: 9, color: '#374151' },
            ],
          }
        : null,
      // QR de verificación.
      opts.qrDataUri
        ? {
            stack: [
              {
                image: opts.qrDataUri,
                width: 110,
                alignment: 'center',
                margin: [0, 18, 0, 4],
              },
              {
                text: 'Verifica tu factura en pegazo.co',
                alignment: 'center',
                color: GRAY,
                fontSize: 8,
              },
            ],
          }
        : null,
    ].filter(Boolean) as any,
    footer: {
      text: isCredito
        ? 'Este documento se asimila en todos sus efectos a una letra de cambio de conformidad con el Art. 774 del código de comercio.'
        : 'Gracias por tu compra.',
      alignment: 'center',
      color: GRAY,
      fontSize: 8,
      margin: [40, 10, 40, 0],
    },
    styles: {
      bizName: { fontSize: 15, bold: true, color: INK },
      stamp: { fontSize: 12, bold: true, color: ORANGE },
      th: { bold: true, fontSize: 9, color: '#374151' },
    },
  };

  return getPdfMake().createPdf(dd).getBuffer();
}
