/**
 * Phase 10D — the DEMONSTRATION, started the way docs/DEMO-SETUP.md describes,
 * but on throwaway infrastructure so it can be verified automatically:
 *   1. an in-memory MongoDB replica set with a database named `rentflow_demo`;
 *   2. `scripts/seed-demo.js` (the real seed, its safety checks included);
 *   3. `src/server.js` in development mode serving the PRODUCTION frontend build
 *      at the same origin, with the offline fallback providers: deterministic
 *      MOCK AI (labelled "not real AI") and CAPTURED notifications (nothing sent).
 * The generated demo password is written to a temp file the walkthrough reads.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { DEMO_PORT, DEMO_SECRET_FILE, DEMO_URL } from './constants.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const replSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: 'wiredTiger' },
});
const uri = new URL(replSet.getUri());
uri.pathname = '/rentflow_demo';
const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-demo-walkthrough-'));
const password = `demo-${randomBytes(12).toString('base64url')}`;
await writeFile(DEMO_SECRET_FILE, JSON.stringify({ password }), { mode: 0o600 });

const env = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  NODE_ENV: 'development',
  PORT: String(DEMO_PORT),
  MONGODB_URI: uri.toString(),
  UPLOAD_DIR: uploadDir,
  JWT_SECRET: randomBytes(48).toString('base64url'),
  CSRF_SECRET: randomBytes(48).toString('base64url'),
  CLIENT_ORIGINS: DEMO_URL,
  APP_BASE_URL: DEMO_URL,
  FRONTEND_DIST_DIR: path.join(ROOT, 'frontend', 'dist'),
  EMAIL_PROVIDER: 'capture',
  WHATSAPP_PROVIDER: 'capture',
  DELIVERY_OWNER: 'express',
  AUTOMATION_WORKER_SECONDS: '2',
  AI_PROVIDER: 'mock',
  DEMO_PASSWORD: password,
  API_RATE_LIMIT_MAX: '5000',
};

const seed = spawn(process.execPath, [path.join(ROOT, 'backend', 'scripts', 'seed-demo.js')], {
  env,
  stdio: ['ignore', 'ignore', 'inherit'],
});
const seeded = await new Promise((resolve) => seed.on('exit', resolve));
if (seeded !== 0) {
  console.error(`demo seed failed (${seeded})`);
  await replSet.stop();
  process.exit(1);
}

const server = spawn(process.execPath, [path.join(ROOT, 'backend', 'src', 'server.js')], {
  env,
  stdio: ['ignore', 'ignore', 'inherit'],
});
const stop = async () => {
  server.kill();
  await replSet.stop();
  await rm(uploadDir, { recursive: true, force: true });
  await rm(DEMO_SECRET_FILE, { force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', stop);
