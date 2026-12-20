import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { checkExplicitConfiguration, loadEnv } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { assertProductionDependencySafety } from './config/dependencySafety.js';
import { supportsTransactions } from './config/transactions.js';
import { startAutomationWorker } from './modules/automation/runner.js';
import { startChatwootWorker } from './modules/chatwoot/worker.js';
import { startOperationsSweeper } from './modules/operations/overdue.js';
import { startExpirySweeper } from './modules/reservations/expiry.js';
import { startPaymentSweeper } from './modules/payments/matching.service.js';
import { ensurePaymentIntentIndexes } from './modules/payments/paymentIntent.model.js';
import { startAutopilotSweeper } from './modules/autopilot/runner.js';

// `npm run dev` passes --default-env=development; `npm start` passes nothing, so a
// deployment without NODE_ENV fails instead of silently running in development.
const { values: args } = parseArgs({
  options: { 'default-env': { type: 'string' } },
  strict: false,
});

let env;
try {
  const explicit = checkExplicitConfiguration(process.env, { defaultEnv: args['default-env'] });
  if (!explicit.ok) throw new Error(explicit.message);
  env = loadEnv(explicit.source);
  assertProductionDependencySafety(env);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

let server;
let app;
let stopExpirySweeper = () => {};
let stopPaymentSweeper = () => {};
let stopOperationsSweeper = () => {};
let stopAutopilotSweeper = () => {};
let stopAutomationWorker = () => {};
let stopChatwootWorker = () => {};
let shuttingDown = false;

async function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  // Readiness turns 503 at once, so a load balancer stops sending new traffic.
  if (app) app.locals.runtime.shuttingDown = true;
  console.log(`${reason} received - shutting down gracefully...`);

  const forceExit = setTimeout(() => {
    console.error(`Shutdown timed out after ${env.SHUTDOWN_TIMEOUT_MS}ms; forcing exit.`);
    process.exit(1);
  }, env.SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    stopExpirySweeper();
    stopPaymentSweeper();
    stopOperationsSweeper();
    stopAutopilotSweeper();
    stopAutomationWorker();
    stopChatwootWorker();
    if (server?.listening) {
      // Stop accepting new connections and let in-flight requests finish.
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeIdleConnections();
      });
      console.log('HTTP server closed.');
    }
    await disconnectDatabase();
    console.log('MongoDB connection closed.');
  } catch (error) {
    console.error('Error during shutdown:', error);
    exitCode = 1;
  }

  process.exit(exitCode);
}

/** One line describing the effective configuration; never prints secrets or the URI. */
function describeConfiguration() {
  return [
    `mode=${env.NODE_ENV}`,
    `trustProxy=${env.trustProxy === false ? 'off' : env.trustProxy}`,
    `frontend=${env.frontendDistDir ? 'served' : 'not served'}`,
    `workers=${env.AUTOMATION_WORKER_ENABLED ? 'on' : 'OFF'}`,
    `delivery=${env.DELIVERY_OWNER}`,
    `n8nWebhook=${env.N8N_EVENT_WEBHOOK_URL ? 'on' : 'off'}`,
    `email=${env.EMAIL_PROVIDER}`,
    `whatsapp=${env.WHATSAPP_PROVIDER}`,
    `ai=${app?.locals.aiConfig?.effective().source ?? env.AI_PROVIDER}`,
    ...(env.PRODUCTION_LOCAL_VERIFICATION ? ['LOCAL-VERIFICATION (loopback only)'] : []),
  ].join(' ');
}

async function start() {
  try {
    const connection = await connectDatabase(env.MONGODB_URI);
    console.log(`MongoDB connected (database: ${connection.name}).`);
  } catch (error) {
    console.error(`Could not connect to MongoDB: ${error.message}`);
    process.exit(1);
  }
  // The driver reconnects by itself; readiness reports 503 while it is away.
  mongoose.connection.on('disconnected', () => {
    if (!shuttingDown) console.error('MongoDB connection lost; readiness is now unavailable.');
  });
  mongoose.connection.on('reconnected', () => console.log('MongoDB connection restored.'));

  app = createApp(env); // also registers every Mongoose model

  // Create collections and indexes up front: transactions should not have to
  // create collections implicitly. Older payment intents first lose their
  // one-intent-per-booking index (online balance/extension payments).
  await ensurePaymentIntentIndexes();
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

  // AI key and model saved in System Settings (encrypted); the environment is the fallback.
  try {
    await app.locals.aiConfig.refresh();
  } catch {
    console.warn('AI configuration could not be loaded; using the environment configuration.');
  }

  const transactions = await supportsTransactions();
  app.locals.runtime.transactions = transactions;
  if (transactions) {
    console.log('MongoDB transactions available (replica set).');
  } else if (env.isProduction) {
    // Booking, custody and ledger writes need transactions; never serve without them.
    console.error(
      'MongoDB is not a replica set: transactions are unavailable. Production refuses to start ' +
        '(see "MongoDB" in docs/DEPLOYMENT-GUIDE.md).',
    );
    await disconnectDatabase();
    process.exit(1);
  } else {
    console.warn(
      'WARNING: MongoDB is not running as a replica set. Reservations and archive/status ' +
        'changes that affect bookings will be refused with 503 TRANSACTIONS_UNAVAILABLE. ' +
        'See "Database setup" in the README.',
    );
  }
  stopExpirySweeper = startExpirySweeper({ intervalMs: env.RESERVATION_SWEEP_SECONDS * 1000 });
  // Prepaid payments: grace before expiry, interrupted readings and unmatched payments.
  stopPaymentSweeper = startPaymentSweeper(app.locals.paymentMatcher, {
    intervalMs: Math.min(env.RESERVATION_SWEEP_SECONDS, 30) * 1000,
  });
  // Overdue rentals and booking risks (same cadence; idempotent across servers).
  // Events, notifications, reminders, waitlist (idempotent across processes).
  stopAutomationWorker = startAutomationWorker({
    env,
    providers: app.locals.providers,
    notifier: app.locals.eventNotifier,
  });
  // Chatwoot support desk: outbox delivery, Flo's automatic return, delivery states.
  stopChatwootWorker = startChatwootWorker({ chatwoot: app.locals.chatwoot });
  stopOperationsSweeper = startOperationsSweeper({
    intervalMs: env.RESERVATION_SWEEP_SECONDS * 1000,
  });
  // Lifecycle autopilot: preparation, substitution, extensions, no-shows, settlement,
  // refund tasks (policy-controlled; the emergency pause stops it).
  stopAutopilotSweeper = startAutopilotSweeper({
    intervalMs: Math.max(env.RESERVATION_SWEEP_SECONDS, 60) * 1000,
    settings: app.locals.paymentSettings,
    inspection: app.locals.inspectionAssistant,
  });

  const onListening = (error) => {
    if (error) {
      console.error(`Could not start HTTP server: ${error.message}`);
      shutdown('Startup failure', 1);
      return;
    }
    const where = env.listenHost ?? 'all interfaces';
    console.log(
      `RentFlow API listening on port ${env.PORT} (${where}); ${describeConfiguration()}`,
    );
  };
  server = env.listenHost
    ? app.listen(env.PORT, env.listenHost, onListening)
    : app.listen(env.PORT, onListening);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// Process managers on Windows (e.g. PM2) and the local verification harness ask for a
// graceful stop over IPC, because POSIX signals cannot be delivered there.
process.on('message', (message) => {
  if (message === 'shutdown') shutdown('shutdown message');
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
  shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  shutdown('uncaughtException', 1);
});

start();
