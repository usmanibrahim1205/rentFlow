import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { signedIn } from './inventoryHelpers.js';

/**
 * The Playwright harness has a TEST-ONLY control server (e2e/support/test-backend.js)
 * that expires holds and moves rental periods. It must never be reachable through
 * the application itself — in development or production.
 */

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTROL_PATHS = ['/expire-hold', '/shift-period'];

async function sourceFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((e) => {
      const full = path.join(dir, e.name);
      return e.isDirectory() ? sourceFiles(full) : full.endsWith('.js') ? [full] : [];
    }),
  );
  return files.flat();
}

let app;
beforeAll(async () => {
  await connectTestDatabase();
  app = createApp(testEnv({ NODE_ENV: 'development' }));
});
afterAll(dropTestDatabase);

describe('test-harness control endpoints are isolated from the application', () => {
  it('are not routes of the application (any prefix, any method)', async () => {
    for (const control of CONTROL_PATHS) {
      for (const prefix of ['', '/api', '/api/v1', '/api/v1/vendor', '/api/v1/customer']) {
        for (const method of ['get', 'post']) {
          const res = await request(app)[method](`${prefix}${control}?reference=RF-AAAAAA`);
          expect([401, 403, 404], `${method} ${prefix}${control}`).toContain(res.status);
          expect(res.body?.matched).toBeUndefined();
          expect(res.body?.expired).toBeUndefined();
        }
      }
    }
  });

  it('are not found even for a signed-in vendor', async () => {
    const vendor = await signedIn(app, 'vendor');
    for (const control of CONTROL_PATHS) {
      expect((await vendor.post(`/vendor${control}?reference=RF-AAAAAA`, {})).status).toBe(404);
      expect((await vendor.post(`${control}?reference=RF-AAAAAA`, {})).status).toBe(404);
    }
  });

  it('application source never registers or imports the harness', async () => {
    for (const file of await sourceFiles(path.join(backendRoot, 'src'))) {
      const text = await readFile(file, 'utf8');
      for (const control of CONTROL_PATHS) {
        expect(text.includes(control), `${file} mentions ${control}`).toBe(false);
      }
      expect(/e2e\/support|test-backend/.test(text), `${file} imports the e2e harness`).toBe(false);
    }
  });

  it('the harness binds its control server to loopback on a separate port', async () => {
    const harness = await readFile(
      path.join(backendRoot, '..', 'e2e', 'support', 'test-backend.js'),
      'utf8',
    );
    expect(harness).toMatch(/\.listen\(E2E_CONTROL_PORT, '127\.0\.0\.1'\)/);
    expect(harness).toMatch(/MongoMemoryReplSet/); // never a real database
  });
});
