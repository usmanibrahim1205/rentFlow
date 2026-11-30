import sharp from 'sharp';
import { MAX_IMAGE_BYTES } from '../middleware/imageUpload.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Public equipment photos (Phase 10D, DID-10A-01).
 *
 * Uploaded catalogue images are published at /uploads/equipment, so before
 * they are stored they are decoded and re-encoded in the SAME format:
 *   - the decode proves the file is a real JPEG / PNG / WebP image (the
 *     magic-byte check in imageUpload.js runs first and still decides the type);
 *   - EXIF orientation is applied to the pixels, then ALL metadata (EXIF incl.
 *     GPS and camera serials, XMP, IPTC, comments, embedded ICC profiles) is
 *     dropped: sharp writes none unless asked to, and colours are converted
 *     to sRGB so dropping the profile does not shift them;
 *   - decompression bombs are refused (limitInputPixels), and very large
 *     photos are downscaled to at most MAX_EDGE px (catalogue display needs
 *     far less; smaller images keep their dimensions);
 *   - only the first frame of an animated PNG/WebP is kept.
 * The stored file is never larger than the existing 5 MB upload limit.
 *
 * PRIVATE inspection evidence never passes through here: it is stored
 * byte-for-byte as recorded (see operations.routes.js), and only temporary
 * AI copies are stripped (vendorAi/images.js).
 */
export const MAX_EDGE = 2560;
export const MAX_INPUT_PIXELS = 40_000_000;
const QUALITY = { jpg: 86, webp: 84 };

function encoder(pipeline, extension, quality) {
  if (extension === 'jpg') return pipeline.jpeg({ quality, mozjpeg: true });
  if (extension === 'webp') return pipeline.webp({ quality });
  return pipeline.png({ compressionLevel: 9, palette: false });
}

export async function sanitizePublicImage({ buffer, extension, contentType }) {
  const encode = (quality) =>
    encoder(
      sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error', animated: false })
        .rotate()
        .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
        .toColourspace('srgb'),
      extension,
      quality,
    ).toBuffer({ resolveWithObject: true });

  let result;
  try {
    result = await encode(QUALITY[extension]);
    if (result.data.length > MAX_IMAGE_BYTES && extension !== 'png') result = await encode(70);
  } catch {
    throw new ApiError(
      422,
      'INVALID_IMAGE',
      'The image could not be read. Upload a valid JPEG, PNG or WebP photo (at most 40 megapixels).',
    );
  }
  if (result.data.length > MAX_IMAGE_BYTES) {
    throw new ApiError(413, 'FILE_TOO_LARGE', 'Images must be 5 MB or smaller');
  }
  return {
    buffer: result.data,
    size: result.data.length,
    extension,
    contentType,
    width: result.info.width,
    height: result.info.height,
  };
}
