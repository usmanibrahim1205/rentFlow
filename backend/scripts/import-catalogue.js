/**
 * RentFlow Lahore catalogue import (categories, equipment, images, inventory
 * units and rental packages) — repeatable, idempotent and reversible.
 *
 *   node scripts/import-catalogue.js                    validate + dry run (writes nothing)
 *   node scripts/import-catalogue.js --apply            import / top up
 *   node scripts/import-catalogue.js --rollback         remove ONLY what this importer created
 *   node scripts/import-catalogue.js --report           counts and package fulfilment check
 *
 * A non-local database or NODE_ENV=production additionally needs
 * --confirm-production (the database name is printed first).
 *
 * Data: scripts/catalog/lahore/{categories,items,packages}.js and processed
 * images in scripts/catalog/lahore/images/ (see images.json for provenance).
 *
 * Matching and idempotency
 *  - categories, equipment and packages are matched by slug; units by asset code;
 *  - a record that already exists but is NOT in this importer's ledger is never
 *    modified ("foreign") and is reported instead;
 *  - images are added once per source file (sha-256 recorded in the ledger);
 *  - units are only ever added, never removed or re-statused on a re-run.
 *
 * All writes go through the application's services (categoriesService,
 * equipmentService, images service, unitsService, packagesService) after the
 * same zod schemas the vendor portal uses, so slug rules, unit counters, image
 * sanitising (re-encode, metadata strip) and package validation are identical.
 *
 * Ledger: <UPLOAD_DIR>/catalogue-import/ledger.json (the persistent upload
 * volume), listing every id, asset code and image key created. --rollback uses
 * it and refuses to delete anything that a reservation references (it archives
 * such records instead).
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { categoriesService } from '../src/modules/inventory/categories.service.js';
import { Category } from '../src/modules/inventory/category.model.js';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import { equipmentService } from '../src/modules/inventory/equipment.service.js';
import { createImagesService } from '../src/modules/inventory/images.service.js';
import {
  categoryCreateSchema,
  equipmentCreateSchema,
  equipmentUpdateSchema,
  unitCreateSchema,
} from '../src/modules/inventory/inventory.schemas.js';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { unitsService } from '../src/modules/inventory/units.service.js';
import { RentalPackage } from '../src/modules/packages/package.model.js';
import {
  packageCreateSchema,
  packagesService,
  packageUpdateSchema,
} from '../src/modules/packages/packages.js';
import { createLocalImageStorage } from '../src/storage/localImageStorage.js';
import { op } from '../src/utils/query.js';
import { CATEGORIES } from './catalog/lahore/categories.js';
import { ITEMS } from './catalog/lahore/items.js';
import { PACKAGES } from './catalog/lahore/packages.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IMAGE_DIR = path.join(HERE, 'catalog', 'lahore', 'images');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const PLACEHOLDER_ID = '000000000000000000000000';

const { values: args } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    rollback: { type: 'boolean', default: false },
    report: { type: 'boolean', default: false },
    'confirm-production': { type: 'boolean', default: false },
    'skip-images': { type: 'boolean', default: false },
  },
});

const fail = (message) => {
  console.error(`import-catalogue: ${message}`);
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

// ---- static validation (no database) ----------------------------------------

function assetPrefix(item) {
  const category = CATEGORIES.find((c) => c.slug === item.category);
  return `${category.code}-${item.code}`;
}

function assetCodes(item) {
  return Array.from({ length: item.units }, (_, i) => `${assetPrefix(item)}-${String(i + 1).padStart(3, '0')}`);
}

function equipmentFields(item, categoryId) {
  return equipmentCreateSchema.parse({
    slug: item.slug,
    name: item.name,
    category: categoryId,
    brand: item.brand ?? '',
    model: item.model ?? '',
    description: item.description,
    specifications: item.specs.map(([key, value]) => ({ key, value })),
    includedAccessories: item.accessories ?? [],
    pricing: { dailyRate: item.daily, hourlyRate: item.hourly ?? null, securityDeposit: item.deposit },
  });
}

async function validateManifest() {
  const problems = [];
  const seen = { cat: new Set(), item: new Set(), pkg: new Set(), code: new Set(), prefix: new Set() };
  for (const c of CATEGORIES) {
    if (seen.cat.has(c.slug)) problems.push(`duplicate category ${c.slug}`);
    seen.cat.add(c.slug);
    try {
      categoryCreateSchema.parse({ name: c.name, slug: c.slug, description: c.description });
    } catch (e) {
      problems.push(`category ${c.slug}: ${e.message}`);
    }
  }
  for (const item of ITEMS) {
    if (seen.item.has(item.slug)) problems.push(`duplicate equipment slug ${item.slug}`);
    seen.item.add(item.slug);
    if (!seen.cat.has(item.category)) problems.push(`${item.slug}: unknown category ${item.category}`);
    if (!/^[A-Z0-9]{2,14}$/.test(item.code ?? '')) problems.push(`${item.slug}: bad unit code ${item.code}`);
    if (!Number.isInteger(item.units) || item.units < 1) problems.push(`${item.slug}: units must be >= 1`);
    if (!(item.deposit >= 0) || !(item.daily >= 1)) problems.push(`${item.slug}: invalid pricing`);
    if (!['sourced', 'calibrated', 'estimated'].includes(item.basis)) problems.push(`${item.slug}: basis missing`);
    try {
      equipmentFields(item, PLACEHOLDER_ID);
    } catch (e) {
      problems.push(`${item.slug}: ${e.issues?.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') ?? e.message}`);
    }
    if (seen.cat.has(item.category)) {
      const prefix = assetPrefix(item);
      if (seen.prefix.has(prefix)) problems.push(`${item.slug}: duplicate asset prefix ${prefix}`);
      seen.prefix.add(prefix);
      for (const code of assetCodes(item)) {
        if (seen.code.has(code)) problems.push(`duplicate asset code ${code}`);
        seen.code.add(code);
        if (!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(code)) problems.push(`invalid asset code ${code}`);
      }
    }
    const files = item.images ?? [];
    if (files.length === 0) problems.push(`${item.slug}: no images`);
    const hashes = new Set();
    for (const file of files) {
      const full = path.join(IMAGE_DIR, file);
      if (!existsSync(full)) {
        problems.push(`${item.slug}: missing image ${file}`);
        continue;
      }
      const hash = sha256(await readFile(full));
      if (hashes.has(hash)) problems.push(`${item.slug}: duplicate image ${file}`);
      hashes.add(hash);
    }
  }
  const bySlug = new Map(ITEMS.map((i) => [i.slug, i]));
  for (const pkg of PACKAGES) {
    if (seen.pkg.has(pkg.slug)) problems.push(`duplicate package ${pkg.slug}`);
    seen.pkg.add(pkg.slug);
    const slugs = new Set();
    for (const [slug, qty] of pkg.components) {
      const item = bySlug.get(slug);
      if (!item) problems.push(`package ${pkg.slug}: unknown equipment ${slug}`);
      else if (qty > item.units) problems.push(`package ${pkg.slug}: needs ${qty} × ${slug}, only ${item.units} units`);
      if (slugs.has(slug)) problems.push(`package ${pkg.slug}: ${slug} listed twice`);
      slugs.add(slug);
    }
    try {
      packageCreateSchema.parse({
        slug: pkg.slug,
        name: pkg.name,
        description: pkg.description,
        components: pkg.components.map(([, quantity], i) => ({
          equipment: String(i + 1).padStart(24, 'a'),
          quantity,
        })),
      });
    } catch (e) {
      problems.push(`package ${pkg.slug}: ${e.issues?.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') ?? e.message}`);
    }
  }
  return problems;
}

// ---- ledger -------------------------------------------------------------------

function emptyLedger() {
  return { version: 1, categories: {}, equipment: {}, units: {}, images: {}, packages: {} };
}

async function loadLedger(file) {
  if (!existsSync(file)) return emptyLedger();
  return { ...emptyLedger(), ...JSON.parse(await readFile(file, 'utf8')) };
}

async function saveLedger(file, ledger) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(ledger, null, 1));
  await rename(tmp, file);
}

// ---- comparisons --------------------------------------------------------------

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

// ---- apply --------------------------------------------------------------------

async function apply({ dryRun, ledger, ledgerFile, images }) {
  const stats = { created: {}, updated: {}, unchanged: {}, foreign: [], unitsAdded: 0, imagesAdded: 0 };
  const bump = (bucket, kind) => (stats[bucket][kind] = (stats[bucket][kind] ?? 0) + 1);
  const persist = () => (dryRun ? null : saveLedger(ledgerFile, ledger));

  // categories
  const categoryIds = new Map();
  for (const c of CATEGORIES) {
    const fields = categoryCreateSchema.parse({ name: c.name, slug: c.slug, description: c.description });
    let doc = await Category.findOne({ slug: c.slug });
    if (doc && !ledger.categories[c.slug]) {
      stats.foreign.push(`category ${c.slug}`);
      categoryIds.set(c.slug, String(doc._id));
      continue;
    }
    if (!doc) {
      bump('created', 'categories');
      if (dryRun) {
        categoryIds.set(c.slug, PLACEHOLDER_ID);
        continue;
      }
      doc = await categoriesService.create(fields);
      ledger.categories[c.slug] = String(doc._id);
      await persist();
    } else if (doc.name !== c.name || doc.description !== c.description) {
      bump('updated', 'categories');
      if (!dryRun) await categoriesService.update(doc._id, { name: c.name, description: c.description });
    } else bump('unchanged', 'categories');
    categoryIds.set(c.slug, String(doc._id));
  }

  // equipment, images, units
  const equipmentIds = new Map();
  for (const item of ITEMS) {
    const fields = equipmentFields(item, categoryIds.get(item.category));
    let doc = await Equipment.findOne({ slug: item.slug });
    if (doc && !ledger.equipment[item.slug]) {
      stats.foreign.push(`equipment ${item.slug}`);
      equipmentIds.set(item.slug, String(doc._id));
      continue;
    }
    if (!doc) {
      bump('created', 'equipment');
      if (dryRun) {
        stats.unitsAdded += item.units;
        stats.imagesAdded += (item.images ?? []).length;
        continue;
      }
      doc = await equipmentService.create(fields);
      ledger.equipment[item.slug] = String(doc._id);
      await persist();
    } else if (doc.status === 'archived') {
      bump('unchanged', 'equipment (archived by vendor, left alone)');
      equipmentIds.set(item.slug, String(doc._id));
      continue;
    } else {
      const { slug: _slug, ...changes } = fields;
      if (comparable(doc) !== comparable({ ...changes, category: categoryIds.get(item.category) })) {
        bump('updated', 'equipment');
        if (!dryRun) doc = await equipmentService.update(doc._id, equipmentUpdateSchema.parse(changes));
      } else bump('unchanged', 'equipment');
    }
    equipmentIds.set(item.slug, String(doc._id));
    if (dryRun) continue;

    // images: each source file once, in manifest order (first = primary)
    if (!args['skip-images']) {
      ledger.images[item.slug] ??= [];
      for (const file of item.images ?? []) {
        const buffer = await readFile(path.join(IMAGE_DIR, file));
        const hash = sha256(buffer);
        if (ledger.images[item.slug].some((img) => img.sha256 === hash)) continue;
        const ext = path.extname(file).slice(1).toLowerCase();
        const extension = ext === 'jpeg' ? 'jpg' : ext;
        const contentType = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[extension];
        const before = new Set((await Equipment.findById(doc._id, { images: 1 })).images.map((i) => i.key));
        const updated = await images.add(doc._id, { buffer, extension, contentType });
        const added = updated.images.find((i) => !before.has(i.key));
        ledger.images[item.slug].push({ file, sha256: hash, key: added.key, imageId: String(added._id) });
        stats.imagesAdded += 1;
        await persist();
      }
    }

    // units: top up to the manifest count, never remove
    ledger.units[item.slug] ??= [];
    for (const assetCode of assetCodes(item)) {
      if (await EquipmentUnit.exists({ assetCode })) continue;
      const unit = await unitsService.create(
        doc._id,
        unitCreateSchema.parse({ assetCode, conditionGrade: item.condition ?? 'good' }),
      );
      ledger.units[item.slug].push({ assetCode, id: String(unit._id) });
      stats.unitsAdded += 1;
    }
    await persist();
    process.stdout.write('.');
  }
  if (!dryRun) process.stdout.write('\n');

  // packages
  for (const pkg of PACKAGES) {
    let doc = await RentalPackage.findOne({ slug: pkg.slug });
    if (doc && !ledger.packages[pkg.slug]) {
      stats.foreign.push(`package ${pkg.slug}`);
      continue;
    }
    if (doc?.status === 'archived') {
      bump('unchanged', 'packages (archived, left alone)');
      continue;
    }
    if (dryRun) {
      bump(doc ? 'unchanged' : 'created', 'packages');
      continue;
    }
    const components = pkg.components.map(([slug, quantity]) => ({ equipment: equipmentIds.get(slug), quantity }));
    const inactive = await Equipment.find(
      { _id: op({ $in: components.map((c) => c.equipment) }), status: op({ $ne: 'active' }) },
      { slug: 1 },
    );
    if (inactive.length) {
      stats.foreign.push(`package ${pkg.slug} skipped: inactive component(s) ${inactive.map((e) => e.slug).join(', ')}`);
      continue;
    }
    if (!doc) {
      doc = await packagesService.create(
        packageCreateSchema.parse({ slug: pkg.slug, name: pkg.name, description: pkg.description, components }),
      );
      ledger.packages[pkg.slug] = String(doc._id);
      bump('created', 'packages');
      await persist();
    } else {
      const current = JSON.stringify({
        name: doc.name,
        description: doc.description,
        components: doc.components.map((c) => ({ equipment: String(c.equipment?._id ?? c.equipment), quantity: c.quantity })),
      });
      const wanted = JSON.stringify({ name: pkg.name, description: pkg.description, components });
      if (current !== wanted) {
        await packagesService.update(doc._id, packageUpdateSchema.parse({ name: pkg.name, description: pkg.description, components }));
        bump('updated', 'packages');
      } else bump('unchanged', 'packages');
    }
  }
  return stats;
}

// ---- rollback -----------------------------------------------------------------

async function rollback({ ledger, ledgerFile, storage }) {
  const { Reservation } = await import('../src/modules/reservations/reservation.model.js');
  const referenced = async (field, ids) =>
    ids.length ? Reservation.exists({ [field]: op({ $in: ids.map((id) => new mongoose.Types.ObjectId(id)) }) }) : null;
  const out = { packages: 0, units: 0, equipment: 0, images: 0, categories: 0, archivedInstead: [] };

  for (const [slug, id] of Object.entries(ledger.packages)) {
    if (await referenced('items.package.package', [id])) {
      await RentalPackage.updateOne({ _id: id }, { $set: { status: 'archived', archivedAt: new Date() } });
      out.archivedInstead.push(`package ${slug}`);
      continue;
    }
    await RentalPackage.deleteOne({ _id: id });
    delete ledger.packages[slug];
    out.packages += 1;
  }
  await saveLedger(ledgerFile, ledger);

  for (const [slug, id] of Object.entries(ledger.equipment)) {
    const unitIds = (ledger.units[slug] ?? []).map((u) => u.id);
    const used = (await referenced('items.equipment', [id])) || (await referenced('items.units', unitIds));
    if (used) {
      try {
        await equipmentService.archive(id);
      } catch {
        /* still live: leave it */
      }
      out.archivedInstead.push(`equipment ${slug}`);
      continue;
    }
    const res = await EquipmentUnit.deleteMany({ _id: op({ $in: unitIds }), equipment: id });
    out.units += res.deletedCount;
    for (const img of ledger.images[slug] ?? []) {
      await storage.remove(img.key);
      out.images += 1;
    }
    await Equipment.deleteOne({ _id: id });
    delete ledger.equipment[slug];
    delete ledger.units[slug];
    delete ledger.images[slug];
    out.equipment += 1;
    await saveLedger(ledgerFile, ledger);
  }

  for (const [slug, id] of Object.entries(ledger.categories)) {
    if (await Equipment.exists({ category: id })) {
      out.archivedInstead.push(`category ${slug} (still has equipment)`);
      continue;
    }
    await Category.deleteOne({ _id: id });
    delete ledger.categories[slug];
    out.categories += 1;
  }
  await saveLedger(ledgerFile, ledger);
  return out;
}

