import {
  pruneOrphanModules,
  sanitizeEnabledModules,
} from './sanitize-modules.util';

describe('sanitizeEnabledModules (asistente de alta, entrada no confiable)', () => {
  it('descarta claves desconocidas/inventadas', () => {
    const out = sanitizeEnabledModules([
      'sales',
      'inventory',
      'categories',
      'hack-module',
      'rm -rf',
    ]);
    expect(out).toContain('sales');
    expect(out).not.toContain('hack-module');
    expect(out).not.toContain('rm -rf');
  });

  it('poda huérfanos: returns sin sales se cae', () => {
    const out = sanitizeEnabledModules(['returns', 'customers']);
    expect(out).not.toContain('returns');
    expect(out).toContain('customers');
  });

  it('conserva un set coherente', () => {
    const base = ['locals', 'users', 'categories', 'providers', 'inventory', 'sales'];
    const out = sanitizeEnabledModules(base);
    for (const k of base) expect(out).toContain(k);
  });

  it('deduplica y no revienta con entradas inválidas', () => {
    expect(sanitizeEnabledModules(['sales', 'sales'])).toEqual(['sales']);
    expect(sanitizeEnabledModules(null)).toEqual([]);
    expect(sanitizeEnabledModules(undefined)).toEqual([]);
    expect(sanitizeEnabledModules('sales' as unknown)).toEqual([]);
    expect(sanitizeEnabledModules([1, 2, {}] as unknown[])).toEqual([]);
  });

  it('pruneOrphanModules hace cascada (cae inventory -> cae brands y purchases)', () => {
    expect(pruneOrphanModules(['providers', 'purchases', 'brands'])).toEqual([
      'providers',
    ]);
  });
});
