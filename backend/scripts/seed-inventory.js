/**
 * Realistic development inventory for RentFlow (Lahore event and production gear).
 *
 *   npm run seed:inventory -w backend                 (uses backend/.env)
 *   npm run seed:inventory -w backend -- --dry-run    (report only, writes nothing)
 *
 * Idempotent: every product is keyed by the explicit slug in
 * scripts/catalog/event-inventory.js. A re-run updates listings in place
 * (only when something changed), tops up missing units, and adds a photo only
 * to listings that have none — it never creates duplicates and never deletes
 * units. Products a vendor has since archived are left archived.
 *
 * Writes go through the same services the vendor portal uses
 * (equipmentService, unitsService, the images service), so validation, slug
 * rules, unit counters and image sanitising are identical to the app.
 *
 * Old demo listings (the illustrated items from scripts/seed-demo.js) are
 * retired without breaking anything that references them:
 *   - none is hard-deleted (bookings, packages, inspections and maintenance
 *     records point at them);
 *   - each is ARCHIVED through equipmentService.archive(), which refuses while
 *     a booking is still live — those listings stay bookable for their open
 *     reservations and are archived by a later run, once the bookings close;
 *   - meanwhile, where an openly licensed photo exists, a kept listing's
 *     "ILLUSTRATION" drawing is replaced with that photo and its demo
 *     disclaimer is removed.
 *
 * Categories are never created or changed: products go into the existing ones.
 * Product photos come from scripts/catalog/images (see fetch-images.js); their
 * authors and licences are listed in scripts/catalog/image-credits.json.
 *
 * Safeguards: refuses NODE_ENV=production and any non-local MongoDB host.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { Category } from '../src/modules/inventory/category.model.js';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import { equipmentService } from '../src/modules/inventory/equipment.service.js';
import { createImagesService } from '../src/modules/inventory/images.service.js';
import {
  equipmentCreateSchema,
  equipmentUpdateSchema,
  unitCreateSchema,
} from '../src/modules/inventory/inventory.schemas.js';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { unitsService } from '../src/modules/inventory/units.service.js';
import { runIntegrityAudit } from '../src/modules/integrity/integrityAudit.js';
import { createLocalImageStorage } from '../src/storage/localImageStorage.js';
import { CATEGORY_CATALOGUE } from './catalog/event-inventory.js';
import { fetchCatalogImages, IMAGE_DIR } from './catalog/fetch-images.js';

// The illustrated listings created by scripts/seed-demo.js.
const LEGACY_SLUGS = [
  'sony-fx3-cinema-line',
  'canon-eos-r5-c',
  'sony-fe-24-70mm-f-2-8-gm-ii',
  'canon-rf-50mm-f-1-2l',
  'aputure-ls-600d-pro',
  'nanlite-pavotube-ii-30x-kit',
  'rode-wireless-pro-kit',
  'sennheiser-mke-600-shotgun',
  'dji-mavic-3-pro',
];
const DEMO_DISCLAIMER = ' (Demo listing — illustration, not a photo of the actual unit.)';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const fail = (message) => {
  console.error(`seed-inventory: ${message}`);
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

const exists = (file) =>
  stat(file).then(
    () => true,
    () => false,
  );

/** Physical label prefix, e.g. CAM-ILMEFX6V. */
const assetPrefix = (code, item) =>
  `${code}-${(item.model || item.slug).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)}`;

/** Deterministic, plausible acquisition date between 2023 and mid-2026. */
function acquiredOn(slug, index) {
  let hash = 0;
  for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const start = Date.UTC(2023, 0, 15);
  const span = Date.UTC(2026, 5, 1) - start;
  const day = new Date(start + ((hash + index * 7_919_000_000) % span));
  return day.toISOString().slice(0, 10);
}

const comparable = (doc) =>
  JSON.stringify({
    name: doc.name,
    category: String(doc.category?._id ?? doc.category),
    brand: doc.brand,
    model: doc.model,
    description: doc.description,
    specifications: doc.specifications.map(({ key, value }) => ({ key, value })),
    includedAccessories: [...doc.includedAccessories],
    pricing: {
      dailyRate: doc.pricing.dailyRate,
      hourlyRate: doc.pricing.hourlyRate ?? null,
      securityDeposit: doc.pricing.securityDeposit,
    },
  });

