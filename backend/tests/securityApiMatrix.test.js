/**
 * Phase 10A — systematic endpoint protection matrix.
 *
 * The route list is NOT hand-maintained: it is recorded from the real router
 * while the app is built (tests/support/routeInventory.js), so an endpoint
 * added later without protection fails this suite. For every registered
 * endpoint it checks, against the real server:
 *   - unauthenticated access is refused (401) unless the endpoint is on the
 *     explicit public allowlist;
 *   - the wrong role is refused (403) for /customer/* and /vendor/*;
 *   - every state-changing browser endpoint refuses a missing or forged CSRF token;
 *   - service (n8n) endpoints refuse requests without service authentication;
 *   - credentialed CORS is refused for hostile origins.
 */
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectTestDatabase, dropTestDatabase, testEnv, TEST_CLIENT_ORIGIN } from './helpers.js';
import { client, signedIn } from './inventoryHelpers.js';
import { recordRoutes } from './support/routeInventory.js';
import { createApp } from '../src/app.js';

const SERVICE_TOKEN = 'matrix-test-service-token-0123456789abcdef0123';

/** Endpoints that are intentionally reachable without signing in. */
const PUBLIC = [
  /^GET \/api\/v1\/health(\/ready)?$/,
  /^GET \/api\/v1\/auth\/csrf$/,
  /^POST \/api\/v1\/auth\/(register|login|logout)$/,
  // Milestone A: account recovery and e-mail confirmation work without a session (the
  // link may be opened on another device). Rate-limited; secrets travel in the body only.
  /^POST \/api\/v1\/auth\/(email\/verify|password\/forgot|password\/reset(\/check)?)$/,
  // Batch A: Google sign-in. Which providers are on; starting a sign-in (linking needs a
  // session and is checked inside the handler); Google's redirect back; and the
  // first-time sign-up step, authorised by its single-use, cookie-bound ticket.
  /^GET \/api\/v1\/auth\/providers$/,
  /^POST \/api\/v1\/auth\/google\/start$/,
  /^GET \/api\/v1\/auth\/google\/callback$/,
  /^(GET|POST|DELETE) \/api\/v1\/auth\/google\/signup$/,
  /^GET \/api\/v1\/catalog\//,
  /^POST \/api\/v1\/catalog\/quotes$/,
];
const isPublic = (r) => PUBLIC.some((p) => p.test(`${r.method} ${r.path}`));
const isService = (r) => r.path.startsWith('/api/v1/integrations/');
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Fills route parameters with well-formed values that reference nothing. */
function concrete(path) {
  return path
    .replace(/:reference/g, () => (path.includes('/support/') ? 'SUP-ABCDEF' : 'RF-ABCDEF'))
    .replace(/:slug/g, 'no-such-equipment')
    .replace(/:key/g, `${randomUUID()}.jpg`)
    .replace(/:\w+/g, () => String(new mongoose.Types.ObjectId()));
}

let inventory;
let app;
let customer;
let vendor;

beforeAll(async () => {
  await connectTestDatabase();
  // The failed-authentication limiter (tested in n8nPhase1.test.js) is raised so
  // every endpoint's own 401 is observed here.
  inventory = recordRoutes(() =>
    createApp(testEnv({ N8N_SERVICE_TOKEN: SERVICE_TOKEN, N8N_AUTH_FAILURE_LIMIT: '1000' })),
  );
  app = inventory.app;
  customer = await signedIn(app, 'customer');
  vendor = await signedIn(app, 'vendor');
});
afterAll(dropTestDatabase);

async function send(api, method, url, { csrf = true } = {}) {
  if (!UNSAFE.has(method)) return api.agent.get(url);
  if (!csrf) return api.agent[method.toLowerCase()](url).send({});
  const token = (await api.agent.get('/api/v1/auth/csrf')).body.csrfToken;
  return api.agent[method.toLowerCase()](url).set('X-CSRF-Token', token).send({});
}

describe('route inventory', () => {
  it('records every registered endpoint and classifies each one', () => {
    const { routes } = inventory;
    // 150+ endpoints at the time of the audit; a sudden drop means recording broke.
    expect(routes.length).toBeGreaterThan(140);
    for (const route of routes) {
      const area =
        isPublic(route) ||
        isService(route) ||
        /^\/api\/v1\/(customer|vendor|users|notifications|moderation)(\/|$)/.test(route.path) ||
        route.path === '/api/v1/auth/me' ||
        route.path === '/api/v1/auth/methods' ||
        (route.method === 'DELETE' && route.path === '/api/v1/auth/google') ||
        /^\/api\/v1\/auth\/email\/(verification|change)$/.test(route.path);
      expect(area, `${route.method} ${route.path} is not in a known protection area`).toBe(true);
    }
  });

  it('exposes no test-only or development-only endpoint', () => {
    // The password-reset endpoints are a production feature (Milestone A), not a reset hook.
    const suspicious = inventory.routes.filter(
      (r) =>
        /(test|debug|seed|dev|reset|time-travel|__)/i.test(r.path) &&
        !/^\/api\/v1\/auth\/password\/reset(\/check)?$/.test(r.path),
    );
    expect(suspicious).toEqual([]);
  });
});

