/**
 * Phase 10D — production configuration, reverse-proxy trust, health endpoints,
 * the DEP-10A-01 release guard and same-origin serving.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  checkExplicitConfiguration,
  EnvValidationError,
  loadEnv,
  parseTrustProxy,
  REQUIRED_IN_PRODUCTION,
} from '../src/config/env.js';
import {
  assertProductionDependencySafety,
  imageProcessingStatus,
  installedSharpVersion,
  versionAtLeast,
} from '../src/config/dependencySafety.js';
import { createErrorHandler } from '../src/middleware/errorHandler.js';
import { prepareImage } from '../src/modules/vendorAi/images.js';
import { createUser } from '../src/modules/users/users.service.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';

const random = () => randomBytes(48).toString('base64url');
const ORIGIN = 'https://rentals.rentflow-shop.app';

/** A complete, valid production environment (explicit values only). */
function productionSource(overrides = {}) {
  return {
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/rentflow-prod-check',
    JWT_SECRET: random(),
    CSRF_SECRET: random(),
    CLIENT_ORIGINS: ORIGIN,
    APP_BASE_URL: ORIGIN,
    TRUST_PROXY: 'loopback',
    DELIVERY_OWNER: 'express',
    EMAIL_PROVIDER: 'capture',
    WHATSAPP_PROVIDER: 'disabled',
    AI_PROVIDER: 'disabled',
    ...overrides,
  };
}
const issuesOf = (source) => {
  try {
    loadEnv(source);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(EnvValidationError);
    return error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  }
};

describe('explicit production configuration (CFG-10A-02)', () => {
  it('the server entry refuses to start without an explicit NODE_ENV', () => {
    const result = checkExplicitConfiguration({ MONGODB_URI: 'mongodb://x/y' });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/NODE_ENV is not set/);
  });

  it('`npm run dev` stays one command: --default-env=development fills the gap', () => {
    const result = checkExplicitConfiguration({}, { defaultEnv: 'development' });
    expect(result).toMatchObject({ ok: true, source: { NODE_ENV: 'development' } });
    // An explicit value always wins over the dev default.
    const explicit = checkExplicitConfiguration(
      { NODE_ENV: 'production', ...productionSource() },
      { defaultEnv: 'development' },
    );
    expect(explicit.source.NODE_ENV).toBe('production');
  });

  it('production requires every deployment decision to be explicit', () => {
    for (const key of REQUIRED_IN_PRODUCTION) {
      const source = productionSource({ [key]: '' });
      const result = checkExplicitConfiguration(source);
      expect(result.ok, key).toBe(false);
      expect(result.message).toContain(key);
    }
    expect(checkExplicitConfiguration(productionSource()).ok).toBe(true);
  });

  it('a complete production configuration loads with secure derived settings', () => {
    const env = loadEnv(productionSource());
    expect(env.isProduction).toBe(true);
    expect(env.trustProxy).toBe('loopback');
    expect(env.listenHost).toBeUndefined();
  });

  it('refuses insecure origins and links', () => {
    expect(
      issuesOf(productionSource({ CLIENT_ORIGINS: 'http://rentals.rentflow-shop.app' })),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/CLIENT_ORIGINS: .*https/)]));
    expect(issuesOf(productionSource({ CLIENT_ORIGINS: 'https://localhost:5173' }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/local or reserved/)]),
    );
    expect(issuesOf(productionSource({ CLIENT_ORIGINS: 'https://shop.example' }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/local or reserved/)]),
    );
    expect(issuesOf(productionSource({ CLIENT_ORIGINS: `${ORIGIN}/app` }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/origin only/)]),
    );
    expect(issuesOf(productionSource({ APP_BASE_URL: 'https://other.rentflow-shop.app' }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/APP_BASE_URL: must be on one of/)]),
    );
    expect(issuesOf(productionSource({ GEMINI_API_BASE_URL: 'http://127.0.0.1:9999' }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/GEMINI_API_BASE_URL/)]),
    );
  });

  it('refuses weak, example and reused secrets', () => {
    expect(issuesOf(productionSource({ JWT_SECRET: 'a'.repeat(48) }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/JWT_SECRET has too few distinct/)]),
    );
    expect(
      issuesOf(
        productionSource({ CSRF_SECRET: 'test-csrf-secret-0123456789abcdef0123456789abcdef' }),
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/CSRF_SECRET looks like an example/)]));
    const shared = random();
    expect(issuesOf(productionSource({ JWT_SECRET: shared, N8N_SERVICE_TOKEN: shared }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/N8N_SERVICE_TOKEN: must differ/)]),
    );
    // Placeholders are still reported (Phase 1 rule).
    expect(issuesOf(productionSource({ JWT_SECRET: `change-me-${random()}` }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/placeholder/)]),
    );
  });

  it('never represents the mock AI provider as live, and needs a real Resend sender', () => {
    expect(issuesOf(productionSource({ AI_PROVIDER: 'mock' }))).toEqual(
      expect.arrayContaining([expect.stringMatching(/mock AI provider/)]),
    );
    expect(
      issuesOf(
        productionSource({
          EMAIL_PROVIDER: 'resend',
          RESEND_API_KEY: 're_placeholder_value_for_validation',
        }),
      ),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/EMAIL_FROM/)]));
  });

  it('local production verification is loopback-only and forces a loopback listener', () => {
    const local = loadEnv(
      productionSource({
        CLIENT_ORIGINS: 'http://localhost:5310',
        APP_BASE_URL: 'http://localhost:5310',
        PRODUCTION_LOCAL_VERIFICATION: 'true',
        HOST: '0.0.0.0',
      }),
    );
    expect(local.listenHost).toBe('127.0.0.1');
    expect(
      issuesOf(productionSource({ PRODUCTION_LOCAL_VERIFICATION: 'true' })), // https real origin
    ).toEqual(expect.arrayContaining([expect.stringMatching(/allows only localhost/)]));
    expect(
      issuesOf({
        ...productionSource(),
        NODE_ENV: 'development',
        PRODUCTION_LOCAL_VERIFICATION: 'true',
      }),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/Only meaningful/)]));
  });

  it('development keeps its convenient defaults', () => {
    const env = testEnv();
    expect(env.trustProxy).toBe(false);
    expect(env.frontendDistDir).toBeNull();
  });
});

