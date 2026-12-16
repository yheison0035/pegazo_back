/**
 * Motor de conversación del bot de captación de Pegazo (embudo comercial de la
 * plataforma, NO el CRM inmobiliario de `leads`).
 *
 * Fase 1: máquina de estados GUIADA (botones/listas estilo bot de banco). Es
 * pura — no depende de la base de datos ni de WhatsApp — para poder probarla
 * sola y para que el transporte (WhatsApp Cloud API) sea solo un adaptador.
 *
 * Fase 2 (después): se inyecta un clasificador con IA en `classifyFreeText`
 * para entender texto libre y objeciones, sin reescribir el flujo.
 *
 * Principio de diseño (por qué se perdía el lead antes): primero se da VALOR,
 * luego se pide UNA sola cosa fácil, con opciones para no hacer escribir.
 */

export const PEGAZO_PRICE_MONTHLY = 150000;

export type Sells = 'PRODUCTOS' | 'SERVICIOS' | 'AMBOS';
export type Locals = 'UNA' | 'VARIAS';
export type Pain =
  | 'INVENTARIO'
  | 'FACTURAR'
  | 'FIAR'
  | 'VENDER_ONLINE'
  | 'EMPLEADOS'
  | 'OTRO';
export type CurrentSystem = 'CUADERNO' | 'EXCEL' | 'OTRO_SISTEMA' | 'NINGUNO';

/** Perfil que vamos capturando del prospecto. */
export interface LeadProfile {
  businessTypeLabel?: string; // lo que eligió o escribió el cliente
  vertical?: string; // vertical de Pegazo mapeado, o 'ATIPICO'
  sells?: Sells;
  locals?: Locals;
  pain?: Pain;
  currentSystem?: CurrentSystem;
  name?: string;
  city?: string;
}

export type Step =
  | 'START'
  | 'ASK_BUSINESS'
  | 'ASK_BUSINESS_OTHER'
  | 'ASK_NAME_NEWTYPE'
  | 'ASK_SELLS'
  | 'ASK_LOCALS'
  | 'ASK_PAIN'
  | 'ASK_CURRENT'
  | 'ASK_NAME'
  | 'ASK_CITY'
  | 'SUMMARY'
  | 'CLOSE_CHOICE'
  | 'DONE'
  | 'HANDOFF';

export interface ConversationState {
  step: Step;
  profile: LeadProfile;
  /** Marcado para que una persona del equipo lo atienda. */
  escalated?: boolean;
  /** Motivo del handoff (perfil atípico, pidió humano, etc.). */
  escalationReason?: string;
}

export interface ReplyOption {
  id: string;
  label: string;
}

export interface BotReply {
  text: string;
  options?: ReplyOption[];
  /** WhatsApp: 'buttons' (<=3) o 'list' (<=10). Se decide por nº de opciones. */
  optionsStyle?: 'buttons' | 'list';
}

export interface EngineResult {
  reply: BotReply;
  state: ConversationState;
  /** true cuando la conversación llegó a un cierre (ganado/handoff). */
  terminal: boolean;
}

/** Entrada del usuario: id de opción elegida (botón/lista) o texto libre. */
export interface UserInput {
  optionId?: string;
  text?: string;
}

// ─────────────────────────────────────────────────────────────────────────
// Catálogo de tipos de negocio que ofrecemos en la lista inicial y su mapeo
// a los verticales reales de Pegazo. 'OTRO' dispara captura de texto libre.
// ─────────────────────────────────────────────────────────────────────────
export const BUSINESS_OPTIONS: {
  id: string;
  label: string;
  vertical: string;
}[] = [
  { id: 'ROPA_CALZADO', label: 'Ropa y calzado', vertical: 'ROPA' },
  { id: 'TIENDA', label: 'Tienda / minimercado', vertical: 'COMERCIO' },
  { id: 'RESTAURANTE', label: 'Restaurante / comida', vertical: 'RESTAURANTE' },
  { id: 'SERVICIOS', label: 'Servicios / barbería', vertical: 'SERVICIOS' },
  { id: 'TECNOLOGIA', label: 'Tecnología / celulares', vertical: 'TECNOLOGIA' },
  { id: 'FERRETERIA', label: 'Ferretería', vertical: 'FERRETERIA' },
  { id: 'INMOBILIARIA', label: 'Inmobiliaria', vertical: 'INMOBILIARIA' },
  { id: 'DISTRIBUCION', label: 'Distribución / mayorista', vertical: 'DISTRIBUCION' },
  { id: 'OTRO', label: 'Mi negocio no está aquí', vertical: 'ATIPICO' },
];

