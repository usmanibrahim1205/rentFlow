import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { AiRequestLog } from './ai.models.js';
import { createMockAiProvider } from './mockProvider.js';
import { createDisabledAiProvider, createGeminiProvider } from './providers.js';
import { op } from '../../utils/query.js';

/** The AI provider selected by configuration (env.js validates the combination). */
export function createAiProvider(env, { fetchImpl } = {}) {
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
    res.json({ conversation: conversationView(conversation), messages: messages.map(messageView) });
  });

  router.delete('/ai/conversations/:id', validate({ params: idParams }), async (req, res) => {
    await assistant.remove(req.user, req.validated.params.id);
    res.status(204).end();
  });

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
      });
    },
  );

  return router;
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
