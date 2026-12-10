import { BadRequestException } from '@nestjs/common';
import {
  assertPuedePublicarCaficultor,
  tieneAutorizacionFirmada,
} from './caficultor.rules';

// Ley 1581: sin autorización firmada (documento + fecha) no se publica.
describe('Regla de autorización del caficultor', () => {
  const ahora = new Date('2026-12-10T12:00:00Z');
  const firmada = {
    autorizacionUrl: 'https://res.cloudinary.com/x/autorizacion.pdf',
    autorizacionFecha: '2026-12-01',
  };

  it('con documento y fecha pasada hay autorización', () => {
    expect(tieneAutorizacionFirmada(firmada, ahora)).toBe(true);
  });

  it.each([
    ['sin documento', { autorizacionFecha: '2026-12-01' }],
    [
      'documento vacío',
      { autorizacionUrl: '   ', autorizacionFecha: '2026-12-01' },
    ],
    ['sin fecha', { autorizacionUrl: 'https://x/a.pdf' }],
    [
      'fecha inválida',
      { autorizacionUrl: 'https://x/a.pdf', autorizacionFecha: 'no' },
    ],
    [
      'fecha futura',
      { autorizacionUrl: 'https://x/a.pdf', autorizacionFecha: '2027-01-01' },
    ],
  ])('%s → no hay autorización', (_caso, datos) => {
    expect(tieneAutorizacionFirmada(datos as any, ahora)).toBe(false);
  });

  it('no deja publicar sin autorización', () => {
    expect(() =>
      assertPuedePublicarCaficultor({ publicado: true }, ahora),
    ).toThrow(BadRequestException);
    expect(() =>
      assertPuedePublicarCaficultor(
        { publicado: true, autorizacionUrl: 'https://x/a.pdf' },
        ahora,
      ),
    ).toThrow('autorización firmada');
  });

  it('deja publicar con autorización', () => {
    expect(() =>
      assertPuedePublicarCaficultor({ publicado: true, ...firmada }, ahora),
    ).not.toThrow();
  });

  it('un caficultor NO publicado se puede guardar sin autorización (borrador)', () => {
    expect(() =>
      assertPuedePublicarCaficultor({ publicado: false }, ahora),
    ).not.toThrow();
    expect(() => assertPuedePublicarCaficultor({}, ahora)).not.toThrow();
  });
});
