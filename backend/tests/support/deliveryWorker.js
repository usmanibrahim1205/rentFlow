/**
 * A separate Node.js process running the real delivery worker against the
 * shared test replica set (used by automationConcurrency.test.js).
 *
 *   node deliveryWorker.js <mongoUri> deliver        deliver until idle
 *   node deliveryWorker.js <mongoUri> crash          claim one job, call the provider, then die
 *   node deliveryWorker.js <mongoUri> events         process business events until idle
 */
import mongoose from 'mongoose';
import { loadEnv } from '../../src/config/env.js';
import { connectDatabase } from '../../src/config/database.js';
import { NotificationJob } from '../../src/modules/automation/automation.models.js';
import { createProviders } from '../../src/modules/automation/providers.js';
import {
  claimJob,
  deliverJobs,
  processEvents,
  workerId,
} from '../../src/modules/automation/worker.js';

const [, , uri, mode] = process.argv;
const env = loadEnv({
  NODE_ENV: 'test',
  MONGODB_URI: uri,
  JWT_SECRET: 'worker-process-jwt-secret-0123456789abcdef012345',
  CSRF_SECRET: 'worker-process-csrf-secret-0123456789abcdef01234',
  EMAIL_PROVIDER: 'capture',
  WHATSAPP_PROVIDER: 'capture',
});
await connectDatabase(uri);
const providers = createProviders(env);
const worker = workerId();
let count = 0;

if (mode === 'crash') {
  const job = await claimJob({ owner: 'express', worker });
  if (job) {
    await NotificationJob.updateOne(
      { _id: job._id },
      { $set: { [`attempts.${job.attemptCount - 1}.providerCalledAt`]: new Date() } },
    );
    count = 1;
  }
  console.log(JSON.stringify({ worker, mode, claimed: job ? String(job._id) : null }));
  process.exit(0); // dies holding the lease, without recording a result
}

for (let idle = 0; idle < 3;) {
  const n =
    mode === 'events'
      ? await processEvents({ env, worker, limit: 10 })
      : await deliverJobs({ env, providers, worker, limit: 5 });
  count += n;
  idle = n === 0 ? idle + 1 : 0;
}
console.log(JSON.stringify({ worker, mode, count }));
await mongoose.disconnect();
