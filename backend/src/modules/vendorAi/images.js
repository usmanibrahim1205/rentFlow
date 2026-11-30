import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { imageProcessingStatus } from '../../config/dependencySafety.js';
import { ApiError } from '../../utils/ApiError.js';
import { detectImageType, MAX_IMAGE_BYTES } from '../../middleware/imageUpload.js';

/**
 * Provider-bound copies of PRIVATE inspection evidence (Phase 8).
 *
 * Only evidence keys already recorded on the reservation's allocation are
 * read (callers verify ownership/association first); the original files are
 * never modified. Each temporary copy is decoded (proving it is a real
 * JPEG/PNG/WebP image), auto-rotated, downscaled to at most 1280 px,
 * re-encoded as JPEG and stripped of ALL metadata (EXIF, GPS, XMP, ICC) — sharp
 * writes no metadata unless asked to. Copies exist only in memory for the
 * request. Sizes and counts are bounded.
 */

const MAX_EDGE = 1280;
const MAX_INPUT_PIXELS = 40_000_000;

export async function prepareImage(
  storage,
  record,
  { maxBytes, isProduction = false, status = imageProcessingStatus() },
) {
  // DEP-10A-01 defence in depth: production refuses to start with an unpatched
  // sharp (config/dependencySafety.js); should that ever be bypassed, the
  // decoder is still not reached.
  if (isProduction && !status.patched) {
    throw new ApiError(
      503,
      'IMAGE_ANALYSIS_UNAVAILABLE',
      'Image analysis is unavailable until the image library is updated. The normal inspection workflow is unaffected.',
    );
  }
  let original;
  try {
    original = await readFile(storage.pathFor(record.key));
  } catch {
    throw new ApiError(404, 'EVIDENCE_MISSING', 'An evidence file could not be read');
  }
  if (original.length > MAX_IMAGE_BYTES || !detectImageType(original)) {
    throw new ApiError(
      422,
      'INVALID_IMAGE',
      'Evidence must be a JPEG, PNG or WebP image of at most 5 MB',
    );
  }
  let output;
  try {
    const encode = (quality) =>
      sharp(original, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
        .rotate()
        .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
    output = await encode(80);
    if (output.length > maxBytes) output = await encode(55);
  } catch {
    throw new ApiError(422, 'INVALID_IMAGE', 'An evidence image could not be decoded');
  }
  if (output.length > maxBytes) {
    throw new ApiError(
      422,
      'IMAGE_TOO_LARGE',
      'An evidence image is too large to analyse even after compression',
    );
  }
  return {
    mimeType: 'image/jpeg',
    data: output.toString('base64'),
    bytes: output.length,
    // Identifies exactly which original was analysed (for the analysis record).
    sha256: createHash('sha256').update(original).digest('hex'),
  };
}