async function photo(slug) {
  const file = path.join(IMAGE_DIR, `${slug}.jpg`);
  if (!(await exists(file))) return null;
  return { buffer: await readFile(file), extension: 'jpg', contentType: 'image/jpeg' };
}

/**
 * The drawings from scripts/demo-images.js are flat 1200 × 900 JPEGs of a few
 * KB; real photos are never that small at that exact size.
 */
async function isDemoDrawing(storage, image) {
  if (image.size > 40_000) return false;
  try {
    const { width, height } = await sharp(storage.pathFor(image.key)).metadata();
    return width === 1200 && height === 900;
  } catch {
    return false; // file missing: not ours to judge
  }
}

async function main() {
  const { values: args } = parseArgs({
    options: { 'dry-run': { type: 'boolean', default: false } },
  });
  const dryRun = args['dry-run'];

  let env;
  try {
    env = loadEnv({ NODE_ENV: 'development', ...process.env });
  } catch (error) {
    fail(error.message);
  }
  if (env.NODE_ENV === 'production') fail('refusing to run with NODE_ENV=production');
  if (!isLocal(env.MONGODB_URI)) fail('refusing to seed a non-local MongoDB host');

  console.log('Checking catalogue photos…');
  await fetchCatalogImages({ log: (line) => console.log(line) });

  await connectDatabase(env.MONGODB_URI);
  const storage = createLocalImageStorage({ directory: path.join(env.uploadDir, 'equipment') });
  const images = createImagesService(storage);
  const stats = { created: [], updated: [], unchanged: [], skippedArchived: [], unitsAdded: 0 };
  const legacy = { archived: [], alreadyArchived: [], kept: [], photoReplaced: [] };

  try {
    console.log(
      `Database "${mongoose.connection.name}"${dryRun ? ' (dry run: nothing is written)' : ''}`,
    );

    // ---- categories must already exist -------------------------------------
    const categories = new Map();
    for (const group of CATEGORY_CATALOGUE) {
      const category = await Category.findOne({ slug: group.category });
      if (!category) fail(`category "${group.category}" does not exist; nothing written`);
      if (category.status !== 'active') fail(`category "${group.category}" is archived`);
      categories.set(group.category, category);
    }

    // Asset-code prefixes must be unique across the catalogue.
    const prefixes = new Set();
    for (const group of CATEGORY_CATALOGUE) {
      for (const item of group.items) {
        const prefix = assetPrefix(group.code, item);
        if (prefixes.has(prefix)) fail(`duplicate asset prefix ${prefix}`);
        prefixes.add(prefix);
      }
    }

    // ---- products ----------------------------------------------------------
    for (const group of CATEGORY_CATALOGUE) {
      const category = categories.get(group.category);
      for (const item of group.items) {
        const fields = equipmentCreateSchema.parse({
          slug: item.slug,
          name: item.name,
          category: String(category._id),
          brand: item.brand,
          model: item.model,
          description: item.description,
          specifications: item.specs.map(([key, value]) => ({ key, value })),
          includedAccessories: item.accessories,
          pricing: item.pricing,
        });

        let equipment = await Equipment.findOne({ slug: item.slug });
        if (equipment?.status === 'archived') {
          stats.skippedArchived.push(item.slug); // a vendor retired it: respect that
          continue;
        }
        if (dryRun) {
          (equipment ? stats.unchanged : stats.created).push(item.slug);
          continue;
        }

        if (!equipment) {
          equipment = await equipmentService.create(fields);
          stats.created.push(item.slug);
        } else {
          const { slug: _slug, ...changes } = fields;
          if (comparable(equipment) !== comparable({ ...changes, category: category._id })) {
            equipment = await equipmentService.update(
              equipment._id,
              equipmentUpdateSchema.parse(changes),
            );
            stats.updated.push(item.slug);
          } else {
            stats.unchanged.push(item.slug);
          }
        }

        // Photo: only when the listing has none (never piles up duplicates).
        if ((equipment.images ?? []).length === 0) {
          const upload = await photo(item.slug);
          if (!upload) fail(`missing photo for ${item.slug}; run scripts/catalog/fetch-images.js`);
          await images.add(equipment._id, upload);
        }

        // Units: top up to the target, never remove.
        const prefix = assetPrefix(group.code, item);
        const have = await EquipmentUnit.countDocuments({ equipment: equipment._id });
        for (let n = 1, made = have; made < item.units; n += 1) {
          const assetCode = `${prefix}-${String(n).padStart(2, '0')}`;
          if (await EquipmentUnit.exists({ assetCode })) continue;
          await unitsService.create(
            equipment._id,
            unitCreateSchema.parse({
              assetCode,
              conditionGrade: n % 3 === 1 ? 'excellent' : 'good',
              acquiredOn: acquiredOn(item.slug, n),
            }),
          );
          made += 1;
          stats.unitsAdded += 1;
        }
      }
    }

    // ---- old demo listings -------------------------------------------------
    for (const slug of LEGACY_SLUGS) {
      const equipment = await Equipment.findOne({ slug });
      if (!equipment) continue;
      if (equipment.status === 'archived') {
        legacy.alreadyArchived.push(slug);
        continue;
      }
      if (dryRun) {
        legacy.kept.push(`${slug} (would try to archive)`);
        continue;
      }
      try {
        await equipmentService.archive(equipment._id);
        legacy.archived.push(slug);
        continue;
      } catch (error) {
        if (error?.code !== 'EQUIPMENT_HAS_RESERVATIONS') throw error;
      }
      legacy.kept.push(slug);

      // Still serving live bookings: replace the drawing with a real photo and
      // drop the demo disclaimer, when a licensed photo of the product exists.
      if (equipment.description.includes(DEMO_DISCLAIMER.trim())) {
        await equipmentService.update(equipment._id, {
          description: equipment.description.replace(DEMO_DISCLAIMER, '').trim(),
        });
      }
      const upload = await photo(slug);
      const drawings = [];
      for (const image of equipment.images) {
        if (await isDemoDrawing(storage, image)) drawings.push(image._id);
      }
      if (!upload || drawings.length === 0) continue;
      if (drawings.length === equipment.images.length) await images.add(equipment._id, upload);
      for (const imageId of drawings) await images.remove(equipment._id, imageId);
      legacy.photoReplaced.push(slug);
    }

    // ---- report ------------------------------------------------------------
    const counts = await Equipment.aggregate([
      { $match: { status: 'active' } },
      { $group: { _id: '$category', count: { $sum: 1 } } },
    ]);
    const byCategory = new Map(counts.map((row) => [String(row._id), row.count]));
    console.log('\nActive products per category:');
    for (const [slug, category] of categories) {
      const seeded = CATEGORY_CATALOGUE.find((g) => g.category === slug).items.length;
      console.log(
        `  ${category.name.padEnd(16)} ${byCategory.get(String(category._id)) ?? 0} active (${seeded} from this seed)`,
      );
    }
    console.log(
      `\nProducts: ${stats.created.length} created, ${stats.updated.length} updated, ` +
        `${stats.unchanged.length} unchanged, ${stats.skippedArchived.length} left archived; ` +
        `${stats.unitsAdded} units added`,
    );
    console.log(
      `Old demo listings: ${legacy.archived.length} archived now, ${legacy.alreadyArchived.length} already archived, ` +
        `${legacy.kept.length} kept for live bookings (${legacy.photoReplaced.length} given real photos)`,
    );
    for (const slug of legacy.archived) console.log(`  archived  ${slug}`);
    for (const slug of legacy.kept) console.log(`  kept      ${slug}`);

    if (!dryRun) {
      const audit = await runIntegrityAudit();
      console.log(`Integrity audit: ${JSON.stringify(audit.summary)}`);
      if (audit.summary.inconsistency > 0) {
        console.error(
          JSON.stringify(audit.findings.filter((f) => f.classification === 'inconsistency')),
        );
        process.exitCode = 1;
      }
    }
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
