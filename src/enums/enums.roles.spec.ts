import { EnumsService } from './enums.service';

// El select genérico de roles (formulario de usuarios de TODOS los tipos) no
// ofrece los roles del marketplace del café.
describe('EnumsService.getRoles', () => {
  const svc = new EnumsService({} as any);

  it('no incluye los roles de marca', () => {
    const ids = svc.getRoles().map((r) => r.id);
    expect(ids).not.toContain('MARCA_ALIADA');
    expect(ids).not.toContain('OPERADOR_MARCA');
  });

  it('sigue ofreciendo los roles de los tipos existentes', () => {
    const ids = svc.getRoles().map((r) => r.id);
    for (const r of ['ADMIN', 'ASESOR', 'BARBERO', 'CAJA', 'MESERO']) {
      expect(ids).toContain(r);
    }
    expect(ids).not.toContain('SUPER_ADMIN');
    expect(ids).not.toContain('SUPER_PLATFORM_ADMIN');
  });
});
