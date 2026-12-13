/**
 * Sets the editorial cover image of the 12 catalogue categories.
 *
 *   node scripts/set-category-covers.js              dry run (writes nothing)
 *   node scripts/set-category-covers.js --apply      upload covers + update the categories
 *   node scripts/set-category-covers.js --rollback   restore the previous covers
 *
 * A non-local database or NODE_ENV=production additionally needs --confirm-production.
 *
 * Files: scripts/catalog/lahore/category-covers/<slug>-{1200,640}.webp, produced from the
 * supplied PNGs by build.mjs in that folder. They are saved through the same image storage
 * adapter as equipment photos (<UPLOAD_DIR>/equipment, served at /uploads/equipment).
 *
 * Only `coverImage` of existing categories (matched by slug) is written: no category is
 * created, renamed or archived, and equipment, units and packages are not touched.
 * Re-running is idempotent (a cover whose file hash is unchanged is skipped). Previous
 * covers stay on disk until --rollback or a later clean-up; the ledger
 * <UPLOAD_DIR>/category-covers/ledger.json records every key written and what it replaced.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { Category } from '../src/modules/inventory/category.model.js';
import { createLocalImageStorage } from '../src/storage/localImageStorage.js';
import { op } from '../src/utils/query.js';
import { COVER_SOURCES } from './catalog/lahore/category-covers/sources.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COVER_DIR = path.join(HERE, 'catalog', 'lahore', 'category-covers');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const { values: args } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    rollback: { type: 'boolean', default: false },
    'confirm-production': { type: 'boolean', default: false },
  },
});

const fail = (message) => {
  console.error(`set-category-covers: ${message}`);
  process.exit(1);
};
const isLocal = (uri) =>
  !uri.startsWith('mongodb+srv://') &&
  uri
    .replace(/^mongodb:\/\//, '')
    .split('/')[0]
    .split('@')
    .pop()
    .split(',')
    .every((h) => LOCAL_HOSTS.has(h.replace(/:\d+$/, '')));
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const plain = (cover) => (cover?.key ? JSON.parse(JSON.stringify(cover)) : null);

async function loadFiles() {
  const files = {};
  for (const slug of Object.keys(COVER_SOURCES)) {
    const entry = {};
    for (const [name, width] of [
      ['full', 1200],
      ['thumb', 640],
    ]) {
      const file = path.join(COVER_DIR, `${slug}-${width}.webp`);
      if (!existsSync(file)) fail(`missing ${path.relative(HERE, file)} (run build.mjs first)`);
      const buffer = await readFile(file);
      const meta = await sharp(buffer).metadata();
      if (meta.format !== 'webp') fail(`${file} is not WebP`);
      entry[name] = { buffer, width: meta.width, height: meta.height, sha256: sha256(buffer) };
    }
    files[slug] = entry;
  }
  return files;
}

async function loadLedger(file) {
  if (!existsSync(file)) return { covers: {} };
  return JSON.parse(await readFile(file, 'utf8'));
}
async function saveLedger(file, ledger) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(ledger, null, 1));
  await rename(tmp, file);
}

async function apply({ dryRun, files, storage, ledger, ledgerFile }) {
  const stats = { updated: [], unchanged: [], missingCategory: [] };
  for (const [slug, file] of Object.entries(files)) {
    const category = await Category.findOne({ slug });
    if (!category) {
      stats.missingCategory.push(slug);
      continue;
    }
    const entry = ledger.covers[slug];
    if (
      entry &&
      entry.sha256 === file.full.sha256 &&
      entry.thumbSha256 === file.thumb.sha256 &&
      category.coverImage?.key === entry.key
    ) {
      stats.unchanged.push(slug);
      continue;
    }
    stats.updated.push(slug);
    if (dryRun) continue;
    const key = await storage.save(file.full.buffer, 'webp');
    const thumbKey = await storage.save(file.thumb.buffer, 'webp');
    const previous = plain(category.coverImage);
    // Direct update of the one field (no full-document validation of unrelated fields).
    await Category.updateOne(
      { _id: category._id },
      {
        $set: {
          coverImage: {
            key,
            thumbKey,
            width: file.full.width,
            height: file.full.height,
            thumbWidth: file.thumb.width,
          },
        },
      },
    );
    ledger.covers[slug] = {
      categoryId: String(category._id),
      key,
      thumbKey,
      sha256: file.full.sha256,
      thumbSha256: file.thumb.sha256,
      source: COVER_SOURCES[slug],
      // The first cover the ledger saw replaced is the one a rollback restores.
      previous: entry ? entry.previous : previous,
      superseded: [...(entry?.superseded ?? []), ...(entry ? [entry.key, entry.thumbKey] : [])],
      appliedAt: new Date().toISOString(),
    };
    await saveLedger(ledgerFile, ledger);
  }
  return stats;
}

async function rollback({ storage, ledger, ledgerFile }) {
  const restored = [];
  for (const [slug, entry] of Object.entries(ledger.covers)) {
    const category = await Category.findById(entry.categoryId);
    if (category && category.coverImage?.key === entry.key) {
      await Category.updateOne(
        { _id: category._id },
        { $set: { coverImage: entry.previous ?? null } },
      );
    }
    for (const key of [entry.key, entry.thumbKey, ...(entry.superseded ?? [])].filter(Boolean)) {
      await storage.remove(key);
    }
    delete ledger.covers[slug];
    await saveLedger(ledgerFile, ledger);
    restored.push(slug);
  }
  return { restored };
}

async function main() {
  if (args.apply && args.rollback) fail('choose one of --apply, --rollback');
  const files = await loadFiles();
  console.log(`Covers: ${Object.keys(files).length} categories (WebP 1200 + 640)`);

  let env;
  try {
    env = loadEnv({ NODE_ENV: 'development', ...process.env });
  } catch (error) {
    fail(error.message);
  }
  const production = env.NODE_ENV === 'production' || !isLocal(env.MONGODB_URI);
  await connectDatabase(env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  console.log(
    `Database "${mongoose.connection.name}" (${production ? 'NON-LOCAL / production' : 'local'})`,
  );
  if ((args.apply || args.rollback) && production && !args['confirm-production']) {
    await disconnectDatabase();
    fail('refusing to write to a non-local/production database without --confirm-production');
  }

  const storage = createLocalImageStorage({ directory: path.join(env.uploadDir, 'equipment') });
  const ledgerFile = path.join(env.uploadDir, 'category-covers', 'ledger.json');
  const ledger = await loadLedger(ledgerFile);
  try {
    if (args.rollback) console.log('Rollback:', await rollback({ storage, ledger, ledgerFile }));
    else {
      const stats = await apply({ dryRun: !args.apply, files, storage, ledger, ledgerFile });
      console.log(args.apply ? 'Applied:' : 'Dry run (nothing written):', JSON.stringify(stats));
      const rows = await Category.find({ slug: op({ $in: Object.keys(files) }) })
        .select('slug name status coverImage')
        .sort({ name: 1 })
        .lean();
      console.table(
        rows.map((c) => ({
          slug: c.slug,
          name: c.name,
          status: c.status,
          cover: c.coverImage?.key ?? '-',
        })),
      );
    }
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
