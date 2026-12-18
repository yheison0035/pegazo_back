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
  // Datos de registro para crear las credenciales (los captura el bot al final).
  fullName?: string; // nombre completo
  idNumber?: string; // número de cédula
  cellphone?: string; // número de celular
  companyEmail?: string; // correo de la empresa
  birthDate?: string; // fecha de nacimiento
  companyName?: string; // nombre de la empresa
  nit?: string; // NIT
  // Cuenta creada automaticamente al terminar el registro (selfRegistered, sin
  // pagar aun). La escribe el servicio, no el motor. Evita recrearla.
  companyId?: number;
  accountCreatedAt?: string;
  // Pila de pasos visitados, para "menú anterior".
  history?: Step[];
}

export type Step =
  | 'START'
  | 'ASK_BUSINESS'
  | 'ASK_BUSINESS_OTHER'
  | 'ASK_SELLS'
  | 'ASK_LOCALS'
  | 'ASK_PAIN'
  | 'ASK_CURRENT'
  | 'ASK_NAME'
  | 'ASK_CITY'
  | 'SUMMARY' // cierre: precio + modelo, pregunta si avanzamos con el registro
  | 'HELP' // submenú de "tengo una duda" (no escala; deja seguir o pedir persona)
  // Captura de datos para crear las credenciales (todos los leads terminan aquí).
  | 'REG_FULLNAME'
  | 'REG_ID'
  | 'REG_CELL'
  | 'REG_EMAIL'
  | 'REG_BIRTH'
  | 'REG_COMPANY'
  | 'REG_NIT'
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
  /** El cliente envió algo que no es texto ni opción (audio, imagen, sticker…). */
  unsupported?: boolean;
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
  {
    id: 'DISTRIBUCION',
    label: 'Distribución / mayorista',
    vertical: 'DISTRIBUCION',
  },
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
  {
    id: 'ROPA_CALZADO',
    words: ['ropa', 'calzado', 'zapato', 'boutique', 'moda', 'tenis'],
  },
  {
    id: 'TIENDA',
    words: [
      'tienda',
      'minimercado',
      'supermercado',
      'granero',
      'abarrotes',
      'miscelanea',
    ],
  },
  {
    id: 'RESTAURANTE',
    words: [
      'restaurante',
      'comida',
      'asadero',
      'pizzeria',
      'cafeteria',
      'bar',
      'comidas',
    ],
  },
  {
    id: 'SERVICIOS',
    words: [
      'barberia',
      'peluqueria',
      'spa',
      'salon',
      'estetica',
      'servicio',
      'uñas',
      'barber',
    ],
  },
  {
    id: 'TECNOLOGIA',
    words: ['celular', 'tecnologia', 'computador', 'electronica', 'accesorio'],
  },
  {
    id: 'FERRETERIA',
    words: ['ferreteria', 'ferreteria', 'construccion', 'herramienta'],
  },
  {
    id: 'INMOBILIARIA',
    words: [
      'inmobiliaria',
      'inmueble',
      'arriendo',
      'finca raiz',
      'propiedad',
      'apartamento',
    ],
  },
  {
    id: 'DISTRIBUCION',
    words: ['distribucion', 'mayorista', 'distribuidora', 'distribuyo'],
  },
];

export const heuristicClassifier: FreeTextClassifier = (text) => {
  const t = (text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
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
  const hasProducts =
    p.sells === 'PRODUCTOS' || p.sells === 'AMBOS' || !p.sells;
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
      '*¿Qué tipo de negocio tienes?*\n\n' +
      '_Tip: en cualquier momento escribe *menú* para empezar de nuevo o *anterior* para regresar._',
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
    case 'REG_FULLNAME':
      return { text: '1️⃣ Tu *nombre completo*:' };
    case 'REG_ID':
      return { text: '2️⃣ Tu *número de cédula*:' };
    case 'REG_CELL':
      return { text: '3️⃣ Tu *número de celular*:' };
    case 'REG_EMAIL':
      return { text: '4️⃣ El *correo de la empresa*:' };
    case 'REG_BIRTH':
      return { text: '5️⃣ Tu *fecha de nacimiento* (día/mes/año):' };
    case 'REG_COMPANY':
      return { text: '6️⃣ El *nombre de la empresa*:' };
    case 'REG_NIT':
      return { text: '7️⃣ El *NIT* de la empresa:' };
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
        text:
          (profile.name ? `Mucho gusto, ${profile.name}. ` : '') +
          '¿*En qué ciudad* está tu negocio?',
      };
    default:
      return { text: '' };
  }
}

