import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../../middleware/validate.js';
import { ApiError } from '../../../utils/ApiError.js';
import { MODEL_ID } from './aiConfig.service.js';

/**
 * Vendor-only AI configuration endpoints (`/api/v1/vendor/settings/ai`).
 * Mounted inside the vendor portal router, so every route requires a signed-in
 * vendor (RentFlow's shop administrator role) and, for writes, a CSRF token.
 *
 * Responses carry masked status only (provider, model, "••••wxyz", test
 * outcomes) and are never cached. Keys arrive in request bodies only, which
 * are not logged; validation messages never echo the submitted value.
 */
const apiKey = z
  .string({ error: 'Enter the API key' })
  .trim()
  .min(20, 'That is too short to be a Gemini API key')
  .max(200, 'That is too long to be a Gemini API key')
  .regex(/^[A-Za-z0-9_.-]+$/, 'An API key contains only letters, digits, - _ and .');

const model = z
  .string({ error: 'Enter a model id' })
  .trim()
  .toLowerCase()
  .regex(MODEL_ID, 'Enter a model id such as gemini-3.5-flash-lite');

export function createVendorAiConfigRoutes({ env, store }) {
  const router = Router();

  // Writes and tests call Google from the server: bound them per vendor account.
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `ai-config:${req.user?._id ?? 'anonymous'}`,
    skip: () => env.isTest,
    handler: (req, res, next) =>
      next(
        new ApiError(
          429,
          'RATE_LIMITED',
          'Too many configuration attempts. Wait a few minutes and try again.',
        ),
      ),
  });

  router.use('/settings/ai', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/settings/ai', async (req, res) => {
    await store.maybeRefresh();
    res.json({ configuration: store.status() });
  });

  router.put(
    '/settings/ai',
    limiter,
    validate({ body: z.strictObject({ apiKey: apiKey.optional(), model }) }),
    async (req, res) => {
      const result = await store.save({ ...req.body, user: req.user });
      res.json(result);
    },
  );

  router.post(
    '/settings/ai/check',
    limiter,
    validate({ body: z.strictObject({ apiKey: apiKey.optional(), model: model.optional() }) }),
    async (req, res) => {
      const test = await store.test(req.body);
      res.json({ test, configuration: store.status() });
    },
  );

  router.delete('/settings/ai', async (req, res) => {
    res.json(await store.remove());
  });

  return router;
}
