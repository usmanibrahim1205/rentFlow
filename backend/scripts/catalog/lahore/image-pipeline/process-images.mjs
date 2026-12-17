// Downloads the final picks, normalises them to 1600x1200 WebP on an Ivory canvas (metadata stripped),
// dedupes by content hash and writes the provenance manifest images.json.
// usage: node process.mjs <final-picks.json> <outDir> <images.json>
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const sharp = createRequire('E:/Sem 5/WEB/RentFlow Proj/backend/package.json')('sharp');

const [, , picksFile, outDir, manifestFile] = process.argv;
const picks = JSON.parse(await readFile(picksFile, 'utf8'));
const C1 = JSON.parse(await readFile('candidates.json', 'utf8'));
const C2 = JSON.parse(await readFile('r2/candidates.json', 'utf8'));
const UA = 'RentFlowCatalogue/1.0 (https://rentflow.software; university project catalogue images)';
const W = 1600, H = 1200, BG = '#F6F5EF';
await mkdir(outDir, { recursive: true });
await mkdir('raw', { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    if (r.status === 429 || r.status >= 500) { await sleep(3000 * (attempt + 1)); continue; }
    throw new Error(`${r.status} ${url}`);
  }
  throw new Error(`gave up ${url}`);
}

function source([kind, key, idx]) {
  if (kind === 'p') return {
    host: 'Pexels', title: `Pexels photo ${key}`, creator: 'Pexels contributor (named on source page)',
    license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/',
    sourcePage: `https://www.pexels.com/photo/${key}/`,
    downloadUrl: `https://images.pexels.com/photos/${key}/pexels-photo-${key}.jpeg?auto=compress&cs=tinysrgb&w=1600`,
  };
  const c = (kind === 'c' ? C1 : C2)[key]?.[idx];
  if (!c) throw new Error(`missing candidate ${kind}/${key}/${idx}`);
  let url = c.downloadUrl;
  if (c.host === 'Wikimedia Commons' && c.thumb && c.width > 1920 && /\/\d+px-/.test(c.thumb)) url = c.thumb.split("?")[0].replace(/\/\d+px-/, "/1920px-");
  return { host: c.host, title: c.title, creator: c.creator || 'Unknown', license: c.license, licenseUrl: c.licenseUrl || '', sourcePage: c.sourcePage, downloadUrl: url };
}

const manifest = {};
const seen = new Map();
for (const [slug, list] of Object.entries(picks)) {
  manifest[slug] = [];
  let n = 0;
  for (const pick of list) {
    const src = source(pick);
    const rawFile = path.join('raw', createHash('sha1').update(src.downloadUrl).digest('hex') + '.bin');
    let buf;
    try { buf = await readFile(rawFile); } catch { buf = await get(src.downloadUrl); await writeFile(rawFile, buf); await sleep(src.host === 'Wikimedia Commons' ? 700 : 200); }
    const meta = await sharp(buf).metadata();
    const img = sharp(buf).rotate().flatten({ background: BG })
      .resize(W - 80, H - 80, { fit: 'inside', withoutEnlargement: true });
    const inner = await img.toBuffer({ resolveWithObject: true });
    const left = Math.round((W - inner.info.width) / 2), top = Math.round((H - inner.info.height) / 2);
    const out = await sharp({ create: { width: W, height: H, channels: 3, background: BG } })
      .composite([{ input: inner.data, left, top }]).webp({ quality: 82 }).toBuffer();
    const hash = createHash('sha256').update(out).digest('hex');
    if (seen.has(hash)) { console.log('dup', slug, pick.join('/'), '=', seen.get(hash)); continue; }
    const file = `${slug}-${++n}.webp`;
    seen.set(hash, file);
    await writeFile(path.join(outDir, file), out);
    manifest[slug].push({ file, ...src, originalWidth: meta.width, originalHeight: meta.height,
      usageBasis: src.host === 'Pexels'
        ? 'Pexels License: free use and modification permitted; no attribution required (credited anyway).'
        : `${src.license}: reuse and adaptation permitted with attribution${/SA/i.test(src.license) ? ' and share-alike for the adapted image' : ''}; credited on the listing.`,
      adaptation: 'Resized to fit, centred on a 1600x1200 Ivory (#F6F5EF) canvas, converted to WebP, metadata removed.',
      sha256: hash });
    if (Math.max(meta.width, meta.height) < 1000) console.log('small', file, meta.width, meta.height);
  }
  console.log(slug, manifest[slug].length);
}
await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
