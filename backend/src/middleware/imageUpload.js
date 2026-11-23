import multer from 'multer';
import { ApiError } from '../utils/ApiError.js';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Identifies the image type from the file's first bytes. The client-supplied
 * filename and Content-Type are ignored: only these formats are accepted, and
 * SVG (which can carry scripts) is deliberately not among them.
 */
export function detectImageType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { extension: 'jpg', contentType: 'image/jpeg' };
  }
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buffer.length >= 8 && pngSignature.every((byte, i) => buffer[i] === byte)) {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { extension: 'webp', contentType: 'image/webp' };
  }
  return null;
}

const parseSingleImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0, parts: 1 },
}).single('image');

/**
 * Accepts one multipart field named `image` and sets
 * `req.image = { buffer, size, extension, contentType }`.
 */
export function imageUpload(req, res, next) {
  parseSingleImage(req, res, (error) => {
    if (error) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new ApiError(413, 'FILE_TOO_LARGE', 'Images must be 5 MB or smaller'));
      }
      if (error instanceof multer.MulterError) {
        return next(ApiError.badRequest('Upload exactly one file in the "image" field'));
      }
      return next(ApiError.badRequest('The upload could not be read'));
    }

    if (!req.file) {
      return next(
        ApiError.validation([
          { location: 'body', path: 'image', message: 'Choose an image file to upload' },
        ]),
      );
    }

    const type = detectImageType(req.file.buffer);
    if (!type) {
      return next(
        new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Images must be JPEG, PNG or WebP files'),
      );
    }

    req.image = { buffer: req.file.buffer, size: req.file.size, ...type };
    return next();
  });
}
