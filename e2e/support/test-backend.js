/**
 * Starts the real RentFlow API against a throwaway in-memory MongoDB replica
 * set for Playwright. Never connects to a development or production database,
 * and uploads go to a temporary directory that is removed afterwards.
 *
 * Also starts a small TEST-ONLY control server (127.0.0.1, separate port) so
 * the hold-expiration and rental-period scenarios (pickup now, overdue) do not
 * have to wait real hours. It is
 * part of the e2e harness, not of the application.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { createApp } from '../../backend/src/app.js';
import { connectDatabase, disconnectDatabase } from '../../backend/src/config/database.js';
import { loadEnv } from '../../backend/src/config/env.js';
import { startAutomationWorker } from '../../backend/src/modules/automation/runner.js';
import { createMockAiProvider } from '../../backend/src/modules/ai/mockProvider.js';
import { AiProviderError } from '../../backend/src/modules/ai/providers.js';
import { createMockVendorAiProvider } from '../../backend/src/modules/vendorAi/vendorMock.js';
import { runOperationsSweep } from '../../backend/src/modules/operations/overdue.js';
import { expireStaleHolds } from '../../backend/src/modules/reservations/expiry.js';
import { Reservation } from '../../backend/src/modules/reservations/reservation.model.js';
import { createUser } from '../../backend/src/modules/users/users.service.js';
import {
  E2E_API_PORT,
  E2E_CONTROL_PORT,
  E2E_FAKE_GEMINI_KEY_PREFIX,
  E2E_FAKE_GEMINI_PORT,
  E2E_VENDOR,
  E2E_VENDOR_ADVANCED,
  E2E_WEB_URL,
} from './constants.js';

const replSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: 'wiredTiger' },
  instanceOpts: [{ launchTimeout: 60_000 }],
});
const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-e2e-uploads-'));
const uri = new URL(replSet.getUri());
uri.pathname = '/rentflow_e2e';

const env = loadEnv({
  NODE_ENV: 'development',
  PORT: String(E2E_API_PORT),
  MONGODB_URI: uri.toString(),
  CLIENT_ORIGINS: E2E_WEB_URL,
  JWT_SECRET: 'e2e-only-jwt-secret-0123456789abcdef0123456789',
  CSRF_SECRET: 'e2e-only-csrf-secret-0123456789abcdef012345678',
  REGISTER_RATE_LIMIT_MAX: '100',
  // Every e2e request comes from one IP; keep the global limit out of the way. Batch F closure:
  // with every step running again, the full suite used ~7,100 requests in the 15 minutes before
  // the six-width route matrix (~300 page loads), which then hit 429s at 10,000. The limiter's
  // own behaviour is covered by the backend suite (securityAdversarial, auth).
  API_RATE_LIMIT_MAX: '100000',
  UPLOAD_DIR: uploadDir,
  // Phase 6: capture providers only — automated tests never send real messages.
  EMAIL_PROVIDER: 'capture',
  WHATSAPP_PROVIDER: 'capture',
  DELIVERY_OWNER: 'express',
  AUTOMATION_WORKER_SECONDS: '1',
  APP_BASE_URL: E2E_WEB_URL,
  // Phase 7: the deterministic MOCK assistant (never a real AI provider in tests).
  AI_PROVIDER: 'mock',
  AI_USER_REQUESTS_PER_MINUTE: '60',
  // Settings → AI configuration tests talk to the local fake Gemini below, never Google.
  GEMINI_API_BASE_URL: `http://127.0.0.1:${E2E_FAKE_GEMINI_PORT}`,
});

// TEST-ONLY fake Gemini API: models.get answers like Google for keys with the
// accepted prefix and rejects every other key ("API key not valid").
const fakeGemini = http.createServer((req, res) => {
  const key = String(req.headers['x-goog-api-key'] ?? '');
  const model = decodeURIComponent(req.url.split('/models/')[1] ?? '').split(':')[0];
  const reply = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (!key.startsWith(E2E_FAKE_GEMINI_KEY_PREFIX)) {
    return reply(400, {
      error: {
        code: 400,
        message: 'API key not valid. Please pass a valid API key.',
        status: 'INVALID_ARGUMENT',
        details: [{ reason: 'API_KEY_INVALID' }],
      },
    });
  }
  if (!model.startsWith('gemini-')) {
    return reply(404, { error: { code: 404, message: 'Model not found', status: 'NOT_FOUND' } });
  }
  return reply(200, {
    name: `models/${model}`,
    displayName: 'Fake Gemini (e2e)',
    supportedGenerationMethods: ['generateContent'],
  });
});
fakeGemini.listen(E2E_FAKE_GEMINI_PORT, '127.0.0.1');

await connectDatabase(env.MONGODB_URI);
// Test-only outage simulation: a message containing "e2e-provider-outage-<id>"
// fails ONCE with a provider error (the retry then succeeds). Lets the
// provider-failure scenario run in parallel with other tests.
const mockAi = createMockAiProvider();
const outages = new Set();
const aiProvider = {
  ...mockAi,
  async generate(request) {
    const last = [...request.turns].reverse().find((t) => t.role === 'user');
    const token = last?.text?.match(/e2e-provider-outage-[a-z0-9]+/)?.[0];
    if (token && !outages.has(token)) {
      outages.add(token);
      throw new AiProviderError('PROVIDER_ERROR', 'Simulated outage (e2e harness)', {
        retryable: true,
      });
    }
    return mockAi.generate(request);
  },
};
// The same one-time outage token works for vendor AI (e.g. an analytics question).
const vendorMock = createMockVendorAiProvider();
const vendorAi = {
  ...vendorMock,
  async generate(request) {
    const first = request.turns.find((t) => t.role === 'user');
    const token = first?.text?.match(/e2e-provider-outage-[a-z0-9]+/)?.[0];
    if (token && !outages.has(token)) {
      outages.add(token);
      throw new AiProviderError('PROVIDER_ERROR', 'Simulated outage (e2e harness)', {
        retryable: true,
      });
    }
    return vendorMock.generate(request);
  },
};
const app = createApp(env, { aiProvider, vendorAiProviders: { text: vendorAi, image: vendorAi } });
await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
await createUser(E2E_VENDOR, 'vendor');
await createUser(E2E_VENDOR_ADVANCED, 'vendor');

// Events, notifications, reminders and waitlist evaluation, as in production.
const stopAutomation = startAutomationWorker({ env, providers: app.locals.providers });

const server = app.listen(env.PORT, () => {
  console.log(`E2E API listening on http://localhost:${env.PORT}`);
});

// Test-only: make a pending reservation's hold elapse now, then run the sweep.
const control = http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && url.pathname === '/expire-hold') {
      await Reservation.updateOne(
        { reference: url.searchParams.get('reference'), status: 'pending_confirmation' },
        { $set: { holdExpiresAt: new Date(Date.now() - 1000) } },
      );
      const expired = await expireStaleHolds();
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ expired }));
      return;
    }
    // Test-only time travel: move a reservation's period relative to now
    // (minutes; whole minutes so datetime inputs line up), then sweep.
    if (req.method === 'POST' && url.pathname === '/shift-period') {
      const now = Math.floor(Date.now() / 60_000) * 60_000;
      const startAt = new Date(now + Number(url.searchParams.get('startMinutes')) * 60_000);
      const endAt = new Date(now + Number(url.searchParams.get('endMinutes')) * 60_000);
      const result = await Reservation.updateOne(
        { reference: url.searchParams.get('reference') },
        { $set: { startAt, endAt, originalEndAt: endAt } },
      );
      const sweep = await runOperationsSweep();
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ matched: result.matchedCount, ...sweep }));
      return;
    }
    res.statusCode = 404;
    res.end();
  })
  .listen(E2E_CONTROL_PORT, '127.0.0.1');

async function stop() {
  stopAutomation();
  server.close();
  control.close();
  fakeGemini.close();
  await disconnectDatabase();
  await replSet.stop();
  await rm(uploadDir, { recursive: true, force: true });
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
