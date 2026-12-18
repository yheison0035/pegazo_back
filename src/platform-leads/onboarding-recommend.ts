// Motor de recomendacion compartido entre el asistente de alta del REGISTER web
// (admin_europeatvstore/src/config/onboarding.js) y el BOT de WhatsApp. Ambos
// canales arman el CRM del cliente con la MISMA logica: base de modulos por
// vertical + refinamientos de si/no, podando huerfanos. Asi "web + WhatsApp
// crean la cuenta igual" y soporte solo activa (pago).
//
// Espejo de recommendSetup del front. La base de modulos por tipo sale de
// BUSINESS_TYPE_MODULES (misma fuente que usa el CRM para el menu), de modo que
// no se duplica el catalogo. El bot pregunta menos que el wizard: lo que no
// pregunta usa el MISMO valor por defecto que mostraria el wizard (derivado de
// si la vertical ya trae esos modulos).

import { BUSINESS_TYPE_MODULES } from '@/business-types/business-types.seed';
import { pruneOrphanModules } from '@/common/sanitize-modules.util';
import type { LeadProfile } from './conversation-engine';

interface Refinement {
  key: string;
  modules?: string[];
  flag?: string;
  when?: (type: string, base: Set<string>) => boolean;
}

// Mismas reglas y mismo orden que ONBOARDING_REFINEMENTS del front.
export const ONBOARDING_REFINEMENTS: Refinement[] = [
  { key: 'fiado', modules: ['cartera'], when: (_t, m) => m.has('sales') },
  {
    key: 'citas',
    modules: ['services', 'appointments'],
    when: (t) =>
      !['PARQUEADERO', 'GUARDA_CASCOS', 'FINANCIERA', 'INMOBILIARIA'].includes(
        t,
      ),
  },
  {
    key: 'loyalty',
    modules: ['loyalty'],
    flag: 'loyaltyEnabled',
    when: (_t, m) => m.has('customers'),
  },
  {
    key: 'compras',
    modules: ['providers', 'purchases'],
    when: (_t, m) => m.has('inventory'),
  },
  {
    key: 'insumos',
    modules: ['supplies'],
    when: (_t, m) => m.has('inventory'),
  },
  { key: 'cotizaciones', modules: ['quotes'], when: (_t, m) => m.has('sales') },
  {
    key: 'devoluciones',
    modules: ['returns'],
    when: (_t, m) => m.has('sales'),
  },
  {
    key: 'caja',
    modules: ['cash'],
    flag: 'requireCashOpen',
    when: (_t, m) => m.has('sales'),
  },
  { key: 'gastos', modules: ['expenses', 'payables'], when: () => true },
  { key: 'online', flag: 'websiteWanted', when: () => true },
  { key: 'contabilidad', flag: 'accountingEnabled', when: () => true },
];

export interface SetupResult {
  type: string;
  modules: string[];
  config: Record<string, boolean>;
}

export interface SetupAnswers {
  type?: string;
  refinements?: Record<string, boolean>;
}

/** Tipo valido (con base de modulos) o COMERCIO por defecto. */
export function safeType(type?: string): string {
  return type && BUSINESS_TYPE_MODULES[type] ? type : 'COMERCIO';
}

// Nucleo: respuestas -> { type, modules, config }. Identico al del front.
export function recommendSetup(answers: SetupAnswers): SetupResult {
  const type = safeType(answers && answers.type);
  const base = new Set(BUSINESS_TYPE_MODULES[type] || []);
  const set = new Set(base);
  const config: Record<string, boolean> = {};
  const given = (answers && answers.refinements) || {};
  for (const r of ONBOARDING_REFINEMENTS) {
    if (r.when && !r.when(type, base)) continue;
    const def = r.modules ? r.modules.every((m) => base.has(m)) : false;
    const ans = r.key in given ? !!given[r.key] : def;
    if (r.modules) {
      if (ans) r.modules.forEach((m) => set.add(m));
      else r.modules.forEach((m) => set.delete(m));
    }
    if (r.flag && ans) config[r.flag] = true;
  }
  const modules = pruneOrphanModules([...set]);
  return { type, modules, config };
}

// Traduce el perfil que captura el bot de WhatsApp a las respuestas del
// asistente. El bot pregunta menos (vertical + que vende + su mayor dolor), asi
// que solo fija los refinamientos que puede inferir; el resto queda por defecto
// (igual que el wizard cuando el cliente no toca esa pregunta).
export function botProfileToAnswers(p: LeadProfile): SetupAnswers {
  const type = safeType(p.vertical);
  const refinements: Record<string, boolean> = {};
  // Que vende -> agenda de citas (servicios).
  if (p.sells === 'SERVICIOS' || p.sells === 'AMBOS') refinements.citas = true;
  else if (p.sells === 'PRODUCTOS') refinements.citas = false;
  // Mayor dolor -> fiado / tienda online.
  if (p.pain === 'FIAR') refinements.fiado = true;
  if (p.pain === 'VENDER_ONLINE') refinements.online = true;
  return { type, refinements };
}

export function recommendSetupFromProfile(p: LeadProfile): SetupResult {
  return recommendSetup(botProfileToAnswers(p));
}

// Etiquetas amables de cada modulo, ESPEJO de TOGGLEABLE_MODULES del front
// (admin_europeatvstore/src/config/modules.js). Se usan para que el bot anuncie
// los MISMOS modulos reales que vera el cliente al entrar (WelcomeWizard), no una
// lista corta aparte. Si aparece una clave sin etiqueta, se muestra prolija.
const MODULE_LABELS: Record<string, string> = {
  sales: 'Realizar factura (POS)',
  delivered_sales: 'Ventas realizadas',
  cash: 'Caja (abrir/cerrar)',
  cartera: 'Créditos',
  prestamos: 'Préstamos',
  layaway: 'Plan separe (apartados)',
  returns: 'Devoluciones',
  quotes: 'Cotizaciones',
  customers: 'Clientes',
  loyalty: 'Fidelización',
  memberships: 'Membresías',
  services: 'Servicios',
  appointments: 'Citas',
  clinical: 'Historia clínica',
  mesas: 'Mesas (restaurante)',
  kitchen: 'Cocina (KDS)',
  storage: 'Guarda cascos',
  parking: 'Parqueadero',
  inventory: 'Inventario',
  'catalog-web': 'Catálogo web',
  categories: 'Categorías',
  brands: 'Marcas',
  supplies: 'Insumos',
  providers: 'Proveedores',
  purchases: 'Compras',
  expenses: 'Gastos',
  payables: 'Cuentas por pagar',
  'employee-charges': 'Cargos a empleados',
  bank: 'Consignaciones (banco)',
  impuestos: 'Impuestos (IVA)',
  statistics: 'Estadísticas y reportes',
  users: 'Usuarios y roles',
  locals: 'Locales / sedes',
  website: 'Tienda online',
  orders: 'Pedidos de la tienda',
  blog: 'Blog',
  properties: 'Inmuebles',
  'property-owners': 'Propietarios',
  leads: 'Prospectos (embudo)',
};

/** Clave de modulo -> etiqueta amable (prolija si no esta en el mapa). */
export function moduleLabel(key: string): string {
  if (MODULE_LABELS[key]) return MODULE_LABELS[key];
  const s = key.replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Etiquetas de los modulos REALES que tendria el cliente segun su perfil
 *  (los mismos que arma recommendSetupFromProfile y ve el WelcomeWizard). */
export function moduleLabelsFromProfile(p: LeadProfile): string[] {
  return recommendSetupFromProfile(p).modules.map(moduleLabel);
}