describe('authentication is required everywhere except the public allowlist', () => {
  it('refuses every protected endpoint without a session (401)', async () => {
    const anonymous = client(app);
    const failures = [];
    for (const route of inventory.routes) {
      if (isPublic(route) || isService(route)) continue;
      const res = await send(anonymous, route.method, concrete(route.path));
      if (res.status !== 401) failures.push(`${route.method} ${route.path} → ${res.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('refuses a forged / garbage session cookie on protected endpoints', async () => {
    const sample = inventory.routes.filter(
      (r) => r.method === 'GET' && /^\/api\/v1\/(customer|vendor)\//.test(r.path),
    );
    for (const route of sample) {
      const res = await request(app)
        .get(concrete(route.path))
        .set('Cookie', 'rf_session=eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.');
      expect(res.status, `${route.path}`).toBe(401);
    }
  });
});

describe('role separation at the server boundary', () => {
  it('a customer session is refused on every vendor endpoint (403)', async () => {
    const failures = [];
    for (const route of inventory.routes.filter((r) => r.path.startsWith('/api/v1/vendor/'))) {
      const res = await send(customer, route.method, concrete(route.path));
      if (res.status !== 403 || res.body.error?.code !== 'FORBIDDEN') {
        failures.push(`${route.method} ${route.path} → ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('a vendor session is refused on every customer endpoint (403)', async () => {
    const failures = [];
    for (const route of inventory.routes.filter((r) => r.path.startsWith('/api/v1/customer/'))) {
      const res = await send(vendor, route.method, concrete(route.path));
      if (res.status !== 403 || res.body.error?.code !== 'FORBIDDEN') {
        failures.push(`${route.method} ${route.path} → ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
  });
});

describe('CSRF protection on every state-changing browser endpoint', () => {
  const browserUnsafe = () => inventory.routes.filter((r) => UNSAFE.has(r.method) && !isService(r));

  it('refuses every unsafe request without a CSRF token, even when signed in', async () => {
    const failures = [];
    for (const route of browserUnsafe()) {
      const api = route.path.startsWith('/api/v1/customer/') ? customer : vendor;
      const res = await send(api, route.method, concrete(route.path), { csrf: false });
      if (res.status !== 403 || res.body.error?.code !== 'CSRF_INVALID') {
        failures.push(`${route.method} ${route.path} → ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('refuses a token signed for a different nonce, or a token without its cookie', async () => {
    const a = client(app);
    const b = client(app);
    const tokenOfA = (await a.agent.get('/api/v1/auth/csrf')).body.csrfToken;
    await b.agent.get('/api/v1/auth/csrf');
    const swapped = await b.agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', tokenOfA)
      .send({ email: 'x@example.test', password: 'whatever1' });
    expect(swapped.status).toBe(403);

    const cookieless = await request(app)
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', tokenOfA)
      .send({ email: 'x@example.test', password: 'whatever1' });
    expect(cookieless.status).toBe(403);
  });
});

describe('service endpoints (n8n) require service authentication', () => {
  it('refuses every integration endpoint without the bearer token and signature', async () => {
    const failures = [];
    for (const route of inventory.routes.filter(isService)) {
      const url = concrete(route.path);
      const plain = await request(app)[route.method.toLowerCase()](url).send({});
      const bearerOnly = await request(app)
        [route.method.toLowerCase()](url)
        .set('Authorization', `Bearer ${SERVICE_TOKEN}`)
        .send({});
      // A browser session + CSRF token is not a service credential either.
      const browser = await send(vendor, route.method, url);
      for (const [label, res] of [
        ['none', plain],
        ['bearer only', bearerOnly],
        ['vendor session', browser],
      ]) {
        if (res.status !== 401)
          failures.push(`${route.method} ${route.path} (${label}) → ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('integration endpoints do not exist at all when no service token is configured', async () => {
    const plainApp = createApp(testEnv());
    const res = await request(plainApp).post('/api/v1/integrations/n8n/jobs/claim').send({});
    expect(res.status).toBe(404);
  });
});

describe('credentialed CORS', () => {
  it('refuses hostile origins and never reflects them', async () => {
    for (const origin of ['https://evil.example', 'http://localhost:5173.evil.example', 'null']) {
      const preflight = await request(app)
        .options('/api/v1/customer/reservations')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'x-csrf-token');
      expect(preflight.status).toBe(403);
      expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
      const simple = await request(app).get('/api/v1/auth/csrf').set('Origin', origin);
      expect(simple.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('allows only the configured origin, with credentials', async () => {
    const res = await request(app)
      .options('/api/v1/customer/reservations')
      .set('Origin', TEST_CLIENT_ORIGIN)
      .set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(TEST_CLIENT_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });
});
