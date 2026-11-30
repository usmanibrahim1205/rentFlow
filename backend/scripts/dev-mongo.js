/**
 * Local development database: a persistent single-node MongoDB replica set
 * (reservations need transactions, which need a replica set).
 *
 *   npm run db:dev -w backend
 *
 * Uses the official mongod binary that mongodb-memory-server downloads (no
 * separate MongoDB install needed). Data persists in backend/.mongodb-data.
 * Safe to stop (Ctrl+C) and start again: the replica set is only initiated once.
 *
 * Then use in backend/.env:
 *   MONGODB_URI=mongodb://127.0.0.1:27017/rentflow?replicaSet=rs0
 */
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MongoBinary } from 'mongodb-memory-server';
import mongoose from 'mongoose';

// Phase 10D: `--port` / `--data` start a SEPARATE instance (e.g. the demo database:
// `npm run db:demo -w backend` = port 27018, data in backend/.mongodb-demo).
const { values: args } = parseArgs({
  options: { port: { type: 'string' }, data: { type: 'string' } },
});
const PORT = Number(args.port ?? process.env.DEV_MONGO_PORT ?? 27017);
const REPLICA_SET = 'rs0';
const BACKEND = fileURLToPath(new URL('..', import.meta.url));
const dbPath = path.resolve(BACKEND, args.data ?? '.mongodb-data');

const binary = await MongoBinary.getPath();
await mkdir(dbPath, { recursive: true });

const mongod = spawn(
  binary,
  [
    '--replSet',
    REPLICA_SET,
    '--dbpath',
    dbPath,
    '--port',
    String(PORT),
    '--bind_ip',
    '127.0.0.1',
    '--logpath',
    path.join(dbPath, 'mongod.log'),
    '--logappend',
  ],
  { stdio: 'inherit' },
);
mongod.on('exit', (code) => {
  console.log(`mongod exited (${code}).`);
  process.exit(code ?? 0);
});
const stop = () => mongod.kill('SIGINT');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

// Wait for mongod, initiate the replica set once, then wait for a primary.
const client = new mongoose.mongo.MongoClient(
  `mongodb://127.0.0.1:${PORT}/?directConnection=true`,
  {
    serverSelectionTimeoutMS: 2000,
  },
);
for (let attempt = 1; ; attempt += 1) {
  try {
    await client.connect();
    break;
  } catch (error) {
    if (attempt >= 30) throw error;
    await sleep(1000);
  }
}
const admin = client.db('admin');
try {
  await admin.command({
    replSetInitiate: { _id: REPLICA_SET, members: [{ _id: 0, host: `127.0.0.1:${PORT}` }] },
  });
  console.log(`Replica set ${REPLICA_SET} initiated.`);
} catch (error) {
  if (error.codeName !== 'AlreadyInitialized') throw error;
}
for (let attempt = 1; attempt <= 30; attempt += 1) {
  if ((await admin.command({ hello: 1 })).isWritablePrimary) break;
  await sleep(500);
}
await client.close();

console.log(`MongoDB replica set ready on 127.0.0.1:${PORT} (data: ${dbPath})`);
console.log(`MONGODB_URI=mongodb://127.0.0.1:${PORT}/rentflow?replicaSet=${REPLICA_SET}`);
console.log('Press Ctrl+C to stop.');