// ---- report -------------------------------------------------------------------

async function report() {
  const cats = await Category.find({ slug: op({ $in: CATEGORIES.map((c) => c.slug) }) });
  const rows = [];
  let units = 0;
  let images = 0;
  for (const c of cats) {
    const eq = await Equipment.find({ category: c._id, status: 'active' }, { unitCounts: 1, images: 1 });
    const u = eq.reduce((s, e) => s + e.unitCounts.available + e.unitCounts.maintenance, 0);
    const im = eq.reduce((s, e) => s + e.images.length, 0);
    units += u;
    images += im;
    rows.push({ category: c.name, listings: eq.length, units: u, images: im });
  }
  console.table(rows);
  console.log(`Totals: ${rows.reduce((s, r) => s + r.listings, 0)} listings, ${units} units, ${images} images`);
  const pkgs = await RentalPackage.find({ slug: op({ $in: PACKAGES.map((p) => p.slug) }) }).populate('components.equipment', 'name unitCounts pricing status');
  const pk = pkgs.map((p) => ({
    package: p.name,
    items: p.components.reduce((s, c) => s + c.quantity, 0),
    dailyTotal: p.components.reduce((s, c) => s + c.equipment.pricing.dailyRate * c.quantity, 0),
    depositTotal: p.components.reduce((s, c) => s + c.equipment.pricing.securityDeposit * c.quantity, 0),
    fulfillable: p.components.every((c) => c.equipment.status === 'active' && c.equipment.unitCounts.available >= c.quantity),
  }));
  console.table(pk);
  const orphanUnits = await EquipmentUnit.countDocuments({ equipment: op({ $nin: await Equipment.distinct('_id') }) });
  console.log(`Orphaned units: ${orphanUnits}`);
}