function closing(profile: LeadProfile): BotReply {
  const atypical = profile.vertical === 'ATIPICO';
  const name = profile.name ? `, ${profile.name}` : '';
  const intro = atypical
    ? `¡Gracias por contarme${name}! Tu negocio lo montamos *personalizado* para que te quede perfecto 💪`
    : `¡Listo${name}! Ya tengo lo principal de tu negocio 🙌\n\n` +
      `Por lo que me cuentas, en Pegazo trabajarías con:\n\n` +
      recommendModules(profile)
        .map((m) => `• ${m}`)
        .join('\n');
  return {
    text:
      `${intro}\n\n` +
      `*¿Cómo arrancamos?* Pegazo es *${money(PEGAZO_PRICE_MONTHLY)}/mes*, sin instalación ni ` +
      `permanencia. Para empezar confirmas el pago del primer mes, te creamos tus credenciales ` +
      `de acceso y, por este mismo chat, vamos ajustando Pegazo a tu negocio.\n\n` +
      `¿Avanzamos con tu registro?`,
    options: [
      { id: 'REG_SI', label: 'Sí, empecemos' },
      { id: 'REG_DUDA', label: 'Tengo una duda' },
    ],
    optionsStyle: 'buttons',
  };
}

/** Mensaje que abre la captura de datos de registro (y el aviso de facturación). */
function registrationIntro(): BotReply {
  return {
    text:
      '¡Perfecto! 🙌 Con estos datos te dejamos tu CRM armado a tu medida y, por ' +
      'este mismo chat, lo seguimos ajustando a tu necesidad.\n\n' +
      'ℹ️ *Facturación electrónica y nómina electrónica*: se habilitan en cuanto estén ' +
      'disponibles para tu cuenta.\n\n' +
      'Para crear tus accesos, por favor compárteme estos datos (puedes enviarlos uno por uno):\n\n' +
      '1️⃣ Tu *nombre completo*:',
  };
}

/** Confirmación final con los datos capturados; cierra y escala para crear accesos. */
function registrationDone(p: LeadProfile): BotReply {
  const rows = [
    p.fullName && `• Nombre: ${p.fullName}`,
    p.idNumber && `• Cédula: ${p.idNumber}`,
    p.cellphone && `• Celular: ${p.cellphone}`,
    p.companyEmail && `• Correo: ${p.companyEmail}`,
    p.birthDate && `• Nacimiento: ${p.birthDate}`,
    p.companyName && `• Empresa: ${p.companyName}`,
    p.nit && `• NIT: ${p.nit}`,
  ]
    .filter(Boolean)
    .join('\n');
  const who = p.fullName ? p.fullName.split(/\s+/)[0] : profileFirstName(p);
  return {
    text:
      `¡Gracias${who ? `, ${who}` : ''}! 🙌 Recibí tus datos:\n\n${rows}\n\n` +
      `Ya estamos dejando tu *CRM armado a tu medida*. Para *activarlo* y entregarte tus ` +
      `accesos coordinamos por aquí el pago del primer mes. ¡En un momentito te dejamos andando! 🚀`,
  };
}

function profileFirstName(p: LeadProfile): string {
  return p.name || '';
}

/**
 * Mensaje de ACCESOS cuando la cuenta se creó de verdad (igual que el register
 * web: el cliente ya puede entrar). Lo usa el servicio tras aprovisionar, con la
 * contraseña generada. Pura y exportada para poder probarla.
 */
