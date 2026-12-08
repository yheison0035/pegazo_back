import { sanitizeEcommerceContent, isFeatured } from './ecommerce-content.util';

describe('sanitizeEcommerceContent', () => {
  it('devuelve null cuando no hay nada útil', () => {
    expect(sanitizeEcommerceContent(null)).toBeNull();
    expect(sanitizeEcommerceContent({})).toBeNull();
    expect(sanitizeEcommerceContent({ featured: false })).toBeNull();
    expect(sanitizeEcommerceContent({ warranty: '   ' })).toBeNull();
    expect(sanitizeEcommerceContent('x' as any)).toBeNull();
    expect(sanitizeEcommerceContent([] as any)).toBeNull();
  });

  it('conserva featured true, garantía y viñetas (recortadas)', () => {
    const out = sanitizeEcommerceContent({
      featured: true,
      warranty: '  6 meses de garantía  ',
      highlights: ['Potente', '  ', 'Fácil de usar', 123],
    });
    expect(out).toEqual({
      featured: true,
      warranty: '6 meses de garantía',
      highlights: ['Potente', 'Fácil de usar'],
    });
  });

  it('solo acepta bloques de uso con URL http(s); descarta urls inseguras', () => {
    const out = sanitizeEcommerceContent({
      usage: [
        { type: 'image', url: 'https://res.cloudinary.com/a.jpg', title: 'Paso 1' },
        { type: 'video', url: 'http://x.com/v.mp4', text: 'Mira' },
        { type: 'image', url: 'javascript:alert(1)' },
        { type: 'image', url: 'data:image/png;base64,AAAA' },
        { type: 'image' },
        { type: 'raro', url: 'https://res.cloudinary.com/b.png' },
      ],
    });
    expect(out?.usage).toEqual([
      { type: 'image', url: 'https://res.cloudinary.com/a.jpg', title: 'Paso 1' },
      { type: 'video', url: 'http://x.com/v.mp4', text: 'Mira' },
      { type: 'image', url: 'https://res.cloudinary.com/b.png' },
    ]);
  });

  it('isFeatured es tolerante a null/forma vieja', () => {
    expect(isFeatured(null)).toBe(false);
    expect(isFeatured({ featured: true })).toBe(true);
    expect(isFeatured({ featured: 'si' })).toBe(false);
  });

  it('sanea FAQ: exige pregunta Y respuesta, recorta y descarta incompletas', () => {
    const out = sanitizeEcommerceContent({
      faq: [
        { q: ' ¿Cuánto dura? ', a: ' 6 horas ' },
        { q: 'Solo pregunta', a: '' },
        { q: '', a: 'Solo respuesta' },
        { q: 'raro' },
        'no-objeto',
      ],
    });
    expect(out?.faq).toEqual([{ q: '¿Cuánto dura?', a: '6 horas' }]);
  });
});
