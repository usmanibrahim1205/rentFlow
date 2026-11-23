import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createErrorHandler } from '../src/middleware/errorHandler.js';
import { validate } from '../src/middleware/validate.js';

// A throwaway app that exercises the validation and error-handling
// infrastructure without defining any real business endpoint.
function buildApp() {
  const app = express();
  app.use(express.json());

  app.post(
    '/items/:id',
    validate({
      params: z.object({ id: z.string().regex(/^\d+$/, 'id must be numeric') }),
      query: z.object({ dryRun: z.enum(['true', 'false']).default('false') }),
      body: z.object({
        name: z.string().trim().min(1),
        quantity: z.coerce.number().int().positive(),
      }),
    }),
    (req, res) => res.json({ validated: req.validated, body: req.body }),
  );

  app.get('/boom', () => {
    throw new Error('database password leaked in message');
  });

  const logger = { error: vi.fn() };
  app.use(createErrorHandler({ isProduction: true, logger }));
  return { app, logger };
}

describe('validate middleware', () => {
  it('passes parsed values through to the handler', async () => {
    const { app } = buildApp();
    const res = await request(app).post('/items/42').send({ name: '  Tripod ', quantity: '3' });

    expect(res.status).toBe(200);
    expect(res.body.validated).toEqual({
      params: { id: '42' },
      query: { dryRun: 'false' },
      body: { name: 'Tripod', quantity: 3 },
    });
    expect(res.body.body).toEqual({ name: 'Tripod', quantity: 3 });
  });

  it('collects issues from every request part into a 422 response', async () => {
    const { app } = buildApp();
    const res = await request(app).post('/items/abc?dryRun=maybe').send({ name: '' });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const locations = res.body.error.details.map((d) => `${d.location}:${d.path}`);
    expect(locations).toEqual(
      expect.arrayContaining(['params:id', 'query:dryRun', 'body:name', 'body:quantity']),
    );
  });
});

describe('error handler', () => {
  it('hides internal error details in production and logs them', async () => {
    const { app, logger } = buildApp();
    const res = await request(app).get('/boom');

    expect(res.status).toBe(500);
    expect(res.body.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/password/);
    expect(logger.error).toHaveBeenCalledOnce();
  });
});
