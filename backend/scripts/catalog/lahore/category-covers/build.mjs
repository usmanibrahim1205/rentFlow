/**
 * Converts the supplied category cover PNGs (project-root `categories/`) to WebP:
 * <slug>-1200.webp (full) and <slug>-640.webp (phones / narrow tiles). Square
 * composition and background are kept as supplied (resize only, no crop);
 * metadata is stripped. Run from backend/: node scripts/catalog/lahore/category-covers/build.mjs
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { COVER_SOURCES } from './sources.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_DIR = path.resolve(HERE, '../../../../../categories');

await mkdir(HERE, { recursive: true });
for (const [slug, file] of Object.entries(COVER_SOURCES)) {
  const input = path.join(SOURCE_DIR, file);
  for (const [width, quality] of [
    [1200, 88],
    [640, 84],
  ]) {
    const out = path.join(HERE, `${slug}-${width}.webp`);
    const info = await sharp(input)
      .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
      .webp({ quality, effort: 6, smartSubsample: true })
      .toFile(out);
    console.log(`${slug}-${width}.webp ${info.width}x${info.height} ${(info.size / 1024).toFixed(0)} KB`);
  }
}
