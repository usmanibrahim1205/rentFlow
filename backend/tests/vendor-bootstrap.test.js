import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { User } from '../src/modules/users/user.model.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { TEST_SECRETS } from './helpers.js';

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('../scripts/create-vendor.js', import.meta.url));
const dbUri = `${inject('mongoUri').replace(/\/$/, '')}/rf_bootstrap_${randomUUID().slice(0, 8)}`;

/** Runs the bootstrap script in a child process; resolves with { code, stdout, stderr }. */
async function createVendor(args, envOverrides = {}) {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], {
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'development',
        MONGODB_URI: dbUri,
        VENDOR_PASSWORD: 'vendor password 123',
        ...TEST_SECRETS,
        ...envOverrides,
      },
      timeout: 30_000,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

beforeAll(() => connectDatabase(dbUri));
afterAll(async () => {
  await User.db.dropDatabase();
  await disconnectDatabase();
});

describe('vendor bootstrap script', () => {
  const args = ['--email', 'Owner@Example.TEST', '--name', 'Shop Owner'];

  it('creates a vendor account with a hashed password', async () => {
    const result = await createVendor(args);

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/Vendor account created: owner@example\.test/);
    expect(result.stdout + result.stderr).not.toMatch(/vendor password 123/);

    const vendor = await User.findOne({ email: 'owner@example.test' }).select('+passwordHash');
    expect(vendor.role).toBe('vendor');
    expect(vendor.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('never overwrites or promotes an existing account', async () => {
    const result = await createVendor(args);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/already exists/);
    expect(await User.countDocuments({ email: 'owner@example.test' })).toBe(1);
  });

  it('refuses to run in production', async () => {
    const result = await createVendor(['--email', 'p@example.test', '--name', 'Prod'], {
      NODE_ENV: 'production',
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/refusing to run with NODE_ENV=production/);
    expect(await User.exists({ email: 'p@example.test' })).toBeNull();
  });

  it('refuses a non-local database unless explicitly allowed', async () => {
    const result = await createVendor(['--email', 'r@example.test', '--name', 'Remote'], {
      MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/rentflow',
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/not a local database/);
  });

  it('applies the same validation as registration', async () => {
    const result = await createVendor(['--email', 'w@example.test', '--name', 'Weak'], {
      VENDOR_PASSWORD: 'short',
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/password: Password must be at least 8 characters/);
  });
});
