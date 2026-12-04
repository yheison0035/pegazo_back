import { InventoryService } from './inventory.service';
import { EcommerceService } from '@/ecommerce/ecommerce.service';
import { IMAGE_ONLY_WHERE } from '@/common/media.util';

// Videos cortos en la galería del producto (misma tabla InventoryImage):
//  - se suben a Cloudinary ANTES de la transacción (un video tarda más que el
//    límite de una transacción) y se descartan si la BD falla;
//  - al quitarlos se borran de Cloudinary con resource_type 'video';
//  - la imagen principal de cards/listados nunca es un video.
const FOTO = 'https://res.cloudinary.com/demo/image/upload/v1/inventory/tv.jpg';
const VIDEO =
  'https://res.cloudinary.com/demo/video/upload/v1/inventory/tv-demo.mp4';

const admin = { id: 7, role: 'ADMIN', companyId: 10 };

const build = (images: any[] = []) => {
  let nextId = 100;
  const tx: any = {
    inventoryImage: {
      delete: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockImplementation(() => ({ id: nextId++ })),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma: any = {
    inventory: {
      findFirst: jest.fn().mockResolvedValue({
        id: 1,
        images,
        category: { name: 'TV' },
        brand: null,
      }),
    },
    $transaction: jest.fn().mockImplementation((fn: any) => fn(tx)),
  };
  const cloudinary: any = {
    uploadImage: jest
      .fn()
      .mockImplementation((file: Express.Multer.File) =>
        Promise.resolve(
          file.mimetype.startsWith('video/')
            ? { url: VIDEO, publicId: 'inventory/TV/clip' }
            : { url: FOTO, publicId: 'inventory/TV/foto' },
        ),
      ),
    deleteImage: jest.fn().mockResolvedValue({ result: 'ok' }),
  };
  const svc = new InventoryService(
    prisma,
    cloudinary,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { svc, prisma, tx, cloudinary };
};

const file = (mimetype: string) =>
  ({ mimetype, buffer: Buffer.from('x') }) as Express.Multer.File;

describe('InventoryService.syncProductImages · videos', () => {
  it('sube un video junto a una foto y respeta el orden', async () => {
    const { svc, tx, cloudinary } = build([
      { id: 1, url: FOTO, publicId: 'a' },
    ]);
    await svc.syncProductImages(
      1,
      [file('video/mp4')],
      [1],
      ['1', 'NEW'],
      admin,
    );
    expect(cloudinary.uploadImage).toHaveBeenCalledWith(
      expect.objectContaining({ mimetype: 'video/mp4' }),
      'inventory/TV',
    );
    expect(tx.inventoryImage.create).toHaveBeenCalledWith({
      data: {
        inventoryId: 1,
        url: VIDEO,
        publicId: 'inventory/TV/clip',
        position: 1000,
      },
    });
    expect(tx.inventoryImage.update).toHaveBeenCalledWith({
      where: { id: 100 },
      data: { position: 1 },
    });
    expect(cloudinary.deleteImage).not.toHaveBeenCalled();
  });

  it('al quitar un video lo borra de Cloudinary con resource_type video', async () => {
    const { svc, tx, cloudinary } = build([
      { id: 1, url: FOTO, publicId: 'inventory/TV/foto' },
      { id: 2, url: VIDEO, publicId: 'inventory/TV/clip' },
    ]);
    await svc.syncProductImages(1, [], [], [], admin);
    expect(tx.inventoryImage.delete).toHaveBeenCalledTimes(2);
    expect(cloudinary.deleteImage).toHaveBeenCalledWith(
      'inventory/TV/foto',
      'image',
    );
    expect(cloudinary.deleteImage).toHaveBeenCalledWith(
      'inventory/TV/clip',
      'video',
    );
  });

  it('si la transacción falla descarta lo subido y conserva lo existente', async () => {
    const { svc, prisma, cloudinary } = build([
      { id: 1, url: FOTO, publicId: 'inventory/TV/foto' },
    ]);
    prisma.$transaction.mockRejectedValueOnce(new Error('BD caída'));
    await expect(
      svc.syncProductImages(1, [file('video/mp4')], [], [], admin),
    ).rejects.toThrow('BD caída');
    // Se borra el video recién subido, NO la foto que seguía en la BD.
    expect(cloudinary.deleteImage).toHaveBeenCalledTimes(1);
    expect(cloudinary.deleteImage).toHaveBeenCalledWith(
      'inventory/TV/clip',
      'video',
    );
  });

  it('si falla una subida a Cloudinary no toca la BD', async () => {
    const { svc, prisma, cloudinary } = build([]);
    cloudinary.uploadImage
      .mockResolvedValueOnce({ url: FOTO, publicId: 'inventory/TV/foto' })
      .mockRejectedValueOnce(new Error('Cloudinary'));
    await expect(
      svc.syncProductImages(
        1,
        [file('image/jpeg'), file('video/mp4')],
        [],
        [],
        admin,
      ),
    ).rejects.toThrow('Cloudinary');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(cloudinary.deleteImage).toHaveBeenCalledWith(
      'inventory/TV/foto',
      'image',
    );
  });
});

describe('Imagen principal · nunca un video', () => {
  it('catálogo público: image es la primera foto; images conserva el video', async () => {
    const prisma: any = {
      company: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 10, publicPageEnabled: true }),
      },
      inventory: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 1,
            name: 'TV',
            description: null,
            salePrice: 100,
            onlinePrice: null,
            available: true,
            trackStock: true,
            category: { id: 3, name: 'TV' },
            images: [{ url: VIDEO }, { url: FOTO }],
            variants: [{ stock: 2 }],
            features: [],
            specifications: [],
          },
        ]),
      },
    };
    const svc = new InventoryService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const res: any = await svc.publicCatalog('mi-tienda');
    const json = JSON.stringify(res);
    expect(json).toContain(`"image":"${FOTO}"`);
    expect(json).toContain(`"images":["${VIDEO}","${FOTO}"]`);
  });

  it('tienda: búsqueda devuelve image = primera foto y images con el video', async () => {
    const prisma: any = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
      inventory: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 1,
            name: 'TV',
            slug: 'tv',
            description: null,
            salePrice: 100,
            onlinePrice: null,
            trackStock: true,
            allowBackorder: false,
            onlineStock: null,
            category: { name: 'Televisores' },
            brand: null,
            images: [{ url: VIDEO }, { url: FOTO }],
            variants: [],
          },
        ]),
      },
    };
    const svc = new EcommerceService(prisma, {} as any);
    const res: any = await svc.searchProducts('tv', { localId: 1 } as any);
    expect(res.data[0].image).toBe(FOTO);
    expect(res.data[0].images).toEqual([VIDEO, FOTO]);
  });

  it('tienda: sitemap pide solo fotos para la imagen principal', async () => {
    const prisma: any = {
      inventory: {
        findMany: jest.fn().mockResolvedValue([
          {
            slug: 'tv',
            updatedAt: new Date(),
            category: { name: 'TV' },
            images: [{ url: FOTO }],
          },
        ]),
      },
    };
    const svc = new EcommerceService(prisma, {} as any);
    const res: any = await svc.getProductsForSitemap({ localId: 1 } as any);
    const args = prisma.inventory.findMany.mock.calls[0][0];
    expect(args.select.images.where).toEqual(IMAGE_ONLY_WHERE);
    expect(res[0].image).toBe(FOTO);
  });
});