describe('reverse-proxy trust (CFG-10A-01)', () => {
  it('parses hop counts, addresses and keywords, and refuses `true`', () => {
    expect(parseTrustProxy(undefined)).toEqual({ ok: true, value: false });
    expect(parseTrustProxy('false')).toEqual({ ok: true, value: false });
    expect(parseTrustProxy('1')).toEqual({ ok: true, value: 1 });
    expect(parseTrustProxy('loopback, 10.0.0.0/8, fd00::/8')).toEqual({
      ok: true,
      value: 'loopback,10.0.0.0/8,fd00::/8',
    });
    for (const bad of ['true', '9', '10.0.0.0/33', 'proxy.internal', '1.2.3']) {
      expect(parseTrustProxy(bad).ok, bad).toBe(false);
    }
  });

  // Each case: who connects (supertest: 127.0.0.1) and what X-Forwarded-For says.
  const probe = (trust) => {
    const app = createApp(testEnv({ TRUST_PROXY: trust }));
    const mirror = express().set('trust proxy', app.get('trust proxy'));
    mirror.get('/probe', (req, res) =>
      res.json({ ip: req.ip, protocol: req.protocol, secure: req.secure }),
    );
    return mirror;
  };

  it('direct exposure ignores forwarded headers (spoofing has no effect)', async () => {
    const res = await request(probe('false'))
      .get('/probe')
      .set('X-Forwarded-For', '203.0.113.9')
      .set('X-Forwarded-Proto', 'https');
    expect(res.body.ip).toMatch(/127\.0\.0\.1/);
    expect(res.body).toMatchObject({ protocol: 'http', secure: false });
  });

  it('a trusted local proxy supplies the client IP and the HTTPS protocol', async () => {
    const res = await request(probe('loopback'))
      .get('/probe')
      .set('X-Forwarded-For', '203.0.113.9')
      .set('X-Forwarded-Proto', 'https');
    expect(res.body).toEqual({ ip: '203.0.113.9', protocol: 'https', secure: true });
  });

  it('a client cannot prepend a fake address in front of the proxy-added one', async () => {
    // The proxy APPENDS the real peer address; only the right-most trusted hop counts.
    const res = await request(probe('1'))
      .get('/probe')
      .set('X-Forwarded-For', '198.51.100.66, 203.0.113.9');
    expect(res.body.ip).toBe('203.0.113.9');
  });

  it('an untrusted subnet is not believed', async () => {
    const res = await request(probe('10.0.0.0/8'))
      .get('/probe')
      .set('X-Forwarded-For', '203.0.113.9');
    expect(res.body.ip).toMatch(/127\.0\.0\.1/);
  });

  describe('rate-limit isolation through the real sign-in limiter', () => {
    beforeAll(connectTestDatabase);
    afterAll(dropTestDatabase);

    const failLogin = async (app, ip) => {
      const agent = request.agent(app);
      const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
      const res = await agent
        .post('/api/v1/auth/login')
        .set({ 'X-CSRF-Token': csrf, 'X-Forwarded-For': ip })
        .send({ email: 'nobody@example.test', password: 'wrong password 123' });
      return res.status;
    };

    it('behind a trusted proxy, one client exhausting its limit does not block others', async () => {
      const app = createApp(testEnv({ TRUST_PROXY: 'loopback', LOGIN_RATE_LIMIT_MAX: '2' }));
      expect(await failLogin(app, '203.0.113.1')).toBe(401);
      expect(await failLogin(app, '203.0.113.1')).toBe(401);
      expect(await failLogin(app, '203.0.113.1')).toBe(429);
      expect(await failLogin(app, '203.0.113.2')).toBe(401); // a different client
    });

    it('without proxy trust, forged X-Forwarded-For values cannot escape the limit', async () => {
      const app = createApp(testEnv({ LOGIN_RATE_LIMIT_MAX: '2' }));
      expect(await failLogin(app, '203.0.113.1')).toBe(401);
      expect(await failLogin(app, '203.0.113.2')).toBe(401);
      expect(await failLogin(app, '203.0.113.3')).toBe(429);
    });
  });
});

