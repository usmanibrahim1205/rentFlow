/**
 * Batch C: grant or revoke the review / conversation moderation capability.
 *
 *   npm run moderator -w backend -- --email staff@shop.example.com --grant \
 *       --confirm-database rentflow
 *   npm run moderator -w backend -- --email staff@shop.example.com --revoke \
 *       --confirm-database rentflow
 *
 * There is no API for this: only an operator who can reach the server's configuration can
 * run it. Only active staff (vendor) accounts can hold the capability. Every attempt is
 * printed as one JSON line and appended to backend/logs/moderator-capability.log
 * (git-ignored) with the operator, host, database and time.
 */
import { appendFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { User } from '../src/modules/users/user.model.js';

const AUDIT_LOG = fileURLToPath(new URL('../logs/moderator-capability.log', import.meta.url));
const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    grant: { type: 'boolean', default: false },
    revoke: { type: 'boolean', default: false },
    'confirm-database': { type: 'string' },
  },
});

async function record(outcome, extra = {}) {
  const entry = {
    action: values.grant ? 'moderator.grant' : 'moderator.revoke',
    email: values.email ?? null,
    outcome,
    operator: os.userInfo().username,
    host: os.hostname(),
    at: new Date().toISOString(),
    ...extra,
  };
  console.log(JSON.stringify(entry));
  await mkdir(path.dirname(AUDIT_LOG), { recursive: true });
  await appendFile(AUDIT_LOG, `${JSON.stringify(entry)}\n`);
}

async function main() {
  if (!values.email || values.grant === values.revoke || !values['confirm-database']) {
    console.error('Usage: --email <address> (--grant | --revoke) --confirm-database <name>');
    return 1;
  }
  const env = loadEnv(process.env);
  await connectDatabase(env.MONGODB_URI);
  const database = mongoose.connection.name;
  try {
    if (database !== values['confirm-database']) {
      await record('refused', { database, reason: 'DATABASE_MISMATCH' });
      return 1;
    }
    const user = await User.findOne({ email: values.email.trim().toLowerCase() });
    if (!user || user.role !== 'vendor' || user.status !== 'active') {
      await record('refused', { database, reason: 'NOT_ACTIVE_STAFF' });
      return 1;
    }
    await User.updateOne(
      { _id: user._id },
      values.grant
        ? { $addToSet: { capabilities: 'moderator' } }
        : { $pull: { capabilities: 'moderator' } },
    );
    await record('done', { database });
    return 0;
  } finally {
    await disconnectDatabase();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error.message);
    process.exit(1);
  },
);