// ---- main -----------------------------------------------------------------------

async function main() {
  const modes = ['apply', 'rollback', 'report'].filter((m) => args[m]);
  if (modes.length > 1) fail('choose one of --apply, --rollback, --report');

  const problems = await validateManifest();
  console.log(
    `Manifest: ${CATEGORIES.length} categories, ${ITEMS.length} listings, ` +
      `${ITEMS.reduce((s, i) => s + i.units, 0)} units, ${ITEMS.reduce((s, i) => s + (i.images?.length ?? 0), 0)} images, ${PACKAGES.length} packages`,
  );
  if (problems.length) {
    console.error(`Validation failed (${problems.length}):\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log('Manifest validation: OK');

  let env;
  try {
    env = loadEnv({ NODE_ENV: 'development', ...process.env });
  } catch (error) {
    fail(error.message);
  }
  const production = env.NODE_ENV === 'production' || !isLocal(env.MONGODB_URI);
  await connectDatabase(env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  console.log(`Database "${mongoose.connection.name}" (${production ? 'NON-LOCAL / production' : 'local'})`);
  const writes = args.apply || args.rollback;
  if (writes && production && !args['confirm-production']) {
    await disconnectDatabase();
    fail('refusing to write to a non-local/production database without --confirm-production');
  }

  const storage = createLocalImageStorage({ directory: path.join(env.uploadDir, 'equipment') });
  const ledgerFile = path.join(env.uploadDir, 'catalogue-import', 'ledger.json');
  const ledger = await loadLedger(ledgerFile);
  try {
    if (args.report) await report();
    else if (args.rollback) console.log('Rollback:', await rollback({ ledger, ledgerFile, storage }));
    else {
      const stats = await apply({ dryRun: !args.apply, ledger, ledgerFile, images: createImagesService(storage) });
      console.log(args.apply ? 'Applied:' : 'Dry run (nothing written):', JSON.stringify(stats, null, 1));
      if (args.apply) await report();
    }
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