export function accountReadyReply(
  p: LeadProfile,
  creds: { loginUrl: string; email: string; password: string },
): BotReply {
  const who = p.fullName ? p.fullName.split(/\s+/)[0] : profileFirstName(p);
  return {
    text:
      `¡Listo${who ? `, ${who}` : ''}! 🎉 Tu cuenta en Pegazo ya está creada y tu ` +
      `*CRM quedó armado a tu medida*.\n\n` +
      `Estos son tus accesos:\n` +
      `🔗 Ingresa aquí: ${creds.loginUrl}\n` +
      `📧 Correo: ${creds.email}\n` +
      `🔑 Contraseña: ${creds.password}\n\n` +
      `📋 *Te dejo la contraseña sola en el siguiente mensaje* para que la copies ` +
      `de un toque (mantén pulsado el mensaje → Copiar).\n\n` +
      `👉 *Apenas ingreses, te recomendamos cambiar esta contraseña por una tuya* ` +
      `(desde tu perfil, en Ajustes).\n\n` +
      `Al entrar verás tu CRM completo. Para empezar a *registrar ventas y clientes*, ` +
      `actívalo con el pago del primer mes: escríbenos por aquí y te pasamos los datos. 🚀`,
  };
}

// Acuses para un lead ya FINALIZADO que vuelve a escribir. El servicio los envía
// UNA sola vez por tanda de actividad (no en cada mensaje): si el cliente sigue
// escribiendo seguido, el bot calla y espera al humano; tras un lapso de silencio,
// si vuelve a escribir, se acusa de nuevo. Ver platform-leads.service.ts.
export const ACCOUNT_FOLLOWUP_TEXT =
  '¿Tienes alguna duda? 🙂 Escribe lo que necesites y una persona de ' +
  'nuestro equipo te responderá por aquí mismo.';

export const HANDOFF_PENDING_TEXT =
  'Ya le pasé tu información a una persona de nuestro equipo para que te ' +
  'escriba por aquí mismo. Si tienes una duda puntual, déjamela y se la ' +
  'adelanto 🙌';

/** Acuse para un lead finalizado que reescribe, según tenga o no cuenta creada. */
export function finishedReply(hasAccount: boolean): BotReply {
  return { text: hasAccount ? ACCOUNT_FOLLOWUP_TEXT : HANDOFF_PENDING_TEXT };
}

