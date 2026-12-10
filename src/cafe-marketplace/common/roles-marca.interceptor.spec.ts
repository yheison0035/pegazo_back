import { ForbiddenException } from '@nestjs/common';
import { of } from 'rxjs';
import {
  RolesMarcaInterceptor,
  rutaPermitidaParaRolMarca,
} from './roles-marca.interceptor';

// Cierre por defecto de los roles de marca: fuera del panel de marca y de su
// perfil propio no entran a NINGÚN endpoint existente (aunque no tenga @Roles).
// Para los roles de los demás tipos de negocio el interceptor no hace nada.
describe('RolesMarcaInterceptor', () => {
  const interceptor = new RolesMarcaInterceptor();
  const next = { handle: jest.fn(() => of('ok')) };

  const ctx = (role: string | undefined, method: string, url: string): any => ({
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => ({
        method,
        originalUrl: url,
        user: role ? { id: 1, role, companyId: 9, localId: 4 } : undefined,
      }),
    }),
  });

  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['GET', '/search/quick?q=ana'],
    ['GET', '/customers'],
    ['GET', '/sales/orders'],
    ['GET', '/inventory'],
    ['GET', '/enums/roles'],
    ['GET', '/users/by-role?role=CAJA'],
    ['GET', '/statistics/summary'],
    ['PATCH', '/auth/me'],
    ['GET', '/cafe-mkt/marcas'],
    ['PATCH', '/cafe-mkt/marcas/4'],
  ])('MARCA_ALIADA no entra a %s %s', (method, url) => {
    expect(() =>
      interceptor.intercept(ctx('MARCA_ALIADA', method, url), next),
    ).toThrow(ForbiddenException);
    expect(() =>
      interceptor.intercept(ctx('OPERADOR_MARCA', method, url), next),
    ).toThrow(ForbiddenException);
    expect(next.handle).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/cafe-mkt/marca/perfil'],
    ['PATCH', '/cafe-mkt/marca/productos/12/disponibilidad'],
    ['GET', '/auth/me'],
    ['PATCH', '/auth/me/password'],
    ['GET', '/users/me/profile'],
    ['GET', '/notifications/unread-count'],
    ['PATCH', '/notifications/5/read'],
    ['POST', '/push/subscribe'],
  ])('MARCA_ALIADA sí entra a %s %s', (method, url) => {
    interceptor.intercept(ctx('MARCA_ALIADA', method, url), next);
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it.each(['SUPER_ADMIN', 'ADMIN', 'BARBERO', 'CAJA', 'MESERO', 'ASESOR'])(
    'el rol %s de los tipos existentes no se ve afectado',
    (role) => {
      interceptor.intercept(ctx(role, 'GET', '/search/quick?q=x'), next);
      interceptor.intercept(ctx(role, 'PATCH', '/auth/me'), next);
      expect(next.handle).toHaveBeenCalledTimes(2);
    },
  );

  it('rutas públicas (sin usuario) pasan', () => {
    interceptor.intercept(ctx(undefined, 'GET', '/website/config'), next);
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it('/cafe-mkt/marcas (admin) no se confunde con /cafe-mkt/marca (panel)', () => {
    expect(rutaPermitidaParaRolMarca('GET', '/cafe-mkt/marca')).toBe(true);
    expect(rutaPermitidaParaRolMarca('GET', '/cafe-mkt/marca/')).toBe(true);
    expect(rutaPermitidaParaRolMarca('GET', '/cafe-mkt/marcas')).toBe(false);
    expect(rutaPermitidaParaRolMarca('GET', '/cafe-mkt/marcas/1/pasos')).toBe(
      false,
    );
  });
});