describe('public health endpoints (CFG-10A-04)', () => {
  const env = testEnv();

  it('expose no infrastructure detail', async () => {
    const app = createApp(env);
    const health = await request(app).get('/api/v1/health');
    const text = JSON.stringify(health.body);
    expect(text).not.toMatch(/mongodb|127\.0\.0\.1|rentflow-test|environment|uptime|node|\\/);
    expect(health.headers['cache-control']).toBe('no-store');
  });

  it('readiness is unavailable while shutting down or without transactions', async () => {
    const app = createApp(env);
    app.locals.runtime.transactions = false;
    let res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.transactions).toBe('unavailable');

    app.locals.runtime.transactions = true;
    app.locals.runtime.shuttingDown = true;
    res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.accepting).toBe('shutting_down');
  });
});

describe('sharp release guard (DEP-10A-01)', () => {
  it('compares versions numerically', () => {
    expect(versionAtLeast('0.34.5', '0.35.6')).toBe(false);
    expect(versionAtLeast('0.35.5', '0.35.6')).toBe(false);
    expect(versionAtLeast('0.35.6-rc.0', '0.35.6')).toBe(false);
    expect(versionAtLeast('0.35.6', '0.35.6')).toBe(true);
    expect(versionAtLeast('0.36.0', '0.35.6')).toBe(true);
    expect(versionAtLeast('1.0.0', '0.35.6')).toBe(true);
  });

  it('reports the installed version honestly', () => {
    const status = imageProcessingStatus();
    expect(status.version).toBe(installedSharpVersion());
    expect(status.patched).toBe(versionAtLeast(installedSharpVersion(), '0.35.6'));
  });

  it('production refuses to start with an unpatched sharp; development is unaffected', () => {
    const unpatched = imageProcessingStatus('0.34.5');
    expect(() => assertProductionDependencySafety({ isProduction: true }, unpatched)).toThrow(
      /DEP-10A-01/,
    );
    expect(() =>
      assertProductionDependencySafety({ isProduction: false }, unpatched),
    ).not.toThrow();
    const patched = imageProcessingStatus('0.35.6');
    expect(() => assertProductionDependencySafety({ isProduction: true }, patched)).not.toThrow();
  });

  it('only a loopback-only local verification process may run with it, with a warning', () => {
    const warnings = [];
    const logger = { warn: (m) => warnings.push(m) };
    const local = loadEnv(
      productionSource({
        CLIENT_ORIGINS: 'http://localhost:5310',
        APP_BASE_URL: 'http://localhost:5310',
        PRODUCTION_LOCAL_VERIFICATION: 'true',
      }),
    );
    expect(local.listenHost).toBe('127.0.0.1');
    expect(() =>
      assertProductionDependencySafety(local, imageProcessingStatus('0.34.5'), logger),
    ).not.toThrow();
    expect(warnings.join(' ')).toMatch(/DEP-10A-01.*loopback only/);
    expect(() =>
      assertProductionDependencySafety(
        loadEnv(productionSource()),
        imageProcessingStatus('0.34.5'),
      ),
    ).toThrow(/DEP-10A-01/);
  });

  it('the AI image path is refused in production with an unpatched sharp (defence in depth)', async () => {
    const storage = { pathFor: () => 'never-read' };
    await expect(
      prepareImage(
        storage,
        { key: 'x.jpg' },
        { maxBytes: 1e6, isProduction: true, status: imageProcessingStatus('0.34.5') },
      ),
    ).rejects.toMatchObject({ statusCode: 503, code: 'IMAGE_ANALYSIS_UNAVAILABLE' });
  });
});

