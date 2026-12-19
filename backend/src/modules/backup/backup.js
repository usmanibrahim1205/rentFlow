import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import mongoose from 'mongoose';

/**
 * Phase 10D — logical backup and restore of a RentFlow deployment:
 * every MongoDB collection (Extended JSON, types preserved), its indexes, and
 * the two upload areas (public equipment photos, private inspection evidence).
 *
 * This exists because the MongoDB Database Tools (mongodump/mongorestore) are
 * not part of the project's toolchain; where they ARE available (Atlas,
 * a server with the tools installed) they remain a valid alternative — see
 * docs/OPERATIONS-RUNBOOK.md. A backup folder:
 *
 *   manifest.json                 format, source database, time, counts, sha256 of every file
 *   collections/<name>.ndjson     one canonical EJSON document per line
 *   uploads/equipment/<key>       public photos (generated names)
 *   uploads/evidence/<key>        PRIVATE evidence — protect the backup like the database
 *   uploads/receipts/<key>        PRIVATE payment receipts and refund proof
 *
 * Consistency: on a replica set all collections are read inside one snapshot
 * session, so the copy is one point in time. Upload files are copied after the
 * database read; a photo uploaded during the backup may be missing (its
 * record is not in the snapshot either) or present without a record (harmless).
 */

export const BACKUP_FORMAT = 'rentflow-backup/1';
// receipts: PRIVATE payment receipts and refund proof (backups made before it simply have none).
export const UPLOAD_AREAS = Object.freeze(['equipment', 'evidence', 'receipts']);
const { EJSON } = mongoose.mongo.BSON;
const BATCH = 500;
const RESTORE_CONCURRENCY = 6;

/**
 * Runs `task` over `items`, at most `limit` at a time. After the first failure no new item is
 * started; the ones already running are awaited (so nothing keeps writing after the restore
 * has reported its error) and the first error is thrown.
 */
