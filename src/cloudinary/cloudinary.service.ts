import { Injectable, Inject } from '@nestjs/common';
import { v2 as Cloudinary } from 'cloudinary';

@Injectable()
export class CloudinaryService {
  constructor(
    @Inject('CLOUDINARY')
    private cloudinary: typeof Cloudinary,
  ) {}

  // Sube una imagen. Si el archivo es un video (galería de productos) se sube
  // como recurso de video; las imágenes conservan el comportamiento de siempre.
  async uploadImage(
    file: Express.Multer.File,
    folder: string,
    publicId?: string,
  ): Promise<{ url: string; publicId: string }> {
    const isVideo = String(file?.mimetype || '').startsWith('video/');
    return new Promise((resolve, reject) => {
      this.cloudinary.uploader
        .upload_stream(
          {
            folder,
            public_id: publicId,
            overwrite: !!publicId,
            ...(isVideo ? { resource_type: 'video' as const } : {}),
          },
          (error, result) => {
            if (error) return reject(error);
            if (!result) return reject(new Error('Upload failed'));

            resolve({
              url: result.secure_url,
              publicId: result.public_id,
            });
          },
        )
        .end(file.buffer);
    });
  }

  // Sube cualquier archivo (PDF, imagen…) como documento soporte.
  async uploadFile(
    file: Express.Multer.File,
    folder: string,
  ): Promise<{ url: string; publicId: string }> {
    return new Promise((resolve, reject) => {
      this.cloudinary.uploader
        .upload_stream(
          { folder, resource_type: 'auto' },
          (error, result) => {
            if (error) return reject(error);
            if (!result) return reject(new Error('Upload failed'));
            resolve({ url: result.secure_url, publicId: result.public_id });
          },
        )
        .end(file.buffer);
    });
  }

  // Borra un recurso. Los videos exigen resource_type 'video' (por defecto
  // Cloudinary asume imagen y no los encontraría).
  async deleteImage(publicId: string, resourceType?: 'image' | 'video') {
    if (resourceType === 'video') {
      return this.cloudinary.uploader.destroy(publicId, {
        resource_type: 'video',
      });
    }
    return this.cloudinary.uploader.destroy(publicId);
  }
}
