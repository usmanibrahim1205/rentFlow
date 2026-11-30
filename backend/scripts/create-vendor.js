/**
 * Development-only bootstrap for vendor (business staff) accounts.
 *
 *   npm run vendor:create -w backend -- --email owner@example.com --name "Jane Owner"
 *
 * The password is prompted for (hidden), or read from VENDOR_PASSWORD for
 * non-interactive use. Public registration can never create vendors; this
 * script is the only way to do so.
 *
 * Safeguards:
 *   - refuses to run when NODE_ENV=production
 *   - refuses non-local MongoDB hosts unless --allow-remote-db is passed
 *   - never promotes or overwrites an existing account
 */
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { registerSchema } from '../src/modules/users/user.schemas.js';
import { createUser } from '../src/modules/users/users.service.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function fail(message) {
  console.error(`create-vendor: ${message}`);
  process.exit(1);
}

function isLocalMongoUri(uri) {
  if (uri.startsWith('mongodb+srv://')) return false;
  const hosts = uri
    .replace(/^mongodb:\/\//, '')
    .split('/')[0]
    .split('@')
    .pop()
    .split(',');
  return hosts.every((host) => LOCAL_HOSTS.has(host.replace(/:\d+$/, '')));
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.stdoutMuted = false;
    rl._writeToOutput = (text) => {
      if (!rl.stdoutMuted) process.stdout.write(text);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    rl.stdoutMuted = true;
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      'allow-remote-db': { type: 'boolean', default: false },
    },
  });

  // Checked before any other validation: production is refused whatever else is configured
  // (production provisioning is scripts/provision-vendor.js).
  if (process.env.NODE_ENV?.trim() === 'production') {
    fail(
      'refusing to run with NODE_ENV=production. Vendor bootstrap is for development only ' +
        '(use npm run vendor:provision for a deployment).',
    );
  }

  let env;
  try {
    env = loadEnv();
  } catch (error) {
    fail(error.message);
  }

  if (env.isProduction) {
    fail('refusing to run with NODE_ENV=production. Vendor bootstrap is for development only.');
  }
  if (!isLocalMongoUri(env.MONGODB_URI) && !values['allow-remote-db']) {
    fail('MONGODB_URI is not a local database. Re-run with --allow-remote-db if this is intended.');
  }
  if (!values.email || !values.name) {
    fail('usage: npm run vendor:create -w backend -- --email <email> --name "<full name>"');
  }

  const password = process.env.VENDOR_PASSWORD ?? (await promptHidden('Vendor password: '));

  const parsed = registerSchema.safeParse({
    email: values.email,
    fullName: values.name,
    password,
  });
  if (!parsed.success) {
    fail(
      parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '),
    );
  }

  await connectDatabase(env.MONGODB_URI);
  try {
    const user = await createUser(parsed.data, 'vendor');
    console.log(`Vendor account created: ${user.email} (id ${user.id})`);
  } catch (error) {
    fail(error.message);
  } finally {
    await disconnectDatabase();
  }
}

main();
