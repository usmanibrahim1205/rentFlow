import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase, getDatabaseStatus } from '../src/config/database.js';
import { testEnv } from './helpers.js';

// Runs against a real, throwaway mongod process started by mongodb-memory-server.
describe('MongoDB connectivity', () => {
  let mongod;

  beforeAll(async () => {
    // mongod can take a while to boot on Windows (first run, antivirus scans).
    mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
    await connectDatabase(mongod.getUri('rentflow-test'));
  });

  afterAll(async () => {
    await disconnectDatabase();
    await mongod?.stop();
  });

  it('connects with Mongoose and can talk to the server', async () => {
    const status = getDatabaseStatus();
    expect(status).toEqual({ state: 'connected', connected: true, name: 'rentflow-test' });
  });

  it('reports the connection through the health endpoints', async () => {
    const app = createApp(testEnv());

    const health = await request(app).get('/api/v1/health');
    expect(health.body.database).toMatchObject({ state: 'connected', connected: true });

    const ready = await request(app).get('/api/v1/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');
  });

  it('disconnects cleanly', async () => {
    await disconnectDatabase();
    expect(getDatabaseStatus().state).toBe('disconnected');
  });
});
