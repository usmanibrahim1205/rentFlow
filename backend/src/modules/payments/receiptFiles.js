import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import multer from 'multer';
import sharp from 'sharp';
import { detectImageType } from '../../middleware/imageUpload.js';
import { ApiError } from '../../utils/ApiError.js';
import { prepareImage } from '../vendorAi/images.js';

/**
 * Payment receipt files (prepaid checkout). The type is decided from the bytes,
 * never the client's filename or Content-Type: JPEG / PNG / WebP images that
 * actually decode, or a plain PDF. PDFs with scripts, launch actions, embedded
 * files or forms are refused, as are encrypted ones (they cannot be read).
 */

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_PDF_PAGES = 4;
const MAX_INPUT_PIXELS = 40_000_000;
const PDF_ACTIVE_CONTENT =
  /\/(?:JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA|AcroForm|OpenAction)\b/;

export function detectReceiptType(buffer) {
  const image = detectImageType(buffer);
  if (image) return image;
  if (buffer.length > 8 && buffer.toString('latin1', 0, 5) === '%PDF-') {
    return { extension: 'pdf', contentType: 'application/pdf' };
  }
  return null;
}

/** Validates actual content; throws a customer-readable ApiError. */
export async function validateReceipt(buffer) {
  if (!buffer?.length) {
    throw ApiError.validation([{ location: 'body', path: 'receipt', message: 'Choose a file' }]);
  }
  if (buffer.length > MAX_RECEIPT_BYTES) {
    throw new ApiError(413, 'FILE_TOO_LARGE', 'Receipts must be 5 MB or smaller');
  }
  const type = detectReceiptType(buffer);
  if (!type) {
    throw new ApiError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Upload a JPEG, PNG or WebP image, or a PDF receipt',
    );
  }
  if (type.extension === 'pdf') {
    const text = buffer.toString('latin1');
    if (!/%%EOF\s*$/.test(text.slice(-1024))) {
      throw new ApiError(422, 'INVALID_RECEIPT', 'This PDF looks incomplete or damaged');
    }
    if (/\/Encrypt\b/.test(text)) {
      throw new ApiError(422, 'INVALID_RECEIPT', 'Password-protected PDFs cannot be read');
    }
    if (PDF_ACTIVE_CONTENT.test(text)) {
      throw new ApiError(422, 'INVALID_RECEIPT', 'This PDF contains content that is not allowed');
    }
    const pages = (text.match(/\/Type\s*\/Page\b/g) ?? []).length;
    if (pages === 0 || pages > MAX_PDF_PAGES) {
      throw new ApiError(
        422,
        'INVALID_RECEIPT',
        `Receipts must be a PDF of 1–${MAX_PDF_PAGES} pages`,
      );
    }
    return { ...type, pages };
  }
  try {
    const meta = await sharp(buffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
    }).metadata();
    if (!meta.width || !meta.height || meta.width < 80 || meta.height < 80) {
      throw new Error('too small');
    }
    // Decode fully once: a truncated or corrupt image fails here, not at Gemini.
    await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .resize(32)
      .toBuffer();
  } catch {
    throw new ApiError(422, 'INVALID_RECEIPT', 'This image could not be read. Try another photo.');
  }
  return type;
}

export const sha256Of = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** One multipart field `receipt`, kept in memory (bounded) for validation. */
const parseReceipt = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_RECEIPT_BYTES, files: 1, fields: 0, parts: 1 },
}).single('receipt');

export function receiptUpload(req, res, next) {
  parseReceipt(req, res, (error) => {
    if (error) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new ApiError(413, 'FILE_TOO_LARGE', 'Receipts must be 5 MB or smaller'));
      }
      return next(ApiError.badRequest('Upload exactly one file in the "receipt" field'));
    }
    if (!req.file) {
      return next(
        ApiError.validation([{ location: 'body', path: 'receipt', message: 'Choose a file' }]),
      );
    }
    return next();
  });
}

/**
 * Provider-bound copy: images are re-encoded without metadata (shared with the
 * inspection pipeline); PDFs are re-read and re-checked, then sent as they are.
 */
export async function providerCopy(storage, receipt, { maxBytes, isProduction }) {
  if (receipt.contentType !== 'application/pdf') {
    const image = await prepareImage(
      storage,
      { key: receipt.storageKey },
      { maxBytes, isProduction },
    );
    return { mimeType: image.mimeType, data: image.data, bytes: image.bytes };
  }
  let original;
  try {
    original = await readFile(storage.pathFor(receipt.storageKey));
  } catch {
    throw new ApiError(404, 'RECEIPT_MISSING', 'The receipt file could not be read');
  }
  await validateReceipt(original);
  if (original.length > maxBytes) {
    throw new ApiError(422, 'RECEIPT_TOO_LARGE', 'This PDF is too large to read automatically');
  }
  return { mimeType: 'application/pdf', data: original.toString('base64'), bytes: original.length };
}
