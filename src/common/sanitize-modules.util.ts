import {
  BUSINESS_TYPE_MODULES,
  MODULE_DEPENDENCIES,
} from '@/business-types/business-types.seed';

// Conjunto de claves de módulo CONOCIDAS (unión de todas las verticales). El
// asistente de alta solo puede emitir módulos que existan en alguna vertical,
// así que esto cubre su salida y descarta cualquier clave inventada.
const KNOWN_MODULES = new Set<string>(
  Object.values(BUSINESS_TYPE_MODULES).flat(),
);

// Quita módulos "huérfanos": un hijo cuyo padre (MODULE_DEPENDENCIES) no está
// presente. Iterativo (cascada). Espejo de pruneOrphanModules del front.
export function pruneOrphanModules(keys: string[]): string[] {
  const present = new Set(keys);
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of Array.from(present)) {
      const deps = MODULE_DEPENDENCIES[key] || [];
      if (deps.length && !deps.every((d) => present.has(d))) {
        present.delete(key);
        changed = true;
      }
    }
  }
  return keys.filter((k) => present.has(k));
}

// Sanea la lista de módulos que llega del asistente (entrada no confiable: el
// registro es público). Deja solo claves conocidas, sin duplicados, y poda los
// huérfanos. Devuelve [] si no hay nada válido (→ la empresa usa los de su tipo).
export function sanitizeEnabledModules(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const uniq = [
    ...new Set(
      input.filter(
        (k): k is string => typeof k === 'string' && KNOWN_MODULES.has(k),
      ),
    ),
  ];
  return pruneOrphanModules(uniq);
}
