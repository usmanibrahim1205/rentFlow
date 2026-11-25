import mongoose from 'mongoose';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { supportsTransactions } from './config/transactions.js';
import { startAutomationWorker } from './modules/automation/runner.js';
import { startOperationsSweeper } from './modules/operations/overdue.js';
import { startExpirySweeper } from './modules/reservations/expiry.js';

let env;
try {
  env = loadEnv();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

let server;
let stopExpirySweeper = () => {};
let stopOperationsSweeper = () => {};
let stopAutomationWorker = () => {};
let shuttingDown = false;

async function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${reason} received - shutting down gracefully...`);

  const forceExit = setTimeout(() => {
    console.error(`Shutdown timed out after ${env.SHUTDOWN_TIMEOUT_MS}ms; forcing exit.`);
    process.exit(1);
  }, env.SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    stopExpirySweeper();
    stopOperationsSweeper();
    stopAutomationWorker();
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

async function start() {
  try {
    const connection = await connectDatabase(env.MONGODB_URI);
    console.log(`MongoDB connected (database: ${connection.name}).`);
  } catch (error) {
    console.error(`Could not connect to MongoDB: ${error.message}`);
    process.exit(1);
  }

  const app = createApp(env); // also registers every Mongoose model

  // Create collections and indexes up front: transactions should not have to
  // create collections implicitly.
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

  if (await supportsTransactions()) {
    console.log('MongoDB transactions available (replica set).');
  } else {
    console.warn(
      'WARNING: MongoDB is not running as a replica set. Reservations and archive/status ' +
        'changes that affect bookings will be refused with 503 TRANSACTIONS_UNAVAILABLE. ' +
        'See "Database setup" in the README.',
    );
  }
  stopExpirySweeper = startExpirySweeper({ intervalMs: env.RESERVATION_SWEEP_SECONDS * 1000 });
  // Overdue rentals and booking risks (same cadence; idempotent across servers).
  // Events, notifications, reminders, waitlist (idempotent across processes).
  stopAutomationWorker = startAutomationWorker({ env, providers: app.locals.providers });
  stopOperationsSweeper = startOperationsSweeper({
    intervalMs: env.RESERVATION_SWEEP_SECONDS * 1000,
  });

  server = app.listen(env.PORT, (error) => {
    if (error) {
      console.error(`Could not start HTTP server: ${error.message}`);
      shutdown('Startup failure', 1);
      return;
    }
    console.log(`RentFlow API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
  shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  shutdown('uncaughtException', 1);
});

start();
