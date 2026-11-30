import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { TEST_CLIENT_ORIGIN, testEnv } from './helpers.js';

const app = createApp(testEnv());

describe('GET /api/v1/health', () => {
  it('reports liveness and database state', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toMatchObject({
      status: 'ok',
      service: 'rentflow-api',
      apiVersion: 'v1',
      database: { state: 'disconnected', connected: false },
    });
    expect(new Date(res.body.timestamp).toString()).not.toBe('Invalid Date');
    // Phase 10D (CFG-10A-04): no environment, uptime or other infrastructure detail.
    expect(Object.keys(res.body).sort()).toEqual([
      'apiVersion',
      'database',
      'service',
      'status',
      'timestamp',
    ]);
    expect(Object.keys(res.body.database).sort()).toEqual(['connected', 'state']);
  });

  it('reports not-ready (503) while MongoDB is disconnected', async () => {
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unavailable');
  });
});

describe('error handling', () => {
  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body.error).toEqual({
      code: 'NOT_FOUND',
      message: 'Route GET /api/v1/does-not-exist not found',
    });
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });

  it('returns 400 for malformed JSON bodies', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{"broken":');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('returns 413 for oversized bodies', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ data: 'x'.repeat(200 * 1024) }));

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('security middleware', () => {
  it('sets security headers and hides the framework', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeDefined();
  });

  it('issues a request id, reusing a safe incoming one', async () => {
    const generated = await request(app).get('/api/v1/health');
    expect(generated.headers['x-request-id']).toMatch(/^[\w-]+$/);

    const reused = await request(app).get('/api/v1/health').set('X-Request-Id', 'trace-123');
    expect(reused.headers['x-request-id']).toBe('trace-123');

    const unsafe = await request(app).get('/api/v1/health').set('X-Request-Id', '<script>');
    expect(unsafe.headers['x-request-id']).not.toBe('<script>');
  });

  it('allows CORS requests from the configured frontend origin', async () => {
    const res = await request(app).get('/api/v1/health').set('Origin', TEST_CLIENT_ORIGIN);

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(TEST_CLIENT_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('answers CORS preflight requests from the frontend origin', async () => {
    const res = await request(app)
      .options('/api/v1/health')
      .set('Origin', TEST_CLIENT_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');

    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(TEST_CLIENT_ORIGIN);
  });

  it('rejects CORS requests from unknown origins', async () => {
    const res = await request(app).get('/api/v1/health').set('Origin', 'https://evil.example');

    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.body.error.code).toBe('CORS_REJECTED');
  });
});