const SELLS_OPTIONS: ReplyOption[] = [
  { id: 'PRODUCTOS', label: 'Productos' },
  { id: 'SERVICIOS', label: 'Servicios' },
  { id: 'AMBOS', label: 'Ambos' },
];

const LOCALS_OPTIONS: ReplyOption[] = [
  { id: 'UNA', label: 'Una sede' },
  { id: 'VARIAS', label: 'Varias sedes' },
];

const PAIN_OPTIONS: ReplyOption[] = [
  { id: 'INVENTARIO', label: 'Descuadre de inventario' },
  { id: 'FACTURAR', label: 'Facturar (DIAN)' },
  { id: 'FIAR', label: 'Fiar / plan separe' },
  { id: 'VENDER_ONLINE', label: 'Vender por internet' },
  { id: 'EMPLEADOS', label: 'Controlar empleados' },
  { id: 'OTRO', label: 'Otra cosa' },
];

const PAIN_OPTIONS_INMOBILIARIA: ReplyOption[] = [
  { id: 'INVENTARIO', label: 'Organizar inmuebles' },
  { id: 'FIAR', label: 'Seguir a los interesados' },
  { id: 'FACTURAR', label: 'Facturar / contratos' },
  { id: 'EMPLEADOS', label: 'Controlar asesores' },
  { id: 'OTRO', label: 'Otra cosa' },
];

const CURRENT_OPTIONS: ReplyOption[] = [
  { id: 'CUADERNO', label: 'Cuaderno / a mano' },
  { id: 'EXCEL', label: 'Excel' },
  { id: 'OTRO_SISTEMA', label: 'Otro sistema' },
  { id: 'NINGUNO', label: 'Nada todavía' },
];

// ─────────────────────────────────────────────────────────────────────────
// Clasificador de texto libre. En Fase 1 es una heurística por palabras clave.
// En Fase 2 se sustituye por una llamada al LLM (platform-ai). Devuelve el id
// de BUSINESS_OPTIONS o null si no reconoce nada (→ ATIPICO / escalar).
// ─────────────────────────────────────────────────────────────────────────
export type FreeTextClassifier = (text: string) => string | null;

const KEYWORDS: { id: string; words: string[] }[] = [
  { id: 'ROPA_CALZADO', words: ['ropa', 'calzado', 'zapato', 'boutique', 'moda', 'tenis'] },
  { id: 'TIENDA', words: ['tienda', 'minimercado', 'supermercado', 'granero', 'abarrotes', 'miscelanea'] },
  { id: 'RESTAURANTE', words: ['restaurante', 'comida', 'asadero', 'pizzeria', 'cafeteria', 'bar', 'comidas'] },
  { id: 'SERVICIOS', words: ['barberia', 'peluqueria', 'spa', 'salon', 'estetica', 'servicio', 'uñas', 'barber'] },
  { id: 'TECNOLOGIA', words: ['celular', 'tecnologia', 'computador', 'electronica', 'accesorio'] },
  { id: 'FERRETERIA', words: ['ferreteria', 'ferreteria', 'construccion', 'herramienta'] },
  { id: 'INMOBILIARIA', words: ['inmobiliaria', 'inmueble', 'arriendo', 'finca raiz', 'propiedad', 'apartamento'] },
  { id: 'DISTRIBUCION', words: ['distribucion', 'mayorista', 'distribuidora', 'distribuyo'] },
];

