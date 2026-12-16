import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { ApiError } from '../../utils/ApiError.js';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { AiRequestLog } from './ai.models.js';
import { createMockAiProvider } from './mockProvider.js';
import { createDisabledAiProvider, createGeminiProvider } from './providers.js';
import { createConfiguredAiProvider } from './aiConfig/configuredProvider.js';
import { op } from '../../utils/query.js';
import { proposalView, submissionView } from './proposals.js';
import { actionView } from './rentalActions.js';
import { planView } from './eventPlanner/eventPlans.js';

/**
 * The AI provider selected by configuration (env.js validates the combination).
 * With an AI configuration `store` (the running app), Gemini's key and model
 * follow System Settings → AI configuration first and the environment second;
 * the deterministic mock (development/tests) is never replaced.
 */
export function createAiProvider(env, { fetchImpl, store } = {}) {
  if (store && !(env.AI_PROVIDER === 'mock' && !env.isProduction)) {
    return createConfiguredAiProvider({ env, store, fetchImpl });
  }
  if (env.AI_PROVIDER === 'gemini') {
    return createGeminiProvider({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL,
      baseUrl: env.GEMINI_API_BASE_URL,
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: env.AI_PROVIDER_MAX_RETRIES,
      ...(fetchImpl && { fetchImpl }),
    });
  }
  if (env.AI_PROVIDER === 'mock' && !env.isProduction) return createMockAiProvider();
  return createDisabledAiProvider();
}

// ---- schemas -----------------------------------------------------------------------------

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(80);
const isoDate = z.iso.datetime({ offset: true });
const idParams = z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id') });

/** Page context the frontend may attach. Validated; passed to the model as data. */
export const contextSchema = z
  .strictObject({
    intent: z
      .enum([
        'concierge',
        'package',
        'missing_essentials',
        'compare',
        'alternatives',
        'rental',
        'support',
        'book',
        'event',
      ])
      .optional(),
    equipment: z.array(slug).max(4).optional(),
    quantity: z.number().int().min(1).max(20).optional(),
    reference: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^RF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/)
      .optional(),
    selection: z
      .strictObject({
        items: z
          .array(z.strictObject({ equipment: slug, quantity: z.number().int().min(1).max(50) }))
          .max(10)
          .default([]),
        startAt: isoDate.optional(),
        endAt: isoDate.optional(),
      })
      .optional(),
  })
  .optional();

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// ---- serializers ------------------------------------------------------------------------------

const id = (v) => (v ? String(v) : null);

