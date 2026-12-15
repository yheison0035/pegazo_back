// Genera el PDF de la factura de una venta con pdfmake (sin navegador headless).
// Usa las 14 fuentes estándar de PDF (Helvetica), así que no requiere archivos
// .ttf ni vfs. Sirve para ventas normales y electrónicas.
// pdfmake 0.3.x exporta un singleton como `module.exports`. Usamos
// `import = require` para obtener la instancia real (no un namespace de
// solo-lectura), de modo que `this` se enlace bien en setFonts/createPdf/etc.
import pdfMake = require('pdfmake');
import type { TDocumentDefinitions } from 'pdfmake/interfaces';

// Registra las fuentes estándar de PDF (no necesitan archivos .ttf/vfs).
// `import * as` conserva el enlace de `this` al singleton de pdfmake.
pdfMake.setFonts({
  Helvetica: {
    normal: 'Helvetica',
    bold: 'Helvetica-Bold',
    italics: 'Helvetica-Oblique',
    bolditalics: 'Helvetica-BoldOblique',
  },
});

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

// La factura no usa imágenes ni recursos externos. Bloqueamos cualquier
// descarga por URL (evita SSRF si algún dato llegara con una URL) y, en local,
// permitimos solo los nombres/archivos de las fuentes estándar que pdfkit
// carga internamente; cualquier otra ruta local queda bloqueada.
pdfMake.setUrlAccessPolicy(() => false);
pdfMake.setLocalAccessPolicy((path: string) => {
  const p = String(path);
  return STANDARD_FONTS.has(p) || /\.afm$/i.test(p);
});

const ORANGE = '#EA5B0C';
const GRAY = '#6b7280';

const cop = (n: any) =>
  '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');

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

export function buildSaleInvoicePdf(sale: any): Promise<Buffer> {
  const company = sale?.local?.company || {};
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

  // Encabezado del documento.
  const title = isElectronic
    ? `FACTURA ELECTRÓNICA DE VENTA${
        sale?.eInvoiceNumber ? `\nNo. ${sale.eInvoiceNumber}` : ''
      }`
    : 'FACTURA DE VENTA';

  // Filas de la tabla de ítems.
  const itemRows = items.map((it: any) => {
    const name =
      it?.variant?.inventory?.name || it?.service?.name || 'Ítem';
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
  if (discountTotal > 0) totalsBody.push(['Descuento', `- ${cop(discountTotal)}`]);

  const customerLines = cust
    ? [
        cust.name ? `Cliente: ${cust.name}` : null,
        cust.document || cust.documentNumber
          ? `Documento: ${cust.document || cust.documentNumber}`
          : null,
        cust.phone ? `Teléfono: ${cust.phone}` : null,
        cust.email ? `Correo: ${cust.email}` : null,
      ].filter(Boolean)
    : ['Cliente: Consumidor final'];

  const dd: TDocumentDefinitions = {
    pageSize: 'A4',
    pageMargins: [40, 40, 40, 50],
    defaultStyle: { font: 'Helvetica', fontSize: 10, color: '#1f2937' },
    content: [
      {
        columns: [
          [
            { text: company.name || 'Tienda', style: 'bizName' },
            company.nit
              ? { text: `NIT: ${company.nit}`, color: GRAY, fontSize: 9 }
              : null,
            sale?.local?.address || company.address
              ? {
                  text: sale?.local?.address || company.address,
                  color: GRAY,
                  fontSize: 9,
                }
              : null,
            company.phone
              ? { text: `Tel: ${company.phone}`, color: GRAY, fontSize: 9 }
              : null,
            company.email
              ? { text: company.email, color: GRAY, fontSize: 9 }
              : null,
          ].filter(Boolean),
          [
            { text: title, style: 'docTitle', alignment: 'right' },
            {
              text: `No. ${sale?.code || ''}`,
              alignment: 'right',
              bold: true,
              margin: [0, 6, 0, 0],
            },
            {
              text: fmtDate(sale?.saleDate),
              alignment: 'right',
              color: GRAY,
              fontSize: 9,
            },
          ],
        ],
      },
      { text: '', margin: [0, 10, 0, 0] },
      {
        canvas: [
          { type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1, lineColor: '#e5e7eb' },
        ],
      },
      {
        text: customerLines.join('\n'),
        margin: [0, 12, 0, 12],
        fontSize: 9,
      },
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
                  { text: r[0], color: GRAY, border: [false, false, false, false] },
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
              ],
            },
            layout: { paddingTop: () => 3, paddingBottom: () => 3 },
          },
        ],
      },
      isElectronic && sale?.eInvoiceStatus
        ? {
            text: `Estado DIAN: ${sale.eInvoiceStatus}`,
            margin: [0, 16, 0, 0],
            color: GRAY,
            fontSize: 9,
          }
        : null,
    ].filter(Boolean) as any,
    footer: {
      text: 'Gracias por tu compra',
      alignment: 'center',
      color: GRAY,
      fontSize: 9,
      margin: [0, 16, 0, 0],
    },
    styles: {
      bizName: { fontSize: 15, bold: true, color: '#111827' },
      docTitle: { fontSize: 12, bold: true, color: ORANGE },
      th: { bold: true, fontSize: 9, color: '#374151' },
    },
  };

  return pdfMake.createPdf(dd).getBuffer();
}
