import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { vendorActionView } from './actions/service.js';
import { pageContextSchema } from './pageContext.js';

/**
 * Batch AI-2 — Flo for Business API, mounted inside the vendor router (`/api/v1/vendor`), so
 * every route already requires a signed-in user with the vendor role and every write carries
 * a CSRF token. Conversations are scoped to the signed-in staff member in the service.
 *
 *   GET    /business-ai/status
 *   GET    /business-ai/conversations?q=&page=&limit=
 *   POST   /business-ai/conversations
 *   GET    /business-ai/conversations/:id
 *   DELETE /business-ai/conversations/:id
 *   POST   /business-ai/conversations/:id/messages
 *   GET    /business-ai/actions/:id                 (Batch AI-3, own proposals only)
 *   POST   /business-ai/actions/:id/confirm {version} — the ONLY way an action executes
 *   POST   /business-ai/actions/:id/dismiss
 *   POST   /business-ai/actions/:id/refresh         — "prepare again" with current records
 */

const idParams = z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id') });
const listQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(30),
  q: z.string().trim().max(80).optional(),
});

const id = (v) => (v ? String(v) : null);

export function businessConversationView(c) {
  return {
    id: id(c._id),
    title: c.title,
    messageCount: c.messageCount,
    lastMessageAt: c.lastMessageAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export function businessMessageView(m) {
  return {
    id: id(m._id),
    role: m.role,
    text: m.text,
    ...(m.role === 'assistant' && {
      structured: m.structured ?? null,
      status: m.status,
      toolsUsed: [
        ...new Set((m.toolCalls ?? []).filter((t) => t.name !== 'respond').map((t) => t.name)),
      ],
    }),
    createdAt: m.createdAt,
  };
}

export function createBusinessAiRoutes({ env, service }) {
  const router = Router();
  const messageSchema = z.strictObject({
    pageContext: pageContextSchema.optional(),
    text: z
      .string()
      .trim()
      .min(1, 'Type a message')
      .max(
        env.AI_MAX_MESSAGE_CHARS,
        `Messages can be at most ${env.AI_MAX_MESSAGE_CHARS} characters`,
      ),
  });

  router.get('/business-ai/status', (req, res) => {
    res.json({ status: service.status() });
  });

  router.get('/business-ai/conversations', validate({ query: listQuery }), async (req, res) => {
    const { items, pagination } = await service.list(req.user, req.validated.query);
    res.json({ items: items.map(businessConversationView), pagination });
  });

  router.post(
    '/business-ai/conversations',
    validate({ body: z.strictObject({ title: z.string().trim().max(120).optional() }) }),
    async (req, res) => {
      const conversation = await service.create(req.user, req.body);
      res.status(201).json({ conversation: businessConversationView(conversation) });
    },
  );

  router.get('/business-ai/conversations/:id', validate({ params: idParams }), async (req, res) => {
    const { conversation, messages } = await service.history(req.user, req.validated.params.id);
    res.json({
      conversation: businessConversationView(conversation),
      messages: messages.map(businessMessageView),
    });
  });

  router.delete(
    '/business-ai/conversations/:id',
    validate({ params: idParams }),
    async (req, res) => {
      await service.remove(req.user, req.validated.params.id);
      res.status(204).end();
    },
  );

  router.post(
    '/business-ai/conversations/:id/messages',
    validate({ params: idParams, body: messageSchema }),
    async (req, res) => {
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const { conversation, messages } = await service.sendMessage(
        req.user,
        req.validated.params.id,
        req.validated.body,
        {
          signal: controller.signal,
          auth: req.auth,
        },
      );
      res.json({
        conversation: businessConversationView(conversation),
        messages: messages.map(businessMessageView),
      });
    },
  );

  // ---- Batch AI-3: vendor actions — executed ONLY by the staff member's click ---------------
  const actions = service.actions;
  const actionLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `vendor-action:${req.user?._id ?? 'anonymous'}`,
    skip: () => env.isTest,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many actions. Wait a moment and try again.')),
  });

  router.get('/business-ai/actions/:id', validate({ params: idParams }), async (req, res) => {
    const doc = await actions.get(req.user, req.validated.params.id);
    res.json({ action: vendorActionView(doc) });
  });

  router.post(
    '/business-ai/actions/:id/confirm',
    actionLimiter,
    validate({
      params: idParams,
      body: z.strictObject({ version: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid action') }),
    }),
    async (req, res) => {
      const { action, replayed } = await actions.confirm(
        req.user, // the session staff member — the only identity used
        req.auth,
        req.validated.params.id,
        req.body,
      );
      res.status(replayed ? 200 : 201).json({ action: vendorActionView(action), replayed });
    },
  );

  router.post(
    '/business-ai/actions/:id/dismiss',
    validate({ params: idParams }),
    async (req, res) => {
      const doc = await actions.dismiss(req.user, req.validated.params.id);
      res.json({ action: vendorActionView(doc) });
    },
  );

  router.post(
    '/business-ai/actions/:id/refresh',
    actionLimiter,
    validate({ params: idParams }),
    async (req, res) => {
      const { action } = await actions.refresh(req.user, req.auth, req.validated.params.id);
      res.status(201).json({ action });
    },
  );

  return router;
}
