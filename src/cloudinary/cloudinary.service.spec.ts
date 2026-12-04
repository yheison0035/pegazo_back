import { CloudinaryService } from './cloudinary.service';

// Subida y borrado en Cloudinary: los videos de la galería de productos van con
// resource_type 'video'; las imágenes conservan el comportamiento de siempre.
const build = () => {
  const end = jest.fn();
  const uploader = {
    upload_stream: jest.fn((options: any, cb: any) => {
      // Simula la respuesta de Cloudinary al terminar el stream.
      end.mockImplementation(() =>
        cb(null, {
          secure_url: 'https://res.cloudinary.com/demo/x',
          public_id: 'inventory/x',
        }),
      );
      return { end };
    }),
    destroy: jest.fn().mockResolvedValue({ result: 'ok' }),
  };
  const svc = new CloudinaryService({ uploader } as any);
  return { svc, uploader, end };
};

const file = (mimetype: string) =>
  ({ mimetype, buffer: Buffer.from('x') }) as Express.Multer.File;

describe('CloudinaryService · fotos y videos', () => {
  it('un archivo video/* se sube con resource_type video', async () => {
    const { svc, uploader } = build();
    const res = await svc.uploadImage(file('video/mp4'), 'inventory/TV');
    const options = uploader.upload_stream.mock.calls[0][0];
    expect(options.resource_type).toBe('video');
    expect(options.folder).toBe('inventory/TV');
    expect(res).toEqual({
      url: 'https://res.cloudinary.com/demo/x',
      publicId: 'inventory/x',
    });
  });

  it('una imagen se sube como siempre (sin resource_type)', async () => {
    const { svc, uploader } = build();
    await svc.uploadImage(file('image/jpeg'), 'inventory/TV');
    const options = uploader.upload_stream.mock.calls[0][0];
    expect(options).not.toHaveProperty('resource_type');
    expect(options).toEqual({
      folder: 'inventory/TV',
      public_id: undefined,
      overwrite: false,
    });
  });

  it('deleteImage de un video usa resource_type video', async () => {
    const { svc, uploader } = build();
    await svc.deleteImage('inventory/clip', 'video');
    expect(uploader.destroy).toHaveBeenCalledWith('inventory/clip', {
      resource_type: 'video',
    });
  });

  it('deleteImage de una imagen se llama igual que antes', async () => {
    const { svc, uploader } = build();
    await svc.deleteImage('avatars/user_1');
    await svc.deleteImage('inventory/foto', 'image');
    expect(uploader.destroy).toHaveBeenNthCalledWith(1, 'avatars/user_1');
    expect(uploader.destroy).toHaveBeenNthCalledWith(2, 'inventory/foto');
  });
});