export function conversationView(c) {
  return {
    id: id(c._id),
    title: c.title,
    messageCount: c.messageCount,
    lastMessageAt: c.lastMessageAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export function messageView(m) {
  return {
    id: id(m._id),
    role: m.role,
    text: m.text,
    ...(m.role === 'assistant' && {
      structured: m.structured,
      source: m.source, // gemini (real model) | mock (deterministic test output)
      model: m.model,
      status: m.status,
      toolsUsed: [...new Set((m.toolCalls ?? []).map((t) => t.name))],
    }),
    createdAt: m.createdAt,
  };
}

// ---- customer ---------------------------------------------------------------------------------

export function createCustomerAiRoutes({ env, assistant }) {
  const router = Router();
  const messageSchema = z.strictObject({
    text: z
      .string()
      .trim()
      .min(1, 'Type a message')
      .max(
        env.AI_MAX_MESSAGE_CHARS,
        `Messages can be at most ${env.AI_MAX_MESSAGE_CHARS} characters`,
      ),
    context: contextSchema,
  });

  router.get('/ai/status', (req, res) => {
    const s = assistant.status();
    res.json({
      status: {
        enabled: s.enabled,
        source: s.source,
        isRealAi: s.isRealAi,
        model: s.enabled ? s.model : null,
        maxMessageChars: env.AI_MAX_MESSAGE_CHARS,
        // Chatwoot: a person can take over this chat ("Talk to a person").
        liveSupport: Boolean(env.CHATWOOT_ENABLED),
      },
    });
  });

  router.post(
    '/ai/conversations',
    validate({ body: z.strictObject({ title: z.string().trim().max(120).optional() }) }),
    async (req, res) => {
      const conversation = await assistant.create(req.user, req.body);
      res.status(201).json({ conversation: conversationView(conversation) });
    },
  );

  router.get('/ai/conversations', validate({ query: listQuery }), async (req, res) => {
    const { items, pagination } = await assistant.list(req.user, req.validated.query);
    res.json({ items: items.map(conversationView), pagination });
  });

  router.get('/ai/conversations/:id', validate({ params: idParams }), async (req, res) => {
    const { conversation, messages } = await assistant.history(req.user, req.validated.params.id);
    res.json({
      conversation: conversationView(conversation),
      messages: messages.map(messageView),
      handoff: handoffView(await assistant.handoffState(conversation)),
    });
  });

  router.delete('/ai/conversations/:id', validate({ params: idParams }), async (req, res) => {
    await assistant.remove(req.user, req.validated.params.id);
    res.status(204).end();
  });

  // ---- rental proposals: the customer's explicit confirmation (never a model tool) ----

  const proposalLine = (key) =>
    z.strictObject({
      [key]: slug,
      quantity: z
        .number()
        .int()
        .min(1)
        .max(key === 'package' ? 10 : 20),
    });
  const reviseSchema = z
    .strictObject({
      startAt: isoDate.transform((v) => new Date(v)).optional(),
      endAt: isoDate.transform((v) => new Date(v)).optional(),
      items: z.array(proposalLine('equipment')).max(8).optional(),
      packages: z.array(proposalLine('package')).max(4).optional(),
      // Batch AI-1: edit the selection from the card (re-quoted in full by the server).
      add: z
        .array(
          z.strictObject({
            kind: z.enum(['equipment', 'package']),
            slug,
            quantity: z.number().int().min(1).max(20),
          }),
        )
        .max(4)
        .optional(),
      remove: z
        .array(z.strictObject({ kind: z.enum(['equipment', 'package']), slug }))
        .max(12)
        .optional(),
      replace: z
        .strictObject({
          from: z.strictObject({ kind: z.enum(['equipment', 'package']), slug }),
          to: slug,
          quantity: z.number().int().min(1).max(20).optional(),
        })
        .optional(),
    })
    .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

  router.get('/ai/proposals/:id', validate({ params: idParams }), async (req, res) => {
    const doc = await assistant.proposals.get(req.user, req.validated.params.id);
    res.json({ proposal: proposalView(doc) });
  });

  router.post(
    '/ai/proposals/:id/confirm',
    validate({
      params: idParams,
      body: z.strictObject({
        quoteVersion: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid quotation'),
      }),
    }),
    async (req, res) => {
      const { proposal, reservation, replayed } = await assistant.proposals.confirm(
        req.user, // the session customer — the only identity used
        req.validated.params.id,
        req.body,
      );
      res.status(replayed ? 200 : 201).json({ ...submissionView(proposal, reservation), replayed });
    },
  );

  router.post(
    '/ai/proposals/:id/revise',
    validate({ params: idParams, body: reviseSchema }),
    async (req, res) => {
      const doc = await assistant.proposals.revise(req.user, req.validated.params.id, req.body);
      res.status(201).json({ proposal: proposalView(doc) });
    },
  );

  router.post('/ai/proposals/:id/cancel', validate({ params: idParams }), async (req, res) => {
    const doc = await assistant.proposals.cancel(req.user, req.validated.params.id);
    res.json({ proposal: proposalView(doc) });
  });

  // ---- Batch AI-1: rental actions — executed ONLY by the customer's click ----------------
  const actionLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `ai-action:${req.user?._id ?? 'anonymous'}`,
    skip: () => env.isTest,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many actions. Wait a moment and try again.')),
  });

  router.get('/ai/actions/:id', validate({ params: idParams }), async (req, res) => {
    const doc = await assistant.rentalActions.get(req.user, req.validated.params.id);
    res.json({ action: actionView(doc) });
  });

  router.post(
    '/ai/actions/:id/confirm',
    actionLimiter,
    validate({
      params: idParams,
      body: z.strictObject({ version: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid action') }),
    }),
    async (req, res) => {
      const { action, replayed } = await assistant.rentalActions.confirm(
        req.user, // the session customer — the only identity used
        req.validated.params.id,
        req.body,
      );
      res.status(replayed ? 200 : 201).json({ action: actionView(action), replayed });
    },
  );

  router.post('/ai/actions/:id/dismiss', validate({ params: idParams }), async (req, res) => {
    const doc = await assistant.rentalActions.dismiss(req.user, req.validated.params.id);
    res.json({ action: actionView(doc) });
  });

  // ---- event plans (Batch D): estimates the customer customizes and submits ----------
  // Each change re-quotes (and may look up alternatives): bounded per customer.
  const planLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `ai-plan:${req.user?._id ?? 'anonymous'}`,
    skip: () => env.isTest,
    handler: (req, res, next) =>
      next(
        new ApiError(429, 'RATE_LIMITED', 'Too many plan changes. Wait a moment and try again.'),
      ),
  });
  const planVersion = z.string().regex(/^[a-f0-9]{64}$/, 'Invalid plan version');
  const planRef = z.strictObject({ kind: z.enum(['equipment', 'package']), slug });
  const reviseEventPlanSchema = z
    .strictObject({
      planVersion,
      startAt: isoDate.transform((v) => new Date(v)).optional(),
      endAt: isoDate.transform((v) => new Date(v)).optional(),
      budget: z
        .strictObject({
          amount: z.number().int().min(100).max(100_000_000),
          basis: z.enum(['rental', 'upfront', 'unclear']),
        })
        .nullable()
        .optional(),
      quantities: z
        .array(planRef.extend({ quantity: z.number().int().min(1).max(20) }))
        .max(12)
        .optional(),
      remove: z.array(planRef).max(12).optional(),
      roles: z
        .array(planRef.extend({ role: z.enum(['essential', 'optional']) }))
        .max(12)
        .optional(),
      replace: z.strictObject({ from: planRef, to: slug }).optional(),
      refresh: z.literal(true).optional(),
    })
    .refine((v) => Object.keys(v).length > 1, 'Nothing to change')
    .refine((v) => Boolean(v.startAt) === Boolean(v.endAt) || (!v.startAt && !v.endAt), {
      message: 'Give both startAt and endAt',
      path: ['endAt'],
    });

  router.get('/ai/event-plans/:id', validate({ params: idParams }), async (req, res) => {
    const { doc, proposal } = await assistant.eventPlans.get(req.user, req.validated.params.id);
    res.json({ plan: planView(doc, new Date(), proposal) });
  });

  router.post(
    '/ai/event-plans/:id/revise',
    planLimiter,
    validate({ params: idParams, body: reviseEventPlanSchema }),
    async (req, res) => {
      const doc = await assistant.eventPlans.revise(req.user, req.validated.params.id, req.body);
      res.status(201).json({ plan: planView(doc) });
    },
  );

  // Turns the plan into a rental-request PROPOSAL (nothing is reserved): the customer
  // still confirms it on the proposal card (POST /ai/proposals/:id/confirm).
  router.post(
    '/ai/event-plans/:id/propose',
    planLimiter,
    validate({ params: idParams, body: z.strictObject({ planVersion }) }),
    async (req, res) => {
      const { plan, proposal, replayed } = await assistant.eventPlans.propose(
        req.user, // the session customer — the only identity used
        req.validated.params.id,
        req.body,
      );
      res.status(replayed ? 200 : 201).json({
        plan: planView(plan, new Date(), proposal),
        proposal: proposalView(proposal),
        replayed,
      });
    },
  );

  router.post(
    '/ai/conversations/:id/messages',
    validate({ params: idParams, body: messageSchema }),
    async (req, res) => {
      // An abandoned request (the customer closed the page) cancels the provider call.
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const { conversation, messages } = await assistant.sendMessage(
        req.user,
        req.validated.params.id,
        req.body,
        { signal: controller.signal },
      );
      res.json({
        conversation: conversationView(conversation),
        messages: messages.map(messageView),
        handoff: handoffView(await assistant.handoffState(conversation)),
      });
    },
  );

  // Chatwoot: "Talk to a person" — hands this conversation to the support team.
  const handoffLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `ai-handoff:${req.user?._id ?? 'anonymous'}`,
    skip: () => env.isTest,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many requests. Wait a moment and try again.')),
  });
  router.post(
    '/ai/conversations/:id/handoff',
    handoffLimiter,
    validate({
      params: idParams,
      body: z.strictObject({ language: z.enum(['en', 'ur', 'roman_ur']).optional() }),
    }),
    async (req, res) => {
      const { conversation, messages } = await assistant.requestHuman(
        req.user,
        req.validated.params.id,
        req.body,
      );
      res.json({
        conversation: conversationView(conversation),
        messages: messages.map(messageView),
        handoff: handoffView(await assistant.handoffState(conversation)),
      });
    },
  );

  return router;
}

