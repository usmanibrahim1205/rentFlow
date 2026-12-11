import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createProviders } from '../src/modules/automation/providers.js';
import { transferDeliveryOwner } from '../src/modules/automation/control.js';
import { processEvents, deliverJobs } from '../src/modules/automation/worker.js';
import { testEnv } from './helpers.js';

export const SERVICE_TOKEN = 'test-n8n-service-token-0123456789abcdef0123';

/**
 * Makes `owner` the single active delivery owner (persistent delivery control),
 * as an operator would. Tests that use both senders in one database must switch
 * explicitly: n8n endpoints refuse to deliver while Express owns delivery.
 */
export async function useDeliveryOwner(owner, env) {
  return transferDeliveryOwner(owner, { env, by: 'test' });
}

/** App + env with capture providers for both channels (nothing is ever sent). */
export async function createAutomationApp(overrides = {}, { providers } = {}) {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-auto-'));
  const env = testEnv({
    UPLOAD_DIR: uploadDir,
    EMAIL_PROVIDER: 'capture',
    WHATSAPP_PROVIDER: 'capture',
    N8N_SERVICE_TOKEN: SERVICE_TOKEN,
    APP_BASE_URL: 'https://rentflow.example.test',
    ...overrides,
  });
  const chosen = providers ?? createProviders(env);
  const app = createApp(env, { providers: chosen });
  return {
    app,
    env,
    providers: chosen,
    cleanup: () => rm(uploadDir, { recursive: true, force: true }),
  };
}

/** Runs the event processor and the Express delivery worker until idle. */
export async function drain({ env, providers }) {
  let events = 0;
  let delivered = 0;
  for (let i = 0; i < 5; i += 1) {
    const e = await processEvents({ env });
    const d = await deliverJobs({ env, providers });
    events += e;
    delivered += d;
    if (e === 0 && d === 0) break;
  }
  return { events, delivered };
}

/** A provider whose outcomes are scripted (contract tests for the worker). */
export function scriptedProvider(channel, outcomes) {
  const calls = [];
  return {
    name: 'scripted',
    channel,
    environment: 'mock',
    calls,
    describe: () => ({ provider: 'scripted', state: 'configured', detail: 'test' }),
    async send(message, job) {
      calls.push({ message, jobId: String(job._id), idempotencyKey: job.idempotencyKey });
      const next = outcomes.length > 1 ? outcomes.shift() : outcomes[0];
      if (next instanceof Error) throw next;
      return { provider: 'scripted', environment: 'mock', ...next };
    },
  };
}