describe('same-origin production serving', () => {
  let dist;
  let app;
  let prodEnv;

  beforeAll(async () => {
    await connectTestDatabase();
    dist = await mkdtemp(path.join(os.tmpdir(), 'rentflow-dist-'));
    await mkdir(path.join(dist, 'assets'));
    await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>RentFlow</title>');
    await writeFile(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
    await writeFile(path.join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await writeFile(path.join(dist, '.env'), 'SECRET=1');
    const { MONGODB_URI } = testEnv();
    prodEnv = loadEnv(
      productionSource({
        MONGODB_URI,
        FRONTEND_DIST_DIR: dist,
        UPLOAD_DIR: path.join(dist, '..', `uploads-${path.basename(dist)}`),
      }),
    );
    app = createApp(prodEnv);
  });
  afterAll(async () => {
    await dropTestDatabase();
    await rm(dist, { recursive: true, force: true });
  });

  it('serves the SPA for direct navigation and refresh of client routes', async () => {
    for (const route of ['/', '/equipment', '/vendor/reservations/RF-ABCDEF', '/account?tab=x']) {
      const res = await request(app).get(route).set('Accept', 'text/html');
      expect(res.status, route).toBe(200);
      expect(res.text).toContain('<title>RentFlow</title>');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
  });

  it('caches hashed assets immutably and other files briefly', async () => {
    const asset = await request(app).get('/assets/index-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const icon = await request(app).get('/favicon.svg');
    expect(icon.headers['cache-control']).toBe('public, max-age=3600');
  });

  it('API, upload, evidence and missing-file paths never fall through to index.html', async () => {
    for (const url of [
      '/api/v1/does-not-exist',
      '/api',
      '/uploads/equipment/00000000-0000-4000-8000-000000000000.jpg',
      '/uploads/evidence/00000000-0000-4000-8000-000000000000.jpg',
      '/assets/missing.js',
      '/.env',
    ]) {
      const res = await request(app).get(url).set('Accept', 'text/html');
      expect(res.status, url).toBe(404);
      expect(res.headers['content-type'], url).toMatch(/application\/json/);
      expect(res.text, url).not.toContain('<title>RentFlow</title>');
    }
    // Only GET/HEAD navigations reach the SPA; other methods get the JSON 404.
    const post = await request(app).post('/equipment').set('Accept', 'text/html');
    expect(post.status).toBe(404);
    expect(post.headers['content-type']).toMatch(/application\/json/);
  });

  it('uses Secure __Host- cookies, CSRF protection and redacted errors', async () => {
    const email = `prod-${Date.now()}@example.test`;
    await createUser(
      { email, fullName: 'Prod Check', password: 'production check pass 1' },
      'customer',
    );

    const csrf = await request(app).get('/api/v1/auth/csrf');
    const csrfCookie = csrf.headers['set-cookie'].find((c) => c.startsWith('__Host-rf_csrf='));
    expect(csrfCookie).toMatch(/; Path=\//);
    expect(csrfCookie).toMatch(/HttpOnly/);
    expect(csrfCookie).toMatch(/Secure/);
    expect(csrfCookie).not.toMatch(/Domain=/i);
    const cookie = csrfCookie.split(';')[0];

    const noToken = await request(app)
      .post('/api/v1/auth/login')
      .set('Cookie', cookie)
      .send({ email, password: 'production check pass 1' });
    expect(noToken.status).toBe(403);
    expect(noToken.body.error.code).toBe('CSRF_INVALID');

    const login = await request(app)
      .post('/api/v1/auth/login')
      .set({ Cookie: cookie, 'X-CSRF-Token': csrf.body.csrfToken })
      .send({ email, password: 'production check pass 1' });
    expect(login.status).toBe(200);
    const session = login.headers['set-cookie'].find((c) => c.startsWith('__Host-rf_session='));
    expect(session).toMatch(/HttpOnly/);
    expect(session).toMatch(/Secure/);
    expect(session).toMatch(/SameSite=Lax/);

    const me = await request(app).get('/api/v1/auth/me').set('Cookie', session.split(';')[0]);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
  });

  it('redacts internal errors in production (no stack, no message detail)', async () => {
    const quiet = { error: () => {} };
    const make = (isProduction) =>
      express()
        .get('/boom', () => {
          throw new Error('connect ECONNREFUSED 10.1.2.3:27017 /srv/rentflow/secret-path');
        })
        .use(createErrorHandler({ isProduction, logger: quiet }));
    const prod = await request(make(true)).get('/boom');
    expect(prod.status).toBe(500);
    expect(prod.body.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    });
    expect(prod.text).not.toMatch(/ECONNREFUSED|10\.1\.2\.3|secret-path/);
    const dev = await request(make(false)).get('/boom');
    expect(dev.body.error.stack).toMatch(/ECONNREFUSED/);
  });
});