/** What the customer may know about a handoff (no staff identity, no internal reason). */
export function handoffView(state) {
  return {
    available: Boolean(state?.available),
    active: Boolean(state?.active),
    until: state?.active ? state.until : null,
    humanActive: Boolean(state?.humanActive),
  };
}

// ---- vendor (configuration + aggregates only; never conversation content) ----------------------

export function createVendorAiRoutes({ env, assistant }) {
  const router = Router();

  router.get('/ai/status', (req, res) => {
    const s = assistant.status();
    res.json({
      status: {
        ...s,
        limits: {
          maxMessageChars: env.AI_MAX_MESSAGE_CHARS,
          maxToolCallsPerRequest: env.AI_MAX_TOOL_CALLS,
          maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
          requestTimeoutMs: env.AI_REQUEST_TIMEOUT_MS,
          providerRetries: env.AI_PROVIDER_MAX_RETRIES,
          contextMessages: env.AI_CONTEXT_MESSAGES,
          perUserPerMinute: env.AI_USER_REQUESTS_PER_MINUTE,
          perUserPerDay: env.AI_USER_REQUESTS_PER_DAY,
        },
      },
    });
  });

  router.get('/ai/usage', async (req, res) => {
    const now = Date.now();
    const windows = { last24h: 24 * 60 * 60_000, last7d: 7 * 24 * 60 * 60_000 };
    const usage = {};
    for (const [name, ms] of Object.entries(windows)) {
      const [row] = await AiRequestLog.aggregate([
        { $match: { createdAt: op({ $gte: new Date(now - ms) }) } },
        {
          $group: {
            _id: null,
            requests: { $sum: 1 },
            failures: { $sum: { $cond: ['$ok', 0, 1] } },
            customers: { $addToSet: '$user' },
            toolCalls: { $sum: '$toolCalls' },
            providerCalls: { $sum: '$providerCalls' },
            inputTokens: { $sum: { $ifNull: ['$inputTokens', 0] } },
            outputTokens: { $sum: { $ifNull: ['$outputTokens', 0] } },
            avgDurationMs: { $avg: '$durationMs' },
          },
        },
      ]);
      const errors = await AiRequestLog.aggregate([
        { $match: { createdAt: op({ $gte: new Date(now - ms) }), ok: false } },
        { $group: { _id: '$errorCode', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
      ]);
      usage[name] = {
        requests: row?.requests ?? 0,
        failures: row?.failures ?? 0,
        distinctCustomers: row?.customers?.length ?? 0,
        toolCalls: row?.toolCalls ?? 0,
        providerCalls: row?.providerCalls ?? 0,
        inputTokens: row?.inputTokens ?? 0,
        outputTokens: row?.outputTokens ?? 0,
        avgDurationMs: Math.round(row?.avgDurationMs ?? 0),
        errors: errors.map((e) => ({ code: e._id ?? 'UNKNOWN', count: e.count })),
        // Phase 8: per feature (customer assistant, inspection, maintenance, insights, questions).
        byFeature: await AiRequestLog.aggregate([
          { $match: { createdAt: op({ $gte: new Date(now - ms) }) } },
          {
            $group: {
              _id: { $ifNull: ['$feature', 'customer_assistant'] },
              requests: { $sum: 1 },
              failures: { $sum: { $cond: ['$ok', 0, 1] } },
              providerCalls: { $sum: '$providerCalls' },
              httpAttempts: { $sum: '$httpAttempts' },
              images: { $sum: '$images' },
              inputTokens: { $sum: { $ifNull: ['$inputTokens', 0] } },
              outputTokens: { $sum: { $ifNull: ['$outputTokens', 0] } },
            },
          },
          { $sort: { _id: 1 } },
        ]).then((rows) => rows.map(({ _id, ...rest }) => ({ feature: _id, ...rest }))),
      };
    }
    res.json({
      usage,
      note: 'Token counts are as reported by the provider (none for the mock provider). No cost estimate is shown because prices are not verified here.',
    });
  });

  return router;
}
