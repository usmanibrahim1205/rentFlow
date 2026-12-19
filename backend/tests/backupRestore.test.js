/**
 * Phase 10D — an actual backup → restore exercise on synthetic data, into an
 * isolated database and upload folder, followed by the read-only integrity
 * audit on the restored copy.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { processEvents } from '../src/modules/automation/worker.js';
import { createBackup, HELD_REASON, restoreBackup } from '../src/modules/backup/backup.js';
import { runIntegrityAudit } from '../src/modules/integrity/integrityAudit.js';
import { connectTestDatabase, testDatabaseUri, testEnv } from './helpers.js';
import { createInventoryApp, expectStatus, JPEG, signedIn } from './inventoryHelpers.js';
import { checkedOutRental, idem, returnBody, unitIdsOf } from './lifecycleHelpers.js';

let app;
let uploadDir;
let cleanup;
let workDir;
let sourceName;
let sourceUri;
let backup;
const restoredName = `rf_restored_${Date.now().toString(36)}`;
let restoredUploads;
const sha = (b) => createHash('sha256').update(b).digest('hex');

beforeAll(async () => {
  await connectTestDatabase();
  sourceName = mongoose.connection.name;
  sourceUri = testDatabaseUri(sourceName);
  ({ app, uploadDir, cleanup } = await createInventoryApp());
  workDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-backup-'));
  restoredUploads = path.join(workDir, 'restored-uploads');

  // Synthetic business data through the real API.
  const vendor = await signedIn(app, 'vendor');
  const customer = await signedIn(app, 'customer');
  const rental = await checkedOutRental(vendor, customer, {
    checkout: {
      payment: { amount: 5000, method: 'cash' },
      deposit: { amount: 20000, method: 'cash' },
    },
  });
  await expectStatus(
    vendor.upload(
      `/vendor/equipment/${rental.stock.equipment.id}/images`,
      JPEG,
      'a.jpg',
      'image/jpeg',
    ),
    201,
  );
  const unitId = unitIdsOf(rental.reservation)[0];
  await expectStatus(
    vendor.post(`/vendor/reservations/${rental.id}/returns`, returnBody([unitId]), idem()),
    200,
  );
  const evidence = await sharp({
    create: { width: 40, height: 30, channels: 3, background: '#933' },
  })
    .jpeg()
    .toBuffer();
  await expectStatus(
    vendor.upload(
      `/vendor/reservations/${rental.id}/units/${unitId}/evidence?stage=return`,
      evidence,
      'e.jpg',
      'image/jpeg',
    ),
    201,
  );
  await expectStatus(
    vendor.post(`/vendor/reservations/${rental.id}/units/${unitId}/inspection`, {
      result: 'fail',
      conditionGrade: 'poor',
      damageDescription: 'Cracked LCD',
      faultDescription: 'LCD does not turn on',
      recommendedAction: 'repair',
    }),
    201,
  );
  // A stored payment receipt (private area, as the receipt storage writes it).
  await mkdir(path.join(uploadDir, 'receipts'), { recursive: true });
  await writeFile(path.join(uploadDir, 'receipts', 'r1.pdf'), Buffer.from('%PDF-1.4 receipt'));
  // Turn the recorded business events into outbox jobs (capture provider; nothing sent).
  await processEvents({ env: testEnv() });
  expect(await NotificationJob.countDocuments({ status: 'pending' })).toBeGreaterThan(0);
});

afterAll(async () => {
  await disconnectDatabase();
  for (const name of [sourceName, restoredName]) {
    await connectDatabase(testDatabaseUri(name));
    await mongoose.connection.dropDatabase();
    await disconnectDatabase();
  }
  await cleanup();
  await rm(workDir, { recursive: true, force: true });
});

describe('backup and restore', () => {
  it('backs up every collection in one snapshot, with indexes and both upload areas', async () => {
    backup = await createBackup({
      db: mongoose.connection.db,
      uploadDir,
      outDir: workDir,
    });
    const { manifest } = backup;
    expect(manifest.snapshot).toBe(true);
    const names = manifest.collections.map((c) => c.name);
    for (const name of [
      'reservations',
      'ledgerentries',
      'inspections',
      'maintenancerecords',
      'equipment',
      'equipmentunits',
      'notificationjobs',
      'businessevents',
      'users',
      'sessions',
    ]) {
      expect(names, name).toContain(name);
    }
    expect(manifest.uploads.equipment).toHaveLength(1);
    expect(manifest.uploads.evidence).toHaveLength(1);
    expect(manifest.uploads.receipts).toHaveLength(1);
    const reservations = manifest.collections.find((c) => c.name === 'reservations');
    expect(reservations.indexes.length).toBeGreaterThan(0);
    // Credentials are stored only as hashes; the backup has no plain password.
    const users = await readFile(path.join(backup.dir, 'collections', 'users.ndjson'), 'utf8');
    expect(users).toMatch(/\$argon2id\$/);
    expect(users).not.toContain('inventory test password');
  });

  it('restores into an empty database with identical records, files and integrity', async () => {
    const before = await runIntegrityAudit();
    const sourceCounts = {};
    for (const c of backup.manifest.collections) {
      sourceCounts[c.name] = await mongoose.connection.db.collection(c.name).countDocuments();
    }
    const sourcePending = await NotificationJob.countDocuments({ status: 'pending' });

    const target = mongoose.connection.client.db(restoredName);
    const result = await restoreBackup({
      db: target,
      uploadDir: restoredUploads,
      fromDir: backup.dir,
    });
    expect(result.restored).toEqual(sourceCounts);
    expect(result.heldJobs).toBe(sourcePending);

    // Indexes (including the unique ones that protect business rules) are restored.
    const sourceIdx = (await mongoose.connection.db.collection('notificationjobs').indexes())
      .map((i) => i.name)
      .sort();
    const restoredIdx = (await target.collection('notificationjobs').indexes())
      .map((i) => i.name)
      .sort();
    expect(restoredIdx).toEqual(sourceIdx);
    // Batch F closure (indexes are now rebuilt in one createIndexes per collection): every
    // collection's full index definitions — keys, unique, partial filters, TTL — match.
    const definitions = async (database, name) =>
      (await database.collection(name).indexes())
        // eslint-disable-next-line no-unused-vars
        .map(({ v, ns, ...spec }) => spec)
        .sort((x, y) => x.name.localeCompare(y.name));
    for (const c of backup.manifest.collections) {
      expect(await definitions(target, c.name), c.name).toEqual(
        await definitions(mongoose.connection.db, c.name),
      );
    }

    // Files are byte-identical.
    for (const area of ['equipment', 'evidence', 'receipts']) {
      for (const f of backup.manifest.uploads[area]) {
        const original = await readFile(path.join(uploadDir, area, f.name));
        const restored = await readFile(path.join(restoredUploads, area, f.name));
        expect(sha(restored)).toBe(sha(original));
      }
    }
    // The image references in the restored equipment point at restored files.
    const equipment = await target
      .collection('equipment')
      .find({ 'images.0': { $exists: true } })
      .toArray();
    for (const image of equipment.flatMap((e) => e.images)) {
      await expect(
        readFile(path.join(restoredUploads, 'equipment', image.key)),
      ).resolves.toBeTruthy();
    }

    // Held delivery: nothing in the restored copy can send; the source is untouched.
    expect(await target.collection('notificationjobs').countDocuments({ status: 'pending' })).toBe(
      0,
    );
    expect(
      await target.collection('notificationjobs').countDocuments({ suppressedReason: HELD_REASON }),
    ).toBe(sourcePending);
    expect(await NotificationJob.countDocuments({ status: 'pending' })).toBe(sourcePending);

    // The read-only integrity audit agrees on the restored copy.
    // Always reconnect to the source afterwards, so a failure here cannot leave the next
    // test running against the restored copy (or no connection at all).
    await disconnectDatabase();
    await connectDatabase(testDatabaseUri(restoredName));
    try {
      const after = await runIntegrityAudit();
      expect(after.summary.inconsistency).toBe(0);
      expect(after.scanned).toEqual(before.scanned);
    } finally {
      await disconnectDatabase();
      await connectDatabase(sourceUri);
    }
  });

  it('never restores over existing data and rejects a tampered backup', async () => {
    const source = mongoose.connection.db;
    await expect(
      restoreBackup({ db: source, uploadDir: path.join(workDir, 'x'), fromDir: backup.dir }),
    ).rejects.toThrow(/is not empty/);

    const fresh = mongoose.connection.client.db(`${restoredName}_x`);
    await expect(
      restoreBackup({ db: fresh, uploadDir: restoredUploads, fromDir: backup.dir }),
    ).rejects.toThrow(/Upload folder .* is not empty/);

    const file = path.join(backup.dir, 'collections', 'ledgerentries.ndjson');
    const original = await readFile(file, 'utf8');
    await writeFile(
      file,
      original.replace(/"amount":\{"\$numberInt":"5000"\}/, '"amount":{"$numberInt":"1"}'),
    );
    await expect(
      restoreBackup({ db: fresh, uploadDir: path.join(workDir, 'y'), fromDir: backup.dir }),
    ).rejects.toThrow(/Checksum mismatch: collections\/ledgerentries/);
    expect(await fresh.listCollections().toArray()).toHaveLength(0);
    await writeFile(file, original);
  });
});
