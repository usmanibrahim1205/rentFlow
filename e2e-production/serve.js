/**
 * Phase 10D — the PRODUCTION build served the way it is deployed (one origin:
 * Express serves the React build and the API), for a real-browser check.
 *
 *   - a throwaway in-memory MongoDB replica set and temporary upload folder;
 *   - synthetic catalogue + a vendor seeded through the real API (in-process);
 *   - then the real entry point, src/server.js, with NODE_ENV=production,
 *     PRODUCTION_LOCAL_VERIFICATION=true (loopback only), Secure __Host- cookies,
 *     the production frontend build (frontend/dist, same-origin /api/v1),
 *     capture-only notifications and AI disabled.
 * Nothing is sent anywhere; nothing outside temp folders is written.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import sharp from 'sharp';
import request from 'supertest';
import { createApp } from '../backend/src/app.js';
import { connectDatabase, disconnectDatabase } from '../backend/src/config/database.js';
import { loadEnv } from '../backend/src/config/env.js';
import { createUser } from '../backend/src/modules/users/users.service.js';
import { PROD_PORT, PROD_URL, PROD_VENDOR } from './constants.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const replSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: 'wiredTiger' },
});
const uri = new URL(replSet.getUri());
uri.pathname = '/rentflow_prod_e2e';
const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-prod-e2e-'));
const secrets = {
  JWT_SECRET: randomBytes(48).toString('base64url'),
  CSRF_SECRET: randomBytes(48).toString('base64url'),
};

// ---- seed through the real API (in-process, development mode, same database) ----
await connectDatabase(uri.toString());
const seedApp = createApp(
  loadEnv({
    NODE_ENV: 'development',
    MONGODB_URI: uri.toString(),
    ...secrets,
    UPLOAD_DIR: uploadDir,
  }),
);
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
await createUser(PROD_VENDOR, 'vendor');
const agent = request.agent(seedApp);
const send = async (url, body) => {
  const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
  const res = await agent.post(`/api/v1${url}`).set('X-CSRF-Token', csrf).send(body);
  if (res.status >= 400) throw new Error(`${url} → ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
await send('/auth/login', {
  email: PROD_VENDOR.email,
  password: PROD_VENDOR.password,
  portal: 'vendor',
});
const { category } = await send('/vendor/categories', { name: 'Cinema cameras' });
const { equipment } = await send('/vendor/equipment', {
  name: 'Production Check Camera',
  category: category.id,
  brand: 'Synthetic',
  description: 'Synthetic equipment for the production-build browser check.',
  pricing: { dailyRate: 6000, hourlyRate: 900, securityDeposit: 30000 },
});
await send(`/vendor/equipment/${equipment.id}/units`, { assetCode: 'PRD-001' });
const photo = await sharp({
  create: { width: 800, height: 600, channels: 3, background: '#2f4f6f' },
})
  .jpeg()
  .toBuffer();
const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
await agent
  .post(`/api/v1/vendor/equipment/${equipment.id}/images`)
  .set('X-CSRF-Token', csrf)
  .attach('image', photo, { filename: 'camera.jpg', contentType: 'image/jpeg' });
await disconnectDatabase();

// ---- the production server --------------------------------------------------------
const server = spawn(process.execPath, [path.join(ROOT, 'backend', 'src', 'server.js')], {
  env: {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    NODE_ENV: 'production',
    PRODUCTION_LOCAL_VERIFICATION: 'true',
    PORT: String(PROD_PORT),
    MONGODB_URI: uri.toString(),
    ...secrets,
    CLIENT_ORIGINS: PROD_URL,
    APP_BASE_URL: PROD_URL,
    TRUST_PROXY: 'loopback',
    DELIVERY_OWNER: 'express',
    EMAIL_PROVIDER: 'capture',
    WHATSAPP_PROVIDER: 'disabled',
    AI_PROVIDER: 'disabled',
    FRONTEND_DIST_DIR: path.join(ROOT, 'frontend', 'dist'),
    UPLOAD_DIR: uploadDir,
    // One browser, one IP: keep the global limiter out of the way of the test.
    API_RATE_LIMIT_MAX: '5000',
    REGISTER_RATE_LIMIT_MAX: '50',
  },
  stdio: 'inherit',
});

const stop = async () => {
  server.kill();
  await replSet.stop();
  await rm(uploadDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => {
  console.error(`production server exited (${code})`);
  stop();
});