export const heuristicClassifier: FreeTextClassifier = (text) => {
  const t = (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
  for (const k of KEYWORDS) {
    if (k.words.some((w) => t.includes(w))) return k.id;
  }
  return null;
};

// ─────────────────────────────────────────────────────────────────────────
// Recomendación HONESTA de módulos según el perfil (solo módulos que existen).
// ─────────────────────────────────────────────────────────────────────────
export function recommendModules(p: LeadProfile): string[] {
  if (p.vertical === 'INMOBILIARIA') {
    return [
      'Inmuebles y propietarios',
      'Seguimiento de interesados (prospectos)',
      'Clientes',
      'Reportes y finanzas',
    ];
  }
  const mods: string[] = ['Ventas rápidas (POS)'];
  const hasProducts = p.sells === 'PRODUCTOS' || p.sells === 'AMBOS' || !p.sells;
  const hasServices = p.sells === 'SERVICIOS' || p.sells === 'AMBOS';
  if (hasProducts) mods.push('Inventario');
  if (hasServices) mods.push('Agenda de citas');
  mods.push('Clientes', 'Facturación electrónica DIAN');
  if (p.pain === 'FIAR') mods.push('Fiado y plan separe');
  if (p.pain === 'VENDER_ONLINE') mods.push('Tienda online');
  if (p.pain === 'EMPLEADOS') mods.push('Control de empleados');
  if (p.locals === 'VARIAS') mods.push('Multi-sede');
  mods.push('Reportes del negocio');
  // Únicos, conservando orden.
  return Array.from(new Set(mods));
}

const money = (n: number) => '$' + n.toLocaleString('es-CO');

// ─────────────────────────────────────────────────────────────────────────
// Construcción de cada pregunta (texto + opciones).
// ─────────────────────────────────────────────────────────────────────────
function greeting(): BotReply {
  return {
    text:
      '¡Hola! Qué bueno que te interese Pegazo 🙌\n\n' +
      'Con Pegazo manejas todo tu negocio desde el celular o el computador: ' +
      'ventas, inventario, clientes, facturación y hasta tu tienda online.\n\n' +
      'Para mostrarte exactamente cómo te sirve a ti, cuéntame una cosa:\n' +
      '*¿Qué tipo de negocio tienes?*',
    options: BUSINESS_OPTIONS.map((b) => ({ id: b.id, label: b.label })),
    optionsStyle: 'list',
  };
}

function question(step: Step, profile: LeadProfile): BotReply {
  switch (step) {
    case 'ASK_BUSINESS':
      return greeting();
    case 'ASK_BUSINESS_OTHER':
      return {
        text: 'Perfecto 👍 Cuéntame en pocas palabras, *¿a qué se dedica tu negocio?*',
      };
    case 'ASK_NAME_NEWTYPE':
      return {
        text:
          '¡Tranquilo! Pegazo se adapta a cualquier negocio 💪 Lo tuyo lo montamos ' +
          'personalizado para que te quede perfecto.\n\n¿*Cómo te llamas*? Así una ' +
          'persona del equipo te contacta y te lo deja listo.',
      };
    case 'ASK_SELLS':
      return {
        text: 'Listo. ¿Tu negocio vende *productos, servicios o ambos*?',
        options: SELLS_OPTIONS,
        optionsStyle: 'buttons',
      };
    case 'ASK_LOCALS':
      return {
        text: '¿Manejas *una sede o varias*?',
        options: LOCALS_OPTIONS,
        optionsStyle: 'buttons',
      };
    case 'ASK_PAIN':
      return {
        text: '¿Qué es lo que *más te cuesta hoy* en el negocio?',
        options:
          profile.vertical === 'INMOBILIARIA'
            ? PAIN_OPTIONS_INMOBILIARIA
            : PAIN_OPTIONS,
        optionsStyle: 'list',
      };
    case 'ASK_CURRENT':
      return {
        text: '¿Hoy cómo llevas las cuentas del negocio?',
        options: CURRENT_OPTIONS,
        optionsStyle: 'buttons',
      };
    case 'ASK_NAME':
      return { text: '¡Genial! ¿*Cómo te llamas*?' };
    case 'ASK_CITY':
      return {
        text: (profile.name ? `Mucho gusto, ${profile.name}. ` : '') +
          '¿*En qué ciudad* está tu negocio?',
      };
    default:
      return { text: '' };
  }
}

function summary(profile: LeadProfile): BotReply {
  const mods = recommendModules(profile);
  const list = mods.map((m) => `• ${m}`).join('\n');
  return {
    text:
      `Por lo que me cuentas, con Pegazo tendrías:\n\n${list}\n\n` +
      `Todo esto por *${money(PEGAZO_PRICE_MONTHLY)}/mes*, sin instalación ni permanencia. ` +
      `Puedes empezar hoy mismo.\n\n` +
      `¿Qué prefieres?`,
    options: [
      { id: 'PRUEBA', label: 'Quiero una prueba' },
      { id: 'DEMO', label: 'Agendar una demo' },
      { id: 'HUMANO', label: 'Hablar con alguien' },
    ],
    optionsStyle: 'buttons',
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Decide el siguiente paso según el perfil (centraliza las ramas, p. ej.
// inmobiliaria no vende productos → se salta ASK_SELLS).
// ─────────────────────────────────────────────────────────────────────────
function nextStepAfter(step: Step, profile: LeadProfile): Step {
  const isInmo = profile.vertical === 'INMOBILIARIA';
  switch (step) {
    case 'ASK_BUSINESS':
    case 'ASK_BUSINESS_OTHER':
      return isInmo ? 'ASK_LOCALS' : 'ASK_SELLS';
    case 'ASK_SELLS':
      return 'ASK_LOCALS';
    case 'ASK_LOCALS':
      return 'ASK_PAIN';
    case 'ASK_PAIN':
      return 'ASK_CURRENT';
    case 'ASK_CURRENT':
      return 'ASK_NAME';
    case 'ASK_NAME':
      return 'ASK_CITY';
    case 'ASK_CITY':
      return 'SUMMARY';
    default:
      return 'DONE';
  }
}

export function startConversation(): EngineResult {
  const state: ConversationState = { step: 'ASK_BUSINESS', profile: {} };
  return { reply: greeting(), state, terminal: false };
}

/**
 * Procesa la entrada del usuario y devuelve la respuesta del bot + el nuevo
 * estado. `classify` permite inyectar el LLM en Fase 2; por defecto usa la
 * heurística.
 */
export function handleMessage(
  prev: ConversationState,
  input: UserInput,
  classify: FreeTextClassifier = heuristicClassifier,
): EngineResult {
  const state: ConversationState = {
    step: prev.step,
    profile: { ...prev.profile },
    escalated: prev.escalated,
    escalationReason: prev.escalationReason,
  };
  const p = state.profile;
  const text = (input.text || '').trim();
  const pick = input.optionId;

  const advance = (to: Step): EngineResult => {
    state.step = to;
    if (to === 'SUMMARY') return { reply: summary(p), state, terminal: false };
    return { reply: question(to, p), state, terminal: false };
  };

  // Atajo global: si en cualquier punto pide un humano.
  if (/\b(humano|persona|asesor|hablar con|llamar|llamada)\b/i.test(text)) {
    state.step = 'HANDOFF';
    state.escalated = true;
    state.escalationReason = 'El cliente pidió hablar con una persona';
    return {
      reply: {
        text:
          'Claro 🙌 Ya le aviso a una persona del equipo para que te escriba. ' +
          'Mientras tanto, si quieres adelantar, cuéntame qué dudas tienes.',
      },
      state,
      terminal: true,
    };
  }

  switch (state.step) {
    case 'ASK_BUSINESS': {
      const chosen = pick
        ? BUSINESS_OPTIONS.find((b) => b.id === pick)
        : null;
      if (chosen) {
        p.businessTypeLabel = chosen.label;
        p.vertical = chosen.vertical;
        if (chosen.id === 'OTRO') return advance('ASK_BUSINESS_OTHER');
        return advance(nextStepAfter('ASK_BUSINESS', p));
      }
      // Texto libre: clasificar.
      const id = classify(text);
      if (id) {
        const b = BUSINESS_OPTIONS.find((x) => x.id === id)!;
        p.businessTypeLabel = text || b.label;
        p.vertical = b.vertical;
        return advance(nextStepAfter('ASK_BUSINESS', p));
      }
      // No reconocido → tratar como "otro".
      p.businessTypeLabel = text || 'Sin especificar';
      p.vertical = 'ATIPICO';
      return advance('ASK_BUSINESS_OTHER');
    }

    case 'ASK_BUSINESS_OTHER': {
      p.businessTypeLabel = text || p.businessTypeLabel || 'Sin especificar';
      const id = classify(text);
      if (id) {
        // Sí encajaba en un vertical existente → seguimos el flujo normal.
        p.vertical = BUSINESS_OPTIONS.find((x) => x.id === id)!.vertical;
        return advance(nextStepAfter('ASK_BUSINESS_OTHER', p));
      }
      // Negocio que no tenemos → NO interrogar con el cuestionario genérico;
      // capturar nombre y escalar a una persona para crear el vertical.
      p.vertical = 'ATIPICO';
      state.escalated = true;
      state.escalationReason =
        `Crear vertical nuevo para: "${p.businessTypeLabel}"`;
      return advance('ASK_NAME_NEWTYPE');
    }

    case 'ASK_NAME_NEWTYPE': {
      p.name = cleanName(text);
      state.step = 'HANDOFF';
      // escalated/escalationReason ya quedaron marcados arriba.
      return {
        reply: {
          text:
            (p.name ? `¡Listo, ${p.name}! ` : '¡Listo! ') +
            'Ya le paso tu info a una persona del equipo para montar tu tipo de ' +
            'negocio en Pegazo y activártelo bien hecho. Te escribimos a este mismo ' +
            'WhatsApp en un momentito 🙌',
        },
        state,
        terminal: true,
      };
    }

    case 'ASK_SELLS':
      p.sells = (pick as Sells) || inferSells(text);
      return advance(nextStepAfter('ASK_SELLS', p));

    case 'ASK_LOCALS':
      p.locals = (pick as Locals) || (/(varia|varios|dos|tres|sucursal)/i.test(text) ? 'VARIAS' : 'UNA');
      return advance(nextStepAfter('ASK_LOCALS', p));

    case 'ASK_PAIN':
      p.pain = (pick as Pain) || 'OTRO';
      return advance(nextStepAfter('ASK_PAIN', p));

    case 'ASK_CURRENT':
      p.currentSystem = (pick as CurrentSystem) || 'NINGUNO';
      return advance(nextStepAfter('ASK_CURRENT', p));

    case 'ASK_NAME':
      p.name = cleanName(text);
      return advance(nextStepAfter('ASK_NAME', p));

    case 'ASK_CITY':
      p.city = text || undefined;
      return advance('SUMMARY');

    case 'SUMMARY':
    case 'CLOSE_CHOICE': {
      const choice = pick || '';
      if (choice === 'PRUEBA' || choice === 'DEMO' || /si|dale|listo|quiero|prueba|demo/i.test(text)) {
        state.step = 'DONE';
        state.escalated = true;
        state.escalationReason =
          choice === 'DEMO' ? 'Pidió demo' : 'Pidió prueba — lead listo para cerrar';
        return {
          reply: {
            text:
              '¡Excelente decisión! 🚀 Ya le paso tus datos a una persona del equipo ' +
              'para activarte Pegazo. Te escribimos en un momentito a este mismo WhatsApp.',
          },
          state,
          terminal: true,
        };
      }
      // Cualquier otra cosa → handoff suave.
      state.step = 'HANDOFF';
      state.escalated = true;
      state.escalationReason = 'Tiene dudas en el cierre';
      return {
        reply: {
          text:
            'Con gusto resuelvo tus dudas. Cuéntame qué te gustaría saber y, si prefieres, ' +
            'le digo a una persona del equipo que te escriba.',
        },
        state,
        terminal: true,
      };
    }

    default:
      return { reply: { text: '' }, state, terminal: true };
  }
}

function inferSells(text: string): Sells {
  const t = text.toLowerCase();
  const prod = /producto|vendo|articul|mercanc/.test(t);
  const serv = /servicio|cita|atiendo|consulta/.test(t);
  if (prod && serv) return 'AMBOS';
  if (serv) return 'SERVICIOS';
  return 'PRODUCTOS';
}

function cleanName(text: string): string {
  const t = (text || '').replace(/^(soy|me llamo|mi nombre es)\s+/i, '').trim();
  // Primer nombre con mayúscula inicial.
  const first = t.split(/\s+/)[0] || t;
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : t;
}
