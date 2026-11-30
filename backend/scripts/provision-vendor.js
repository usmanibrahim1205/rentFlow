/**
 * Production vendor (staff) provisioning — Phase 10D.
 *
 *   npm run vendor:provision -w backend -- --email owner@shop.example.com \
 *       --name "Shop Owner" --confirm-database rentflow
 *
 * RentFlow has no public vendor registration, no default production
 * password and no provisioning endpoint. Staff accounts are created only by an
 * operator who can already reach the database configuration (the server's
 * environment file), with this script, on the server.
 *
 * Safeguards:
 *   - explicit target: --confirm-database must equal the name of the database
 *     MONGODB_URI actually connects to (checked after connecting, before writing);
 *   - the password is never an argument or environment variable: it is typed
 *     twice at a hidden prompt, or piped on stdin with --password-stdin
 *     (one line, for automation from a secret store);
 *   - vendor passwords need at least 12 characters (customers: 8) and are
 *     hashed with Argon2id by the normal account service;
 *   - an existing email is never overwritten, promoted or re-passworded;
 *   - every successful or refused attempt is written as one JSON line to stdout
 *     and appended to an audit log (default backend/logs/vendor-provisioning.log,
 *     git-ignored) with the operator account, host, database and time — never
 *     the password or connection string.
 * Exit codes: 0 created, 1 refused / error.
 */
import { appendFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { registerSchema } from '../src/modules/users/user.schemas.js';
import { createUser } from '../src/modules/users/users.service.js';

const MIN_VENDOR_PASSWORD = 12;
const DEFAULT_AUDIT_LOG = fileURLToPath(
  new URL('../logs/vendor-provisioning.log', import.meta.url),
);

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string' },
    'confirm-database': { type: 'string' },
    'password-stdin': { type: 'boolean', default: false },
    'audit-log': { type: 'string', default: DEFAULT_AUDIT_LOG },
  },
});

let audit = { action: 'vendor.provision', email: values.email ?? null, database: null };

async function record(outcome, extra = {}) {
  const entry = {
    ...audit,
    ...extra,
    outcome,
    operator: os.userInfo().username,
    host: os.hostname(),
    at: new Date().toISOString(),
  };
  const line = JSON.stringify(entry);
  console.log(line);
  try {
    await mkdir(path.dirname(values['audit-log']), { recursive: true });
    await appendFile(values['audit-log'], `${line}\n`, { mode: 0o600 });
  } catch (error) {
    console.error(`provision-vendor: could not write the audit log: ${error.message}`);
  }
}

async function fail(reason, message) {
  console.error(`provision-vendor: ${message}`);
  await record('refused', { reason });
  await disconnectDatabase().catch(() => {});
  process.exit(1);
}

function readLine({ hidden, prompt }) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: hidden });
    if (hidden) {
      rl._writeToOutput = (text) => {
        if (!rl.muted) process.stdout.write(text);
      };
    }
    rl.question(prompt, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
    rl.muted = hidden;
  });
}

async function readPassword() {
  if (values['password-stdin']) {
    let data = '';
    for await (const chunk of process.stdin) data += chunk;
    return data.replace(/\r?\n$/, '');
  }
  if (!process.stdin.isTTY) {
    await fail('no_password', 'no terminal for a hidden prompt; use --password-stdin');
  }
  const first = await readLine({ hidden: true, prompt: 'New vendor password: ' });
  const second = await readLine({ hidden: true, prompt: 'Repeat the password: ' });
  if (first !== second) await fail('password_mismatch', 'the passwords do not match');
  return first;
}

async function main() {
  if (!values.email || !values.name || !values['confirm-database']) {
    await fail(
      'usage',
      'usage: npm run vendor:provision -w backend -- --email <email> --name "<full name>" ' +
        '--confirm-database <database name> [--password-stdin]',
    );
  }

  let env;
  try {
    env = loadEnv();
  } catch (error) {
    await fail('configuration', error.message);
  }

  const password = await readPassword();
  if (password.length < MIN_VENDOR_PASSWORD) {
    await fail('weak_password', `vendor passwords need at least ${MIN_VENDOR_PASSWORD} characters`);
  }
  const parsed = registerSchema.safeParse({ email: values.email, fullName: values.name, password });
  if (!parsed.success) {
    await fail(
      'invalid_input',
      parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '),
    );
  }
  audit = { ...audit, email: parsed.data.email };

  let connection;
  try {
    connection = await connectDatabase(env.MONGODB_URI);
  } catch (error) {
    await fail('database_unreachable', `could not connect to MongoDB: ${error.message}`);
  }
  audit = { ...audit, database: connection.name, environment: env.NODE_ENV };
  if (connection.name !== values['confirm-database']) {
    await fail(
      'database_mismatch',
      `MONGODB_URI points at database "${connection.name}", not "${values['confirm-database']}". Nothing was changed.`,
    );
  }

  try {
    const user = await createUser(parsed.data, 'vendor');
    await record('created', { userId: String(user.id) });
  } catch (error) {
    await fail(
      error?.code === 'EMAIL_IN_USE' ? 'email_in_use' : 'error',
      error?.code === 'EMAIL_IN_USE'
        ? 'an account with this email already exists; it was not changed'
        : error.message,
    );
  }
  await disconnectDatabase();
}

main();
