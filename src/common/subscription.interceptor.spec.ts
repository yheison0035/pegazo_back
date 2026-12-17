import { of } from 'rxjs';
import { HttpException } from '@nestjs/common';
import { SubscriptionInterceptor } from './subscription.interceptor';

// El chat de SOPORTE es el canal de activacion: NO debe bloquearse aunque la
// empresa este sin pagar (selfRegistered). El resto de escrituras si se bloquean
// con 402 REGISTRATION_PENDING.

function ctxFor(method: string, url: string, user: any) {
  const req = { method, originalUrl: url, url, user };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as any;
}

function nextSpy() {
  const handle = jest.fn(() => of('ok'));
  return { handle } as any;
}

const selfUnpaid = {
  role: 'SUPER_ADMIN',
  companyId: 1,
  selfRegistered: true,
  paidUntil: null,
  startDate: new Date('2026-01-01'),
  paymentDay: null,
};

describe('SubscriptionInterceptor · soporte siempre disponible', () => {
  const it0 = new SubscriptionInterceptor();

  it('bloquea una escritura normal de empresa auto-registrada sin pagar', () => {
    const next = nextSpy();
    try {
      it0.intercept(ctxFor('POST', '/customers', selfUnpaid), next);
      fail('deberia lanzar 402');
    } catch (e) {
      expect(e).toBeInstanceOf(HttpException);
      expect((e as HttpException).getStatus()).toBe(402);
      expect((e as HttpException).getResponse()).toMatchObject({
        error: 'REGISTRATION_PENDING',
      });
    }
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('PERMITE enviar un mensaje de soporte (POST /support)', () => {
    const next = nextSpy();
    it0.intercept(ctxFor('POST', '/support', selfUnpaid), next);
    expect(next.handle).toHaveBeenCalled();
  });

  it('PERMITE subir una imagen al soporte (POST /support/upload)', () => {
    const next = nextSpy();
    it0.intercept(ctxFor('POST', '/support/upload', selfUnpaid), next);
    expect(next.handle).toHaveBeenCalled();
  });

  it('las lecturas (GET) siempre pasan', () => {
    const next = nextSpy();
    it0.intercept(ctxFor('GET', '/customers', selfUnpaid), next);
    expect(next.handle).toHaveBeenCalled();
  });

  it('la plataforma (SUPER_PLATFORM_ADMIN) no se bloquea', () => {
    const next = nextSpy();
    it0.intercept(
      ctxFor('POST', '/customers', {
        role: 'SUPER_PLATFORM_ADMIN',
        companyId: 1,
      }),
      next,
    );
    expect(next.handle).toHaveBeenCalled();
  });
});
