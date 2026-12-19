/**
 * Phase 10D — back up the RentFlow database and upload folders.
 *
 *   npm run db:backup -w backend -- --out /var/backups/rentflow
 *
 * Read-only for the database. Uses MONGODB_URI and UPLOAD_DIR from the
 * environment (backend/.env or the service environment). The backup contains
 * customer data and PRIVATE inspection evidence: store it encrypted, with
 * restricted access, off the server. See docs/OPERATIONS-RUNBOOK.md.
 */
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { createBackup } from '../src/modules/backup/backup.js';

const { values } = parseArgs({ options: { out: { type: 'string' } } });

function fail(message) {
  console.error(`backup: ${message}`);
  process.exit(1);
}

if (!values.out) fail('usage: npm run db:backup -w backend -- --out <folder>');
let env;
try {
  env = loadEnv();
} catch (error) {
  fail(error.message);
}

try {
  await connectDatabase(env.MONGODB_URI);
  const { dir, manifest } = await createBackup({
    db: mongoose.connection.db,
    uploadDir: env.uploadDir,
    outDir: values.out,
  });
  const documents = manifest.collections.reduce((sum, c) => sum + c.count, 0);
  console.log(
    JSON.stringify({
      action: 'backup',
      dir,
      database: manifest.database,
      snapshot: manifest.snapshot,
      collections: manifest.collections.length,
      documents,
      equipmentImages: manifest.uploads.equipment.length,
      evidenceFiles: manifest.uploads.evidence.length,
      receiptFiles: manifest.uploads.receipts.length,
    }),
  );
} catch (error) {
  fail(error.message);
} finally {
  await disconnectDatabase();
}
