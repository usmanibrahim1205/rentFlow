/**
 * Phase 10A — read-only data integrity audit (development / staging copies).
 *
 *   npm run integrity:audit -w backend                 human-readable report
 *   npm run integrity:audit -w backend -- --json       machine-readable report
 *
 * Safeguards:
 *   - READ-ONLY: it never writes, repairs or deletes anything (see
 *     src/modules/integrity/integrityAudit.js);
 *   - refuses NODE_ENV=production;
 *   - refuses non-local MongoDB hosts unless --allow-remote-db is passed
 *     (only use that against a copy you are authorised to inspect);
 *   - reports identifiers only (references, ids, asset codes), never names,
 *     emails or phone numbers.
 * Exit code: 0 = no inconsistencies, 2 = inconsistencies found, 1 = error.
 */
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { runIntegrityAudit } from '../src/modules/integrity/integrityAudit.js';
import '../src/modules/inventory/equipment.model.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function fail(message) {
  console.error(`integrity-audit: ${message}`);
  process.exit(1);
}

export function isLocalMongoUri(uri) {
  if (uri.startsWith('mongodb+srv://')) return false;
  const hosts = uri
    .replace(/^mongodb:\/\//, '')
    .split('/')[0]
    .split('@')
    .pop()
    .split(',');
  return hosts.every((host) => LOCAL_HOSTS.has(host.replace(/:\d+$/, '')));
}

const { values } = parseArgs({
  options: {
    json: { type: 'boolean', default: false },
    'allow-remote-db': { type: 'boolean', default: false },
  },
});

let env;
try {
  env = loadEnv();
} catch (error) {
  fail(error.message);
}
if (env.isProduction) fail('refusing to run with NODE_ENV=production.');
if (!isLocalMongoUri(env.MONGODB_URI) && !values['allow-remote-db']) {
  fail(
    'MONGODB_URI is not a local database. Re-run with --allow-remote-db only for a copy you may inspect.',
  );
}

try {
  await connectDatabase(env.MONGODB_URI);
  const report = await runIntegrityAudit();
  if (values.json) {
    console.log(JSON.stringify({ database: mongoose.connection.name, ...report }, null, 2));
  } else {
    console.log(
      `Integrity audit of database "${mongoose.connection.name}" at ${report.checkedAt.toISOString()}`,
    );
    console.log(`Scanned: ${JSON.stringify(report.scanned)}`);
    console.log(
      `Inconsistencies: ${report.summary.inconsistency}, to review: ${report.summary.review}, info: ${report.summary.info}`,
    );
    for (const finding of report.findings) {
      const { check, classification, ...details } = finding;
      console.log(`  [${classification}] ${check} ${JSON.stringify(details)}`);
    }
  }
  process.exitCode = report.summary.inconsistency > 0 ? 2 : 0;
} catch (error) {
  fail(error.message);
} finally {
  await disconnectDatabase();
}
