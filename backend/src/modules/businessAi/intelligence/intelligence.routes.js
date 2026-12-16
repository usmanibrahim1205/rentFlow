import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../../middleware/validate.js';
import { ApiError } from '../../../utils/ApiError.js';
import {
  getBriefingSettings,
  recentDeliveries,
  recipientOptions,
  updateBriefingSettings,
} from './delivery.js';
import { INSIGHT_PERIODS } from './inventory.js';

/**
 * Batch AI-4 — mounted inside the vendor router (`/api/v1/vendor`): signed-in vendor staff
 * only, CSRF on writes. Briefing and insights are shop-wide read models; generation is cached
 * and leased in the services.
 *
 *   GET  /business-ai/briefing                 cached today's briefing (generated if missing)
 *   POST /business-ai/briefing/refresh         recompute now (cooldown + lease)
 *   GET  /business-ai/briefing/delivery        WhatsApp delivery settings, recipients, history
 *   PUT  /business-ai/briefing/delivery        { version, enabled?, recipientId?, time? }
 *   GET  /business-ai/inventory-insights?period=
 *   POST /business-ai/inventory-insights/refresh { period }
 */

const periodQuery = z.strictObject({ period: z.enum(INSIGHT_PERIODS).default('last_30_days') });
const settingsBody = z.strictObject({
  version: z.number().int().min(1),
  enabled: z.boolean().optional(),
  recipientId: z
    .string()
    .regex(/^[a-f0-9]{24}$/i)
    .nullable()
    .optional(),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time such as 08:00')
    .optional(),
});

export function createBusinessIntelligenceRoutes({ env, briefing, inventory }) {
  const router = Router();
  const refreshLimit = rateLimit({
    windowMs: 60_000,
    limit: 6,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `insight:${req.user?._id ?? 'anonymous'}`,
    skip: () => env.isTest,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many refreshes. Wait a minute and try again.')),
  });

  router.get('/business-ai/briefing', async (req, res) => {
    res.json(await briefing.get(req.user, { trigger: 'visit' }));
  });
  router.post('/business-ai/briefing/refresh', refreshLimit, async (req, res) => {
    res.json(await briefing.get(req.user, { refresh: true, trigger: 'refresh' }));
  });

  router.get('/business-ai/briefing/delivery', async (req, res) => {
    const [settings, recipients, history] = await Promise.all([
      getBriefingSettings(),
      recipientOptions(),
      recentDeliveries(),
    ]);
    res.json({ settings, recipients, history });
  });
  router.put(
    '/business-ai/briefing/delivery',
    validate({ body: settingsBody }),
    async (req, res) => {
      res.json({ settings: await updateBriefingSettings(req.user, req.body) });
    },
  );

  router.get(
    '/business-ai/inventory-insights',
    validate({ query: periodQuery }),
    async (req, res) => {
      res.json(
        await inventory.get(req.user, { preset: req.validated.query.period, trigger: 'visit' }),
      );
    },
  );
  router.post(
    '/business-ai/inventory-insights/refresh',
    refreshLimit,
    validate({ body: periodQuery }),
    async (req, res) => {
      res.json(
        await inventory.get(req.user, {
          preset: req.body.period,
          refresh: true,
          trigger: 'refresh',
        }),
      );
    },
  );

  return router;
}
