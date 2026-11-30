/**
 * Phase 10D — production vendor provisioning (scripts/provision-vendor.js),
 * run as a real child process against an isolated test database.
 */
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { User } from '../src/modules/users/user.model.js';
import { testDatabaseUri } from './helpers.js';

const SCRIPT = fileURLToPath(new URL('../scripts/provision-vendor.js', import.meta.url));
const DB_NAME = `rf_provision_${randomUUID().slice(0, 8)}`;
const dbUri = testDatabaseUri(DB_NAME);
const PASSWORD = 'a long vendor passphrase 42';
let auditDir;
let auditLog;

// A real production configuration (NODE_ENV=production, explicit values, random secrets).
const productionEnv = {
  NODE_ENV: 'production',
  MONGODB_URI: dbUri,
  JWT_SECRET: randomBytes(48).toString('base64url'),
  CSRF_SECRET: randomBytes(48).toString('base64url'),
  CLIENT_ORIGINS: 'https://rentals.rentflow-shop.app',
  APP_BASE_URL: 'https://rentals.rentflow-shop.app',
  TRUST_PROXY: 'loopback',
  DELIVERY_OWNER: 'express',
  EMAIL_PROVIDER: 'capture',
  WHATSAPP_PROVIDER: 'disabled',
  AI_PROVIDER: 'disabled',
};

function provision(args, { stdin = `${PASSWORD}\n`, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [SCRIPT, '--audit-log', auditLog, ...args],
      {
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          ...productionEnv,
          ...env,
        },
        timeout: 30_000,
      },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
    );
    child.stdin.end(stdin);
  });
}

const base = (email) => [
  '--email',
  email,
  '--name',
  'Shop Owner',
  '--confirm-database',
  DB_NAME,
  '--password-stdin',
];

beforeAll(async () => {
  auditDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-audit-'));
  auditLog = path.join(auditDir, 'vendor-provisioning.log');
  await connectDatabase(dbUri);
});
afterAll(async () => {
  await User.db.dropDatabase();
  await disconnectDatabase();
  await rm(auditDir, { recursive: true, force: true });
});

describe('production vendor provisioning', () => {
  it('creates a vendor with an Argon2id hash, audited, usable for vendor sign-in', async () => {
    const res = await provision(base('owner@rentflow-shop.app'));
    expect(res.code, res.stderr).toBe(0);
    const user = await User.findOne({ email: 'owner@rentflow-shop.app' }).select('+passwordHash');
    expect(user.role).toBe('vendor');
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.passwordHash).not.toContain(PASSWORD);

    const entry = JSON.parse(res.stdout.trim().split('\n').at(-1));
    expect(entry).toMatchObject({
      action: 'vendor.provision',
      outcome: 'created',
      email: 'owner@rentflow-shop.app',
      database: DB_NAME,
      environment: 'production',
      userId: String(user._id),
    });
    expect(entry.operator).toBeTruthy();

    const app = createApp(loadEnv({ ...productionEnv }));
    const csrf = await request(app).get('/api/v1/auth/csrf');
    const cookie = csrf.headers['set-cookie'][0].split(';')[0];
    const login = await request(app)
      .post('/api/v1/auth/login')
      .set({ Cookie: cookie, 'X-CSRF-Token': csrf.body.csrfToken })
      .send({ email: 'owner@rentflow-shop.app', password: PASSWORD, portal: 'vendor' });
    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('vendor');
  });

  it('never overwrites, promotes or re-passwords an existing account', async () => {
    const before = await User.findOne({ email: 'owner@rentflow-shop.app' }).select('+passwordHash');
    const res = await provision(base('owner@rentflow-shop.app'), {
      stdin: 'a different passphrase 9876\n',
    });
    expect(res.code).toBe(1);
    expect(res.stderr).toMatch(/already exists/);
    const after = await User.findOne({ email: 'owner@rentflow-shop.app' }).select('+passwordHash');
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(await User.countDocuments({ email: 'owner@rentflow-shop.app' })).toBe(1);
  });

  it('refuses a database other than the one confirmed, changing nothing', async () => {
    const args = base('second@rentflow-shop.app');
    args[args.indexOf('--confirm-database') + 1] = 'rentflow';
    const res = await provision(args);
    expect(res.code).toBe(1);
    expect(res.stderr).toMatch(/not "rentflow"\. Nothing was changed/);
    expect(await User.exists({ email: 'second@rentflow-shop.app' })).toBeNull();
  });

  it('refuses short passwords, missing arguments and an existing customer email', async () => {
    const weak = await provision(base('third@rentflow-shop.app'), { stdin: 'short pass\n' });
    expect(weak.code).toBe(1);
    expect(weak.stderr).toMatch(/at least 12 characters/);

    const usage = await provision(['--email', 'x@rentflow-shop.app']);
    expect(usage.code).toBe(1);
    expect(usage.stderr).toMatch(/usage:/);

    await User.create({
      email: 'customer@rentflow-shop.app',
      fullName: 'A Customer',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$placeholder$placeholder',
      role: 'customer',
    });
    const promote = await provision(base('customer@rentflow-shop.app'));
    expect(promote.code).toBe(1);
    expect((await User.findOne({ email: 'customer@rentflow-shop.app' })).role).toBe('customer');
    expect(await User.exists({ email: 'third@rentflow-shop.app' })).toBeNull();
  });

  it('the audit log records every attempt and never the password or connection string', async () => {
    const log = await readFile(auditLog, 'utf8');
    const entries = log
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(entries.map((e) => e.outcome)).toEqual([
      'created',
      'refused',
      'refused',
      'refused',
      'refused',
      'refused',
    ]);
    expect(entries.map((e) => e.reason).filter(Boolean)).toEqual([
      'email_in_use',
      'database_mismatch',
      'weak_password',
      'usage',
      'email_in_use',
    ]);
    expect(log).not.toContain(PASSWORD);
    expect(log).not.toContain('a different passphrase');
    expect(log).not.toMatch(/mongodb:\/\//);
  });
});
