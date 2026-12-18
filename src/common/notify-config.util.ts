// Config de recordatorios/confirmaciones POR LOCAL. Vive en Local.notifyConfig
// (JSON). Centraliza qué se envía por cada canal y dominio. Los valores por
// defecto mantienen el comportamiento previo:
//   - Citas: activo por defecto (lo decidió el negocio).
//   - Fiado: hereda el interruptor de la empresa (company.creditRemindersEnabled).
// Cada sede es independiente: una puede apagar lo que otra deja encendido.

export interface LocalNotifyConfig {
  appointments: {
    // WhatsApp al cliente 24h antes (recordatorio) y 1h antes (confirmación).
    waReminder: boolean;
    waConfirm: boolean;
    // Recordatorio por correo (faltando 1/2/3 días).
    emailReminder: boolean;
  };
  credits: {
    // Recordatorio de cuota/fiado por correo.
    emailReminder: boolean;
  };
}

export interface CompanyNotifyDefaults {
  creditRemindersEnabled?: boolean | null;
}

// Un flag booleano del JSON: solo cuenta como apagado si es exactamente false.
function flag(value: any, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

// Resuelve la config efectiva de una sede a partir de su JSON crudo y de los
// valores por defecto de la empresa.
export function resolveLocalNotify(
  rawConfig: any,
  companyDefaults?: CompanyNotifyDefaults | null,
): LocalNotifyConfig {
  const cfg =
    rawConfig && typeof rawConfig === 'object' ? (rawConfig as any) : {};
  const appt = cfg.appointments && typeof cfg.appointments === 'object'
    ? cfg.appointments
    : {};
  const credits = cfg.credits && typeof cfg.credits === 'object'
    ? cfg.credits
    : {};

  // El fiado, por defecto, sigue el interruptor de la empresa (no false = on).
  const creditDefault = companyDefaults?.creditRemindersEnabled !== false;

  return {
    appointments: {
      waReminder: flag(appt.waReminder, true),
      waConfirm: flag(appt.waConfirm, true),
      emailReminder: flag(appt.emailReminder, true),
    },
    credits: {
      emailReminder: flag(credits.emailReminder, creditDefault),
    },
  };
}

// Normaliza un parche del cliente (solo claves conocidas y booleanos) para
// guardarlo en Local.notifyConfig sin basura. Devuelve el objeto ya mezclado.
export function mergeLocalNotify(
  rawConfig: any,
  patch: any,
): LocalNotifyConfig {
  const base =
    rawConfig && typeof rawConfig === 'object' ? { ...(rawConfig as any) } : {};
  const p = patch && typeof patch === 'object' ? patch : {};

  const outAppt = {
    ...(base.appointments && typeof base.appointments === 'object'
      ? base.appointments
      : {}),
  };
  const outCredits = {
    ...(base.credits && typeof base.credits === 'object' ? base.credits : {}),
  };

  if (p.appointments && typeof p.appointments === 'object') {
    for (const k of ['waReminder', 'waConfirm', 'emailReminder']) {
      if (typeof p.appointments[k] === 'boolean') {
        outAppt[k] = p.appointments[k];
      }
    }
  }
  if (p.credits && typeof p.credits === 'object') {
    if (typeof p.credits.emailReminder === 'boolean') {
      outCredits.emailReminder = p.credits.emailReminder;
    }
  }

  return { ...base, appointments: outAppt, credits: outCredits } as any;
}