async function eachLimited(items, limit, task) {
  let next = 0;
  let failure = null;
  const worker = async () => {
    while (!failure && next < items.length) {
      const item = items[next];
      next += 1;
      try {
        await task(item);
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure;
}
// Outbox states that could still lead to an external message.
const DELIVERABLE = ['pending', 'retry', 'processing'];
export const HELD_REASON = 'restored_from_backup: held so a restored copy sends nothing';

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

async function filesIn(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((d) => d.isFile() && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function hashFile(file) {
  return sha256(await readFile(file));
}

/**
 * Writes a backup of `db` (a native driver Db) and `uploadDir` into a new
 * folder inside `outDir`. Returns { dir, manifest }.
 */
export async function createBackup({ db, uploadDir, outDir, now = new Date() }) {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const dir = path.join(outDir, `rentflow-backup-${db.databaseName}-${stamp}`);
  await mkdir(path.join(dir, 'collections'), { recursive: true });

  const manifest = {
    format: BACKUP_FORMAT,
    createdAt: now.toISOString(),
    database: db.databaseName,
    snapshot: false,
    collections: [],
    uploads: {},
  };

  const hello = await db.admin().command({ hello: 1 });
  const session = hello.setName ? db.client.startSession({ snapshot: true }) : null;
  manifest.snapshot = Boolean(session);
  try {
    const collections = (await db.listCollections({ type: 'collection' }).toArray())
      .map((c) => c.name)
      .filter((name) => !name.startsWith('system.'))
      .sort();
    for (const name of collections) {
      const collection = db.collection(name);
      const file = path.join('collections', `${name}.ndjson`);
      const lines = [];
      for await (const doc of collection
        .find({}, { ...(session && { session }) })
        .sort({ _id: 1 })) {
        lines.push(EJSON.stringify(doc, { relaxed: false }));
      }
      const body = lines.length ? `${lines.join('\n')}\n` : '';
      await writeFile(path.join(dir, file), body, { mode: 0o600 });
      const indexes = (await collection.indexes()).filter((index) => index.name !== '_id_');
      manifest.collections.push({
        name,
        count: lines.length,
        file: file.split(path.sep).join('/'),
        sha256: sha256(Buffer.from(body)),
        indexes,
      });
    }
  } finally {
    await session?.endSession();
  }

  for (const area of UPLOAD_AREAS) {
    const source = path.join(uploadDir, area);
    const target = path.join(dir, 'uploads', area);
    await mkdir(target, { recursive: true });
    manifest.uploads[area] = [];
    for (const name of await filesIn(source)) {
      await copyFile(path.join(source, name), path.join(target, name));
      const { size } = await stat(path.join(target, name));
      manifest.uploads[area].push({
        name,
        bytes: size,
        sha256: await hashFile(path.join(target, name)),
      });
    }
  }

  await writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
  });
  return { dir, manifest };
}

/** Verifies every checksum in a backup folder; throws on the first mismatch. */
export async function verifyBackup(dir) {
  const manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
  if (manifest.format !== BACKUP_FORMAT) {
    throw new Error(`Unsupported backup format: ${manifest.format}`);
  }
  for (const c of manifest.collections) {
    if ((await hashFile(path.join(dir, c.file))) !== c.sha256) {
      throw new Error(`Checksum mismatch: ${c.file}`);
    }
  }
  for (const area of UPLOAD_AREAS) {
    for (const f of manifest.uploads[area] ?? []) {
      if (!/^[\w.-]+$/.test(f.name)) throw new Error(`Unexpected file name in backup: ${f.name}`);
      if ((await hashFile(path.join(dir, 'uploads', area, f.name))) !== f.sha256) {
        throw new Error(`Checksum mismatch: uploads/${area}/${f.name}`);
      }
    }
  }
  return manifest;
}

async function* readLines(file) {
  const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield line;
}

/**
 * Restores a verified backup into an EMPTY database and EMPTY upload folders.
 * Refuses (before writing anything) if the target already holds data, so it can
 * never overwrite a live or development database.
 *
 * holdDelivery (default true): outbox jobs that could still send an email or
 * WhatsApp message are marked `suppressed` with HELD_REASON. Pass false only
 * for a real disaster recovery of production, where those messages are wanted.
 */
export async function restoreBackup({ db, uploadDir, fromDir, holdDelivery = true }) {
  const manifest = await verifyBackup(fromDir);

  const existing = [];
  for (const c of await db.listCollections({ type: 'collection' }).toArray()) {
    if (c.name.startsWith('system.')) continue;
    if ((await db.collection(c.name).estimatedDocumentCount()) > 0) existing.push(c.name);
  }
  if (existing.length) {
    throw new Error(
      `Target database "${db.databaseName}" is not empty (${existing.slice(0, 5).join(', ')}…); restore only into an empty database`,
    );
  }
  for (const area of UPLOAD_AREAS) {
    if ((await filesIn(path.join(uploadDir, area))).length) {
      throw new Error(`Upload folder ${path.join(uploadDir, area)} is not empty`);
    }
  }

  // Collections are independent, so they are restored a few at a time: each one's inserts and
  // index build wait on the server (journal commits, index-build slots), and doing them one
  // after another made a restore as slow as the SUM of those waits. On a busy server (e.g. a
  // shared test server) that sum exceeded 20 s; concurrently it is close to the slowest one.
  const restored = {};
  await eachLimited(manifest.collections, RESTORE_CONCURRENCY, async (c) => {
    const collection = db.collection(c.name);
    let batch = [];
    let count = 0;
    for await (const line of readLines(path.join(fromDir, c.file))) {
      batch.push(EJSON.parse(line, { relaxed: false }));
      if (batch.length >= BATCH) {
        await collection.insertMany(batch, { ordered: true });
        count += batch.length;
        batch = [];
      }
    }
    if (batch.length) {
      await collection.insertMany(batch, { ordered: true });
      count += batch.length;
    }
    if (count === 0) await db.createCollection(c.name).catch(() => {});
    // Batch F closure: one createIndexes command per collection (all of its indexes are built
    // together) instead of one round trip and one build per index (restore test: 11.4 s → 6.0 s).
    const specs = c.indexes
      // eslint-disable-next-line no-unused-vars
      .map(({ v, ns, ...spec }) => spec)
      .filter((spec) => spec.name !== '_id_');
    if (specs.length) await collection.createIndexes(specs);
    if (count !== c.count) throw new Error(`${c.name}: restored ${count}, expected ${c.count}`);
    restored[c.name] = count;
  });
  // Same key order as the manifest (callers and tests compare it as a whole).
  const ordered = Object.fromEntries(manifest.collections.map((c) => [c.name, restored[c.name]]));

  for (const area of UPLOAD_AREAS) {
    const target = path.join(uploadDir, area);
    await mkdir(target, { recursive: true });
    for (const f of manifest.uploads[area] ?? []) {
      await copyFile(path.join(fromDir, 'uploads', area, f.name), path.join(target, f.name));
    }
  }

  let heldJobs = 0;
  if (holdDelivery && manifest.collections.some((c) => c.name === 'notificationjobs')) {
    const result = await db.collection('notificationjobs').updateMany(
      { status: { $in: DELIVERABLE } },
      {
        $set: {
          status: 'suppressed',
          suppressedReason: HELD_REASON,
          leaseUntil: null,
          lockedBy: null,
          claimToken: null,
        },
      },
    );
    heldJobs = result.modifiedCount;
  }

  return { manifest, restored: ordered, heldJobs };
}
