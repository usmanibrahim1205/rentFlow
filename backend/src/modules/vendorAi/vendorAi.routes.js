import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { createDisabledAiProvider, createGeminiProvider } from '../ai/providers.js';
import { providerFailure } from '../ai/assistant.service.js';
import { AiProviderError } from '../ai/providers.js';
import {
  demandAnalytics,
  financialAnalytics,
  overviewAnalytics,
  rentalAnalytics,
  utilizationAnalytics,
} from '../analytics/analytics.service.js';
import { periodQuery } from '../analytics/period.js';
import {
  DEFAULT_THRESHOLDS,
  getThresholds,
  intelligenceOverview,
  unitIntelligence,
  updateThresholds,
  CLASSIFICATIONS,
} from '../maintenanceIntelligence/intelligence.service.js';
import { createVendorAnalysisService, periodOrThrow, vendorAnalysisView } from './analysis.js';
import {
  analysisRequestSchema,
  analysisView,
  createInspectionAssistant,
  reviewSchema,
} from './inspection.js';
import { createMockVendorAiProvider } from './vendorMock.js';
import { createConfiguredAiProvider } from '../ai/aiConfig/configuredProvider.js';

/**
 * Vendor AI providers: text analysis and (optionally a different model for)
 * image analysis. Same configuration as the customer assistant; nothing
 * switches models or providers silently.
 */
export function createVendorAiProviders(env, { fetchImpl, store } = {}) {
  // With the AI configuration store, the key and model follow System Settings
  // first and the environment second (see ai/aiConfig). Mock stays mock.
  if (store && !(env.AI_PROVIDER === 'mock' && !env.isProduction)) {
    return {
      text: createConfiguredAiProvider({ env, store, fetchImpl }),
      image: createConfiguredAiProvider({
        env,
        store,
        fetchImpl,
        modelFor: (config) => env.GEMINI_INSPECTION_MODEL ?? config.model,
      }),
    };
  }
  if (env.AI_PROVIDER === 'gemini') {
    const make = (model) =>
      createGeminiProvider({
        apiKey: env.GEMINI_API_KEY,
        model,
        baseUrl: env.GEMINI_API_BASE_URL,
        timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
        maxRetries: env.AI_PROVIDER_MAX_RETRIES,
        ...(fetchImpl && { fetchImpl }),
      });
    return {
      text: make(env.GEMINI_MODEL),
      image: make(env.GEMINI_INSPECTION_MODEL ?? env.GEMINI_MODEL),
    };
  }
  if (env.AI_PROVIDER === 'mock' && !env.isProduction) {
    const mock = createMockVendorAiProvider();
    return { text: mock, image: mock };
  }
  const off = createDisabledAiProvider();
  return { text: off, image: off };
}

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');
const unitParams = z.object({ id: objectId, unitId: objectId });

/** Wraps AI calls: provider errors become standard retryable API errors. */
const ai = (handler) => async (req, res, next) => {
  try {
    await handler(req, res);
  } catch (error) {
    next(error instanceof AiProviderError ? providerFailure(error) : error);
  }
};

const abortOnClose = (res) => {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
};

const idempotencyKey = (req) => {
  const value = req.get('Idempotency-Key');
  return value && /^[\w-]{8,100}$/.test(value) ? value : null;
};

