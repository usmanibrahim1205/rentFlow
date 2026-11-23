/**
 * Starts the real RentFlow API against a throwaway in-memory MongoDB for
 * Playwright. Never connects to a development or production database, and
 * uploads go to a temporary directory that is removed afterwards.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../../backend/src/app.js';
import { connectDatabase, disconnectDatabase } from '../../backend/src/config/database.js';
import { loadEnv } from '../../backend/src/config/env.js';
import { createUser } from '../../backend/src/modules/users/users.service.js';
import { E2E_API_PORT, E2E_VENDOR, E2E_WEB_URL } from './constants.js';

const mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-e2e-uploads-'));

const env = loadEnv({
  NODE_ENV: 'development',
  PORT: String(E2E_API_PORT),
  MONGODB_URI: mongod.getUri('rentflow_e2e'),
  CLIENT_ORIGINS: E2E_WEB_URL,
  JWT_SECRET: 'e2e-only-jwt-secret-0123456789abcdef0123456789',
  CSRF_SECRET: 'e2e-only-csrf-secret-0123456789abcdef012345678',
  REGISTER_RATE_LIMIT_MAX: '100',
  // Every e2e request comes from one IP; keep the global limit out of the way.
  API_RATE_LIMIT_MAX: '10000',
  UPLOAD_DIR: uploadDir,
});

await connectDatabase(env.MONGODB_URI);
await createUser(E2E_VENDOR, 'vendor');

const server = createApp(env).listen(env.PORT, () => {
  console.log(`E2E API listening on http://localhost:${env.PORT}`);
});

async function stop() {
  server.close();
  await disconnectDatabase();
  await mongod.stop();
  await rm(uploadDir, { recursive: true, force: true });
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
