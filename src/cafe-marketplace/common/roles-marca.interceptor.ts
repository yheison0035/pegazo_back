import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { esRolMarca } from './roles-marca.util';

// Rutas que un usuario de marca SÍ puede usar fuera del módulo del marketplace:
// lo mínimo para iniciar sesión y manejar su propio perfil y avisos. Todo lo
// demás le queda cerrado, aunque el endpoint no tenga @Roles.
// Nota: PATCH /auth/me NO está: reenvía el body a updateUser (que acepta `role`
// y `localId`) y permitiría que la marca cambiara su propio rol.
export const RUTAS_PERMITIDAS_ROL_MARCA: ReadonlyArray<{
  method: string;
  path: RegExp;
}> = [
  // Panel de la marca (módulo del marketplace).
  { method: '*', path: /^\/cafe-mkt\/marca(\/|$)/ },
  // Sesión y perfil propio.
  { method: 'GET', path: /^\/auth\/me$/ },
  { method: 'PATCH', path: /^\/auth\/me\/password$/ },
  { method: 'GET', path: /^\/users\/me\/profile$/ },
  { method: 'PATCH', path: /^\/users\/me\/profile$/ },
  { method: 'POST', path: /^\/users\/upload-avatar$/ },
  { method: 'DELETE', path: /^\/users\/avatar$/ },
  // Avisos propios (campana) y suscripción a push.
  { method: 'GET', path: /^\/notifications(\/unread-count)?$/ },
  { method: 'PATCH', path: /^\/notifications\/(read-all|\d+\/read)$/ },
  { method: 'POST', path: /^\/push\/(subscribe|unsubscribe)$/ },
];

export function rutaPermitidaParaRolMarca(
  method: string,
  rawPath: string,
): boolean {
  const m = String(method || 'GET').toUpperCase();
  const path =
    String(rawPath || '')
      .split('?')[0]
      .replace(/\/+$/, '') || '/';
  return RUTAS_PERMITIDAS_ROL_MARCA.some(
    (r) => (r.method === '*' || r.method === m) && r.path.test(path),
  );
}

// Cierre por defecto para los roles de marca (MARCA_ALIADA, OPERADOR_MARCA).
// En el back cada endpoint declara sus @Roles con listas explícitas, pero hay
// controladores autenticados SIN @Roles (p. ej. /search/quick, /enums, /users/
// by-role) que dejarían pasar a cualquier rol. Este interceptor global solo
// actúa cuando el rol del usuario es de marca: para los demás roles (todos los
// tipos de negocio existentes) no hace nada. Corre después de los guards, así
// que ve el req.user ya resuelto por JwtAuthGuard; sin usuario (rutas públicas)
// tampoco hace nada.
@Injectable()
export class RolesMarcaInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();

    const req = context.switchToHttp().getRequest();
    const role = req?.user?.role;

    if (esRolMarca(role)) {
      const path = req.originalUrl || req.url || '';
      if (!rutaPermitidaParaRolMarca(req.method, path)) {
        throw new ForbiddenException('No tienes permisos');
      }
    }

    return next.handle();
  }
}
