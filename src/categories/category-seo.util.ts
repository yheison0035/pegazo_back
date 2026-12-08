/**
 * Texto SEO por categoría (componente "categorySeo"). Se guarda en
 * `Category.seoContent` como { metaTitle?, metaDescription?, intro?, body? }.
 *   - metaTitle / metaDescription: para el <head> (no visibles en la página).
 *   - intro: texto corto ARRIBA del listado de productos.
 *   - body: texto SEO extenso AL PIE de la categoría (admite HTML básico, igual
 *     que las descripciones de producto, porque lo escribe el dueño en su CRM).
 */

export interface CategorySeoContent {
  metaTitle?: string;
  metaDescription?: string;
  intro?: string;
  body?: string;
}

const MAX_META_TITLE = 70;
const MAX_META_DESC = 320;
const MAX_INTRO = 800;
const MAX_BODY = 8000;

function cleanStr(v: any, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

// Quita <script>/<style> y manejadores on*; conserva HTML de formato básico.
function cleanHtml(v: any, max: number): string {
  let s = cleanStr(v, max);
  if (!s) return '';
  s = s
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '');
  return s.trim();
}

export function sanitizeCategorySeo(input: any): CategorySeoContent | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;

  const out: CategorySeoContent = {};

  const metaTitle = cleanStr(input.metaTitle, MAX_META_TITLE);
  if (metaTitle) out.metaTitle = metaTitle;

  const metaDescription = cleanStr(input.metaDescription, MAX_META_DESC);
  if (metaDescription) out.metaDescription = metaDescription;

  const intro = cleanStr(input.intro, MAX_INTRO);
  if (intro) out.intro = intro;

  const body = cleanHtml(input.body, MAX_BODY);
  if (body) out.body = body;

  return Object.keys(out).length ? out : null;
}
