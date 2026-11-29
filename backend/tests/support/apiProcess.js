/**
 * A separate Node.js process running the real RentFlow API against the shared
 * test replica set (Phase 10A concurrency audit). Prints `READY <port>` once
 * listening; exits when its stdin closes or it receives SIGTERM.
 *
 *   node apiProcess.js <mongoUri> <jwtSecret> <csrfSecret>
 *
 * Uses the same test-only secrets as the parent so a session created by one
 * process is valid in every process (as with several real API instances).
 */
import { createApp } from '../../src/app.js';
import { connectDatabase, disconnectDatabase } from '../../src/config/database.js';
import { loadEnv } from '../../src/config/env.js';

const [, , uri, jwtSecret, csrfSecret] = process.argv;
const env = loadEnv({
  NODE_ENV: 'test',
  MONGODB_URI: uri,
  JWT_SECRET: jwtSecret,
  CSRF_SECRET: csrfSecret,
  EMAIL_PROVIDER: 'capture',
  WHATSAPP_PROVIDER: 'disabled',
  AI_PROVIDER: 'disabled',
});
await connectDatabase(uri);
const server = createApp(env).listen(0, '127.0.0.1', () => {
  process.stdout.write(`READY ${server.address().port}\n`);
});

const stop = async () => {
  server.close();
  await disconnectDatabase();
  process.exit(0);
};
process.stdin.on('end', stop);
process.stdin.resume();
process.on('SIGTERM', stop);
