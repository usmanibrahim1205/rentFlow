/**
 * A separate Node.js process running the REAL delivery worker with the REAL
 * Resend/WAHA adapters, pointed at the local provider simulator (Phase 10B).
 *
 *   node simDeliveryWorker.js <mongoUri> <simulatorUrl> deliver
 *   node simDeliveryWorker.js <mongoUri> <simulatorUrl> crash-before-provider <channel>
 *   node simDeliveryWorker.js <mongoUri> <simulatorUrl> crash-after-acceptance <channel>
 *
 * The crash modes run the worker's own steps and then terminate the process
 * with `process.exit` at that point — no result is recorded, exactly like a
 * worker killed mid-job. Prints one JSON line with what it did.
 */
import { connectDatabase } from '../../src/config/database.js';
import { loadEnv } from '../../src/config/env.js';
import {
  createResendProvider,
  createWahaProvider,
} from '../../src/modules/automation/providers.js';
import {
  claimJob,
  deliverJobs,
  markProviderCalled,
  prepareMessage,
  workerId,
} from '../../src/modules/automation/worker.js';

const [, , uri, simulatorUrl, mode, channel] = process.argv;
const env = loadEnv({
  NODE_ENV: 'test',
  MONGODB_URI: uri,
  JWT_SECRET: 'sim-worker-jwt-secret-0123456789abcdef0123456789',
  CSRF_SECRET: 'sim-worker-csrf-secret-0123456789abcdef012345678',
  EMAIL_PROVIDER: 'resend',
  RESEND_API_KEY: 're_simulated_test_key_not_real',
  WHATSAPP_PROVIDER: 'waha',
  WAHA_BASE_URL: simulatorUrl,
  // Must match the API that planned the jobs: a different link changes the email body,
  // and Resend then refuses the same Idempotency-Key (invalid_idempotent_request).
  APP_BASE_URL: 'https://rentflow.example.test',
});
const providers = {
  email: createResendProvider({
    apiKey: env.RESEND_API_KEY,
    from: 'RentFlow <notifications@example.test>',
    baseUrl: simulatorUrl,
    timeoutMs: 2000,
  }),
  whatsapp: createWahaProvider({
    baseUrl: simulatorUrl,
    session: 'default',
    apiKey: 'simulated-waha-key',
    environment: 'mock',
    timeoutMs: 2000,
  }),
};
await connectDatabase(uri);
const worker = workerId();

if (mode === 'deliver') {
  let total = 0;
  for (;;) {
    const handled = await deliverJobs({ env, providers, worker });
    total += handled;
    if (handled === 0) break;
  }
  process.stdout.write(`${JSON.stringify({ worker, delivered: total })}\n`);
  process.exit(0);
}

const job = await claimJob({ owner: 'express', worker, filter: { channel } });
if (!job) {
  process.stdout.write(`${JSON.stringify({ worker, claimed: null })}\n`);
  process.exit(0);
}
if (mode === 'crash-before-provider') {
  process.stdout.write(
    `${JSON.stringify({ worker, claimed: String(job._id), crashed: 'before-provider' })}\n`,
  );
  process.exit(137); // killed after the claim, before any provider request
}
if (mode === 'crash-after-acceptance') {
  await markProviderCalled(job);
  const prepared = await prepareMessage(job, env);
  const result = await providers[channel].send(prepared.message, job);
  process.stdout.write(
    `${JSON.stringify({ worker, claimed: String(job._id), crashed: 'after-acceptance', outcome: result.outcome })}\n`,
  );
  process.exit(137); // killed after the provider accepted, before reporting the result
}
process.exit(2);
