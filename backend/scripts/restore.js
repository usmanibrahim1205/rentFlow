/**
 * Phase 10D — restore a backup made by scripts/backup.js.
 *
 *   npm run db:restore -w backend -- --from <backup folder> --confirm-database <name>
 *       [--resume-delivery]
 *
 * Target: MONGODB_URI and UPLOAD_DIR from the environment. Safeguards:
 *   - --confirm-database must equal the database MONGODB_URI connects to;
 *   - every checksum is verified before anything is written;
 *   - the target database and both upload folders must be EMPTY — a restore
 *     can never overwrite existing data (including a development database);
 *   - by default every outbox job that could still send an email/WhatsApp
 *     message is held (status `suppressed`, reason "restored_from_backup").
 *     --resume-delivery keeps them deliverable: use it only for a real
 *     production disaster recovery.
 * Start a restored COPY with EMAIL_PROVIDER=capture and WHATSAPP_PROVIDER=disabled
 * (reminders and events can create new jobs once the worker runs).
 */
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { restoreBackup } from '../src/modules/backup/backup.js';

const { values } = parseArgs({
  options: {
    from: { type: 'string' },
    'confirm-database': { type: 'string' },
    'resume-delivery': { type: 'boolean', default: false },
  },
});

function fail(message) {
  console.error(`restore: ${message}`);
  process.exit(1);
}

if (!values.from || !values['confirm-database']) {
  fail('usage: npm run db:restore -w backend -- --from <folder> --confirm-database <name>');
}
let env;
try {
  env = loadEnv();
} catch (error) {
  fail(error.message);
}

try {
  const connection = await connectDatabase(env.MONGODB_URI);
  if (connection.name !== values['confirm-database']) {
    throw new Error(
      `MONGODB_URI points at "${connection.name}", not "${values['confirm-database']}". Nothing was changed.`,
    );
  }
  const result = await restoreBackup({
    db: mongoose.connection.db,
    uploadDir: env.uploadDir,
    fromDir: values.from,
    holdDelivery: !values['resume-delivery'],
  });
  console.log(
    JSON.stringify({
      action: 'restore',
      database: connection.name,
      source: result.manifest.database,
      backupCreatedAt: result.manifest.createdAt,
      restored: result.restored,
      heldJobs: result.heldJobs,
    }),
  );
  if (env.EMAIL_PROVIDER !== 'capture' || env.WHATSAPP_PROVIDER === 'waha') {
    console.warn(
      'restore: WARNING — this environment can deliver real messages. For a restored copy set ' +
        'EMAIL_PROVIDER=capture and WHATSAPP_PROVIDER=disabled before starting the API.',
    );
  }
} catch (error) {
  fail(error.message);
} finally {
  await disconnectDatabase();
}
