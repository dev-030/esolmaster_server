import { Inject, Injectable } from '@nestjs/common';
import { v2 as Cloudinary } from 'cloudinary';
import { Readable } from 'stream';

@Injectable()
export class UploadService {
  constructor(
    @Inject('CLOUDINARY') private readonly cloudinary: typeof Cloudinary,
  ) {}

  private async uploadToCloudinary(
    file: Express.Multer.File,
    folder: string,
    resourceType: 'image' | 'video' = 'image',
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const uploadStream = this.cloudinary.uploader.upload_stream(
        {
          folder,
          resource_type: resourceType,
        },
        (error, result) => {
          if (error) return reject(error);
          resolve(result?.secure_url as string);
        },
      );

      Readable.from(file.buffer).pipe(uploadStream);
    });
  }

  async uploadSingleImage(
    file: Express.Multer.File,
    folder = 'vocubulary_images',
  ): Promise<string> {
    return this.uploadToCloudinary(file, folder, 'image');
  }

  async uploadGeneratedAudio(
    audio: Buffer,
    publicId: string,
  ): Promise<{ secureUrl: string; publicId: string }> {
    return new Promise((resolve, reject) => {
      const uploadStream = this.cloudinary.uploader.upload_stream(
        {
          folder: 'generated_speech',
          public_id: publicId,
          resource_type: 'video',
          // Stored as small mono MP3 (~12x smaller than WAV) so it loads fast on slow connections.
          format: 'mp3',
          transformation: [{ audio_codec: 'mp3', bit_rate: '32k', audio_frequency: 22050 }],
          overwrite: true,
        },
        (error, result) => {
          if (error) return reject(error);
          if (!result?.secure_url || !result.public_id) {
            return reject(new Error('Cloudinary did not return an audio asset'));
          }
          resolve({ secureUrl: result.secure_url, publicId: result.public_id });
        },
      );

      Readable.from(audio).pipe(uploadStream);
    });
  }

  async uploadTemporaryPdf(file: Express.Multer.File): Promise<{ secure_url: string, public_id: string }> {    return new Promise((resolve, reject) => {
      const uploadStream = this.cloudinary.uploader.upload_stream(
        { folder: 'temp_pdfs', resource_type: 'image' },
        (error, result) => {
          if (error) return reject(error);
          resolve({ secure_url: result?.secure_url as string, public_id: result?.public_id as string });
        },
      );
      Readable.from(file.buffer).pipe(uploadStream);
    });
  }

  generateCropUrl(publicId: string, page: number, x: number, y: number, w: number, h: number): string {
    return this.cloudinary.url(publicId, {
      page,
      format: 'png',
      transformation: [
        { crop: 'crop', gravity: 'north_west', x, y, width: w, height: h, flags: 'relative' }
      ]
    });
  }

  async deleteFile(publicId: string, resourceType: 'image' | 'video' = 'image'): Promise<void> {
    await this.cloudinary.uploader.destroy(publicId, { resource_type: resourceType, invalidate: true });
  }
}