export function createVendorAiRoutes({ env, providers, evidenceStorage }) {
  const router = Router();
  const inspection = createInspectionAssistant({
    env,
    provider: providers.image,
    storage: evidenceStorage,
  });
  const analysis = createVendorAnalysisService({ env, provider: providers.text });

  // ---- AI inspection assistance ---------------------------------------------------------

  router.post(
    '/reservations/:id/units/:unitId/ai-analyses',
    validate({ params: unitParams, body: analysisRequestSchema }),
    ai(async (req, res) => {
      const { id, unitId } = req.validated.params;
      const { analysis: doc, replayed } = await inspection.analyse(req.user, id, unitId, req.body, {
        idempotencyKey: idempotencyKey(req),
        signal: abortOnClose(res),
      });
      const { currentVersion } = await inspection.get(doc._id);
      res
        .status(replayed ? 200 : 201)
        .json({ analysis: analysisView(doc, currentVersion), replayed });
    }),
  );

  router.get(
    '/reservations/:id/units/:unitId/ai-analyses',
    validate({ params: unitParams }),
    async (req, res) => {
      const { id, unitId } = req.validated.params;
      const { items, currentVersion } = await inspection.list(id, unitId);
      res.json({ items: items.map((a) => analysisView(a, currentVersion)) });
    },
  );

  router.get(
    '/ai/inspection-analyses/:id',
    validate({ params: z.object({ id: objectId }) }),
    async (req, res) => {
      const { analysis: doc, currentVersion } = await inspection.get(req.validated.params.id);
      res.json({ analysis: analysisView(doc, currentVersion) });
    },
  );

  router.post(
    '/ai/inspection-analyses/:id/review',
    validate({ params: z.object({ id: objectId }), body: reviewSchema }),
    async (req, res) => {
      const { analysis: doc, currentVersion } = await inspection.review(
        req.user,
        req.validated.params.id,
        req.body,
      );
      res.json({ analysis: analysisView(doc, currentVersion) });
    },
  );

  // ---- maintenance intelligence -----------------------------------------------------------

  const overviewQuery = z.object({
    classification: z.enum(CLASSIFICATIONS).optional(),
    equipment: objectId.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  });
  router.get('/maintenance/intelligence', validate({ query: overviewQuery }), async (req, res) => {
    res.json(await intelligenceOverview(req.validated.query));
  });

  const thresholdsBody = z.strictObject({
    version: z.number().int().min(0),
    ...Object.fromEntries(
      Object.keys(DEFAULT_THRESHOLDS).map((k) => [
        k,
        z.number().int().min(1).max(100_000).optional(),
      ]),
    ),
  });
  router.get('/maintenance/intelligence/settings', async (req, res) => {
    res.json({ thresholds: await getThresholds() });
  });
  router.put(
    '/maintenance/intelligence/settings',
    validate({ body: thresholdsBody }),
    async (req, res) => {
      res.json({ thresholds: await updateThresholds(req.user, req.body) });
    },
  );

  router.get(
    '/maintenance/intelligence/:unitId',
    validate({ params: z.object({ unitId: objectId }) }),
    async (req, res) => {
      const { thresholds, view } = await unitIntelligence(req.validated.params.unitId);
      const history = await analysis.listMaintenance(req.validated.params.unitId);
      res.json({ thresholds, unit: view, analyses: history.map(vendorAnalysisView) });
    },
  );

  router.post(
    '/maintenance/intelligence/:unitId/analyse',
    validate({ params: z.object({ unitId: objectId }), body: z.strictObject({}) }),
    ai(async (req, res) => {
      const doc = await analysis.analyseMaintenance(req.user, [req.validated.params.unitId], {
        signal: abortOnClose(res),
      });
      res.status(201).json({ analysis: vendorAnalysisView(doc) });
    }),
  );

  router.post(
    '/maintenance/intelligence/analyse',
    validate({ body: z.strictObject({ units: z.array(objectId).min(1).max(10) }) }),
    ai(async (req, res) => {
      const doc = await analysis.analyseMaintenance(req.user, [...new Set(req.body.units)], {
        signal: abortOnClose(res),
      });
      res.status(201).json({ analysis: vendorAnalysisView(doc) });
    }),
  );

  // ---- deterministic analytics ----------------------------------------------------------------

  const period = (req) => periodOrThrow(req.validated.query);
  router.get('/analytics/overview', validate({ query: periodQuery }), async (req, res) => {
    res.json(await overviewAnalytics(period(req), { category: req.validated.query.category }));
  });
  router.get('/analytics/financial', validate({ query: periodQuery }), async (req, res) => {
    const p = period(req);
    res.json({
      period: { from: p.from, to: p.to, previous: { from: p.previous.from, to: p.previous.to } },
      ...(await financialAnalytics(p)),
    });
  });
  router.get('/analytics/rentals', validate({ query: periodQuery }), async (req, res) => {
    const p = period(req);
    res.json({ period: { from: p.from, to: p.to }, ...(await rentalAnalytics(p)) });
  });
  router.get('/analytics/utilization', validate({ query: periodQuery }), async (req, res) => {
    const p = period(req);
    res.json({
      period: { from: p.from, to: p.to },
      ...(await utilizationAnalytics(p, { category: req.validated.query.category })),
    });
  });
  router.get('/analytics/demand', validate({ query: periodQuery }), async (req, res) => {
    const p = period(req);
    res.json({ period: { from: p.from, to: p.to }, ...(await demandAnalytics(p)) });
  });

  // ---- AI business insights and questions ------------------------------------------------------

  const insightsBody = z.strictObject({
    preset: z.enum(['7d', '30d', '90d', 'month', 'custom']).default('30d'),
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  });
  router.post(
    '/analytics/insights',
    validate({ body: insightsBody }),
    ai(async (req, res) => {
      const doc = await analysis.generateInsights(req.user, req.body, {
        signal: abortOnClose(res),
      });
      res.status(201).json({ insight: vendorAnalysisView({ ...doc.toObject(), outdated: false }) });
    }),
  );
  router.get('/analytics/insights', async (req, res) => {
    const items = await analysis.listInsights(10);
    res.json({ items: items.map(vendorAnalysisView) });
  });
  router.post(
    '/analytics/questions',
    validate({
      body: insightsBody.extend({
        question: z
          .string()
          .trim()
          .min(3)
          .max(env.AI_MAX_MESSAGE_CHARS > 500 ? 500 : env.AI_MAX_MESSAGE_CHARS),
      }),
    }),
    ai(async (req, res) => {
      const doc = await analysis.askQuestion(req.user, req.body, { signal: abortOnClose(res) });
      res.status(201).json({ answer: vendorAnalysisView(doc) });
    }),
  );

  router.get('/ai/vendor-status', (req, res) => {
    const describe = (p) => ({
      ...p.describe(),
      isRealAi: p.kind === 'gemini',
      enabled: p.kind !== 'disabled',
    });
    res.json({
      text: describe(providers.text),
      image: describe(providers.image),
      limits: {
        imagePerMinute: env.AI_VENDOR_IMAGE_PER_MINUTE,
        imagePerDay: env.AI_VENDOR_IMAGE_PER_DAY,
        textPerMinute: env.AI_VENDOR_TEXT_PER_MINUTE,
        textPerDay: env.AI_VENDOR_TEXT_PER_DAY,
        maxImages: env.AI_MAX_IMAGES,
        maxImageBytes: env.AI_MAX_IMAGE_BYTES,
        maxPayloadBytes: env.AI_MAX_IMAGE_PAYLOAD_BYTES,
      },
    });
  });

  // Phase 6: the autopilot sweep runs persisted automatic analyses with it.
  router.inspection = inspection;
  return router;
}
