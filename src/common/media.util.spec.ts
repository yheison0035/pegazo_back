import {
  IMAGE_ONLY_WHERE,
  cloudinaryResourceType,
  firstImageUrl,
  isVideoUrl,
} from './media.util';

// Galería de productos con videos cortos: un video se reconoce por la URL de
// Cloudinary (/video/upload/) o por su extensión. La imagen principal (cards,
// listados, SEO) es siempre la primera foto, nunca un video.
const FOTO = 'https://res.cloudinary.com/demo/image/upload/v1/inventory/tv.jpg';
const VIDEO =
  'https://res.cloudinary.com/demo/video/upload/v1/inventory/tv-demo.mp4';

describe('media.util · fotos y videos de la galería', () => {
  it('reconoce un video por la URL de Cloudinary o por la extensión', () => {
    expect(isVideoUrl(VIDEO)).toBe(true);
    expect(
      isVideoUrl('https://res.cloudinary.com/demo/video/upload/v1/abc'),
    ).toBe(true);
    expect(isVideoUrl('https://cdn.x.com/a.MP4')).toBe(true);
    expect(isVideoUrl('https://cdn.x.com/a.webm?v=2')).toBe(true);
    expect(isVideoUrl('https://cdn.x.com/a.mov')).toBe(true);
  });

  it('las fotos y los valores vacíos no son video', () => {
    expect(isVideoUrl(FOTO)).toBe(false);
    expect(isVideoUrl('https://cdn.x.com/a.webp')).toBe(false);
    expect(isVideoUrl(null)).toBe(false);
    expect(isVideoUrl(undefined)).toBe(false);
    expect(isVideoUrl('')).toBe(false);
  });

  it('cloudinaryResourceType devuelve video/image según la URL', () => {
    expect(cloudinaryResourceType(VIDEO)).toBe('video');
    expect(cloudinaryResourceType(FOTO)).toBe('image');
  });

  it('firstImageUrl salta los videos (objetos { url } o strings)', () => {
    expect(firstImageUrl([{ url: VIDEO }, { url: FOTO }])).toBe(FOTO);
    expect(firstImageUrl([VIDEO, FOTO])).toBe(FOTO);
    expect(firstImageUrl([FOTO, VIDEO])).toBe(FOTO);
  });

  it('firstImageUrl devuelve null si no hay fotos (solo videos o vacío)', () => {
    expect(firstImageUrl([{ url: VIDEO }])).toBeNull();
    expect(firstImageUrl([])).toBeNull();
    expect(firstImageUrl(null)).toBeNull();
    expect(firstImageUrl([{ url: null }, null])).toBeNull();
  });

  it('IMAGE_ONLY_WHERE excluye la ruta de video y las extensiones', () => {
    const not = IMAGE_ONLY_WHERE.NOT as any[];
    expect(not).toContainEqual({ url: { contains: '/video/upload/' } });
    for (const ext of ['.mp4', '.webm', '.mov']) {
      expect(not).toContainEqual({
        url: { endsWith: ext, mode: 'insensitive' },
      });
    }
  });
});
