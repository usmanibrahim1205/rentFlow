/**
 * Downloads the openly licensed product photographs listed in
 * scripts/catalog/image-credits.json into scripts/catalog/images/<slug>.jpg.
 *
 *   node scripts/catalog/fetch-images.js            (only missing files)
 *   node scripts/catalog/fetch-images.js --force    (re-download everything)
 *
 * Every photo is decoded and re-encoded as a JPEG of at most 1600 px with all
 * metadata (EXIF/GPS, XMP, ICC) dropped. Sources are Wikimedia Commons and
 * Flickr under CC0, the Public Domain Mark, CC BY or CC BY-SA; the credits
 * file records the author, licence and source page that attribution requires.
 * The seed (scripts/seed-inventory.js) reads the local files, so seeding works
 * offline once this has run.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import sharp from 'sharp';

const HERE = fileURLToPath(new URL('.', import.meta.url));
export const IMAGE_DIR = fileURLToPath(new URL('./images/', import.meta.url));
export const CREDITS_FILE = fileURLToPath(new URL('./image-credits.json', import.meta.url));
const USER_AGENT = 'RentFlowCatalogSeed/1.0 (local development seed)';
const MAX_EDGE = 1600;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const exists = (file) =>
  stat(file).then(
    () => true,
    () => false,
  );

async function download(url) {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    if (res.status !== 429 && res.status < 500) throw new Error(`${res.status} for ${url}`);
    await sleep(attempt * 4000); // rate limited: back off
  }
  throw new Error(`gave up on ${url}`);
}

export async function fetchCatalogImages({ force = false, log = console.log } = {}) {
  const credits = JSON.parse(await readFile(CREDITS_FILE, 'utf8'));
  await mkdir(IMAGE_DIR, { recursive: true });
  let fetched = 0;
  for (const [slug, credit] of Object.entries(credits)) {
    const file = `${IMAGE_DIR}${slug}.jpg`;
    if (!force && (await exists(file))) continue;
    const raw = await download(credit.downloadUrl);
    const jpeg = await sharp(raw, { limitInputPixels: 60_000_000, failOn: 'error' })
      .rotate()
      .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();
    await writeFile(file, jpeg);
    fetched += 1;
    log(`  ${slug}.jpg (${Math.round(jpeg.length / 1024)} KB)`);
    await sleep(1500); // be gentle with the image hosts
  }
  return { total: Object.keys(credits).length, fetched };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values } = parseArgs({ options: { force: { type: 'boolean', default: false } } });
  const { total, fetched } = await fetchCatalogImages({ force: values.force });
  console.log(`Catalogue images: ${fetched} downloaded, ${total - fetched} already present (${HERE}images)`);
}
