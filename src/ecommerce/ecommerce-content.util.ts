// Contenido enriquecido de la TIENDA ONLINE por producto (Inventory.ecommerceContent).
// Editable por el dueño; opcional. Si queda vacío se guarda NULL y la ficha online
// funciona igual que siempre. Este util SANEA la entrada (tipos, longitudes y solo
// URLs http(s)) para que lo que se guarda y se devuelve a la tienda sea seguro de
// renderizar (se pinta en <img>/<video> y textos).

export interface UsageBlock {
  type: 'image' | 'video';
  url: string;
  title?: string;
  text?: string;
}

export interface FaqItem {
  q: string; // pregunta
  a: string; // respuesta
  open?: boolean; // abierta por defecto en el acordeón (máximo una)
}

export interface EcommerceContent {
  featured?: boolean; // "producto estrella" (sección destacada de la tienda)
  warranty?: string; // ej. "6 meses de garantía"
  highlights?: string[]; // viñetas llamativas (para pauta)
  usage?: UsageBlock[]; // bloques "cómo se usa" (imagen/video + título + texto)
  faq?: FaqItem[]; // preguntas frecuentes del producto (FAQPage para Google)
}

const MAX_HIGHLIGHTS = 12;
const MAX_USAGE = 12;
const MAX_FAQ = 20;

function cleanStr(v: any, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

// Solo URLs http(s) (las de Cloudinary lo son). Evita javascript:, data:, etc.
function safeUrl(v: any): string | null {
  const s = cleanStr(v, 600);
  return /^https?:\/\//i.test(s) ? s : null;
}

export function sanitizeEcommerceContent(input: any): EcommerceContent | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;

  const out: EcommerceContent = {};

  if (input.featured === true) out.featured = true;

  const warranty = cleanStr(input.warranty, 120);
  if (warranty) out.warranty = warranty;

  if (Array.isArray(input.highlights)) {
    const hs = input.highlights
      .map((h: any) => cleanStr(h, 160))
      .filter(Boolean)
      .slice(0, MAX_HIGHLIGHTS);
    if (hs.length) out.highlights = hs;
  }

  if (Array.isArray(input.usage)) {
    const us: UsageBlock[] = [];
    for (const b of input.usage) {
      if (!b || typeof b !== 'object') continue;
      const url = safeUrl(b.url);
      if (!url) continue;
      const block: UsageBlock = {
        type: b.type === 'video' ? 'video' : 'image',
        url,
      };
      const title = cleanStr(b.title, 120);
      if (title) block.title = title;
      const text = cleanStr(b.text, 600);
      if (text) block.text = text;
      us.push(block);
      if (us.length >= MAX_USAGE) break;
    }
    if (us.length) out.usage = us;
  }

  if (Array.isArray(input.faq)) {
    const fs: FaqItem[] = [];
    let openUsed = false; // solo UNA FAQ puede quedar abierta por defecto
    for (const item of input.faq) {
      if (!item || typeof item !== 'object') continue;
      const q = cleanStr(item.q, 200);
      const a = cleanStr(item.a, 1200);
      if (!q || !a) continue; // una FAQ necesita pregunta Y respuesta
      const faqItem: FaqItem = { q, a };
      if (item.open === true && !openUsed) {
        faqItem.open = true;
        openUsed = true;
      }
      fs.push(faqItem);
      if (fs.length >= MAX_FAQ) break;
    }
    if (fs.length) out.faq = fs;
  }

  // Si no quedó nada útil, NULL (no guardamos un objeto vacío ruidoso).
  return Object.keys(out).length ? out : null;
}

// ¿El producto está marcado como "estrella"? (tolerante a null/forma vieja)
export function isFeatured(content: any): boolean {
  return !!(content && typeof content === 'object' && content.featured === true);
}