/** Submenú de "Tengo una duda": NO escala; deja retomar o pedir una persona. */
function helpMenu(): BotReply {
  return {
    text:
      'Con gusto 🙌 ¿Qué deseas hacer?\n\n' +
      '• *Sí, empecemos* para continuar con tu registro.\n' +
      '• *Menú principal* para empezar de nuevo.\n' +
      '• *Hablar con una persona* si prefieres que alguien del equipo te escriba.',
    options: [
      { id: 'REG_SI', label: 'Sí, empecemos' },
      { id: 'MENU_PRINCIPAL', label: 'Menú principal' },
      { id: 'HABLAR_PERSONA', label: 'Hablar con una persona' },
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
      // Ya NO preguntamos la ciudad: el perfil la pide como departamento+ciudad
      // (selects encadenados) y un texto libre no lo lee. El cliente la completa
      // en su perfil al primer ingreso. (El handler de ASK_CITY se conserva por
      // si algún lead quedó en ese paso antes del cambio.)
      return 'SUMMARY';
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

  // Devuelve el mensaje correspondiente a un paso (pregunta / cierre / menús).
  const replyFor = (step: Step): BotReply => {
    if (step === 'SUMMARY') return closing(p);
    if (step === 'HELP') return helpMenu();
    if (step === 'REG_FULLNAME') return registrationIntro();
    return question(step, p);
  };

  const advance = (to: Step): EngineResult => {
    // Guarda el paso actual para poder volver con "menú anterior".
    if (to !== state.step) p.history = [...(p.history || []), state.step];
    state.step = to;
    return { reply: replyFor(to), state, terminal: false };
  };

  // Repite el mensaje del paso actual con una pista, SIN avanzar (estilo tabot).
  const reask = (hint: string): EngineResult => {
    const q = replyFor(state.step);
    return {
      reply: { ...q, text: `${hint}\n\n${q.text}` },
      state,
      terminal: false,
    };
  };

  // Reinicia al menú principal (empieza la conversación de nuevo).
  const toMainMenu = (): EngineResult => {
    state.step = 'ASK_BUSINESS';
    state.escalated = false;
    state.escalationReason = undefined;
    state.profile = {};
    return { reply: greeting(), state, terminal: false };
  };

  const isTerminalStep = state.step === 'DONE' || state.step === 'HANDOFF';

  // El cliente envió algo que no es texto ni opción (audio, imagen, sticker…):
  // no avanzamos; le pedimos texto o que use los botones.
  if (!isTerminalStep && input.unsupported) {
    return reask(
      'Por ahora solo puedo leer *texto* o los *botones* de arriba 🙏. ' +
        '¿Me lo escribes, por favor?',
    );
  }

  // Sin nada utilizable (ni opción ni texto): repetimos la pregunta.
  if (!isTerminalStep && !pick && !text) {
    return reask(
      'No me llegó ningún dato 🙏. ¿Me lo escribes o eliges una opción?',
    );
  }

  // Navegación global (estilo tabot): "menú principal" y "menú anterior".
  const norm = text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  const wantsMainMenu =
    pick === 'MENU_PRINCIPAL' ||
    /^(menu|menu principal|principal|inicio|volver al inicio|empezar de nuevo)$/.test(
      norm,
    );
  const wantsBack =
    pick === 'MENU_ANTERIOR' ||
    /^(anterior|menu anterior|atras|volver|regresar|retroceder)$/.test(norm);

  if (!isTerminalStep && wantsMainMenu) {
    return toMainMenu();
  }
  if (!isTerminalStep && wantsBack) {
    const hist = [...(p.history || [])];
    const prev = hist.pop();
    if (!prev) return toMainMenu();
    p.history = hist;
    state.step = prev;
    return { reply: replyFor(prev), state, terminal: false };
  }

  // Atajo global: si pide un humano (desactivado durante el registro para no
  // perder los datos que está enviando).
  const inRegistration = state.step.startsWith('REG_');
  if (
    !inRegistration &&
    (pick === 'HABLAR_PERSONA' ||
      /\b(humano|persona|asesor|hablar con|llamar|llamada)\b/i.test(text))
  ) {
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
      const chosen = pick ? BUSINESS_OPTIONS.find((b) => b.id === pick) : null;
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
      // Negocio que no tenemos → saltamos el cuestionario genérico (una persona
      // creará el vertical), pero igual lo llevamos al cierre + registro para
      // capturar sus datos. Queda marcado como NUEVO_TIPO.
      p.vertical = 'ATIPICO';
      state.escalated = true;
      state.escalationReason = `Crear vertical nuevo para: "${p.businessTypeLabel}"`;
      return advance('SUMMARY');
    }

    case 'ASK_SELLS':
      p.sells = (pick as Sells) || inferSells(text);
      return advance(nextStepAfter('ASK_SELLS', p));

    case 'ASK_LOCALS':
      p.locals =
        (pick as Locals) ||
        (/(varia|varios|dos|tres|sucursal)/i.test(text) ? 'VARIAS' : 'UNA');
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

    case 'SUMMARY': {
      // Cierre: ¿avanzamos con el registro? Sí → captura de datos.
      const yes =
        pick === 'REG_SI' ||
        /\b(si|sí|dale|listo|empecemos|empezar|empieza|quiero|ok|vale|arranca|hagámoslo|hagamoslo)\b/i.test(
          text,
        );
      if (yes) return advance('REG_FULLNAME');
      // "Tengo una duda" u otra cosa → submenú de ayuda (NO escala; deja retomar).
      return advance('HELP');
    }

    case 'HELP': {
      // MENU_PRINCIPAL y HABLAR_PERSONA ya se atienden en los atajos globales.
      const yes =
        pick === 'REG_SI' ||
        /\b(si|sí|empecemos|empezar|empieza|registr|continuar|seguir|dale|listo)\b/i.test(
          text,
        );
      if (yes) return advance('REG_FULLNAME');
      return reask('No te entendí 🙏. Elige una opción:');
    }

    case 'REG_FULLNAME': {
      const v = cleanFullName(text);
      if (!v)
        return reask(
          'Necesito tu *nombre completo* (nombres y apellidos), en texto 🙏.',
        );
      p.fullName = v;
      return advance('REG_ID');
    }

    case 'REG_ID': {
      const v = cleanIdNumber(text);
      if (!v)
        return reask(
          'La *cédula* debe ser solo números, sin puntos ni espacios (ej: 1039281123).',
        );
      p.idNumber = v;
      return advance('REG_CELL');
    }

    case 'REG_CELL': {
      const v = cleanCellphone(text);
      if (!v)
        return reask(
          'El *celular* debe ser un número de 10 dígitos que empieza por 3 (ej: 3105551234).',
        );
      p.cellphone = v;
      return advance('REG_EMAIL');
    }

    case 'REG_EMAIL': {
      const v = cleanEmail(text);
      if (!v)
        return reask(
          'Ese *correo* no parece válido. Escríbelo completo (ej: nombre@empresa.com).',
        );
      p.companyEmail = v;
      return advance('REG_BIRTH');
    }

    case 'REG_BIRTH': {
      const v = cleanBirthDate(text);
      if (!v)
        return reask(
          'La *fecha de nacimiento* va en formato día/mes/año (ej: 12/05/1990).',
        );
      p.birthDate = v;
      return advance('REG_COMPANY');
    }

    case 'REG_COMPANY': {
      const v = text.trim();
      if (v.length < 2) return reask('Escríbeme el *nombre de la empresa* 🙏.');
      p.companyName = v;
      return advance('REG_NIT');
    }

    case 'REG_NIT': {
      const v = cleanNit(text);
      if (!v)
        return reask(
          'El *NIT* debe ser solo números, sin puntos (ej: 901234567 o 901234567-1).',
        );
      p.nit = v;
      state.step = 'DONE';
      return { reply: registrationDone(p), state, terminal: true };
    }

    default: {
      // Lead ya finalizado (DONE/HANDOFF) que vuelve a escribir: nunca respondemos
      // vacío (Meta no envía texto vacío → parecería que el bot está caído). El
      // anti-repetición (acusar una sola vez por tanda) vive en el servicio, que
      // tiene el reloj y el estado; aquí solo damos el texto del acuse.
      return { reply: finishedReply(!!p.companyId), state, terminal: true };
    }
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

// ─────────────────────────────────────────────────────────────────────────
// Validaciones de los datos de registro (estilo tabot: normaliza y re-pregunta
// con una pista si el dato está mal). Cédula/celular/NIT se guardan SIN puntos.
// ─────────────────────────────────────────────────────────────────────────
const onlyDigits = (s: string) => (s || '').replace(/\D/g, '');

/** Nombre completo: al menos nombre y apellido con letras. */
export function cleanFullName(text: string): string | null {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  const letters = t.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, '');
  if (letters.length < 3 || t.split(' ').length < 2) return null;
  return t;
}

/** Cédula: solo dígitos (quita puntos/espacios), 5–12 dígitos. */
export function cleanIdNumber(text: string): string | null {
  const d = onlyDigits(text);
  return d.length >= 5 && d.length <= 12 ? d : null;
}

/** Celular colombiano: 10 dígitos que empiezan por 3 (admite prefijo 57). */
export function cleanCellphone(text: string): string | null {
  let d = onlyDigits(text);
  if (d.length === 12 && d.startsWith('57')) d = d.slice(2);
  return /^3\d{9}$/.test(d) ? d : null;
}

/** Correo electrónico con formato básico válido. */
export function cleanEmail(text: string): string | null {
  const t = (text || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t) ? t.toLowerCase() : null;
}

/** Fecha de nacimiento dd/mm/aaaa (admite - . como separador). */
export function cleanBirthDate(text: string): string | null {
  const m = (text || '')
    .trim()
    .match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (!m) return null;
  const dd = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  let yyyy = parseInt(m[3], 10);
  if (m[3].length === 2) yyyy = yyyy > 30 ? 1900 + yyyy : 2000 + yyyy;
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  if (yyyy < 1900 || yyyy > new Date().getFullYear()) return null;
  return `${String(dd).padStart(2, '0')}/${String(mm).padStart(2, '0')}/${yyyy}`;
}

/** NIT: dígitos sin puntos, con dígito de verificación opcional tras guion. */
export function cleanNit(text: string): string | null {
  const cleaned = (text || '').replace(/[.\s]/g, '').trim();
  const m = cleaned.match(/^(\d{5,15})(?:-?([0-9kK]))?$/);
  if (!m) return null;
  return m[2] ? `${m[1]}-${m[2].toUpperCase()}` : m[1];
}
