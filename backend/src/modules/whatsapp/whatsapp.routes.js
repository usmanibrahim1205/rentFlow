import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';

/**
 * Batch E — Flo WhatsApp Assistant HTTP surface.
 *
 * n8n (mounted inside /integrations/n8n, after source allowlist, failed-auth limiter,
 * Bearer + v2 signature + single-use nonce, per-credential limit; scope `conversation`):
 *   POST /whatsapp/inbound               hand over one WAHA webhook delivery (raw body + HMAC)
 *   POST /whatsapp/inbound/:id/process   process it (idempotent)
 *   POST /whatsapp/process-pending       recovery sweep (bounded)
 *
 * Customer (session + CSRF, customer portal):
 *   GET    /whatsapp                     link status
 *   POST   /whatsapp/link                new linking code
 *   POST   /whatsapp/link/:id/confirm    confirm the chat that sent the code
 *   POST   /whatsapp/link/:id/reject     "this is not my number" / cancel
 *   DELETE /whatsapp/link                disconnect
 */

const idParams = z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/, 'Invalid id') });

// A WAHA message event is a few kB; 96 kB of base64 (~72 kB raw) is generous and bounded.
const inboundSchema = z.strictObject({
  event: z
    .string()
    .min(4)
    .max(96_000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Must be base64'),
  hmac: z
    .string()
    .regex(/^[a-fA-F0-9]{128}$/, 'Must be a hex HMAC-SHA512')
    .optional(),
  hmacAlgorithm: z.enum(['sha512']).optional(),
});
const pendingSchema = z.strictObject({ limit: z.number().int().min(1).max(25).default(10) });

export function createWhatsappIntegrationRoutes({ env, whatsapp, requireAccess }) {
  const router = Router();
  if (!env.FLO_WHATSAPP_ENABLED || !whatsapp) {
    router.use('/whatsapp', (req, res, next) =>
      next(ApiError.notFound('The WhatsApp assistant is not enabled')),
    );
    return router;
  }
  const scope = requireAccess('conversation', { v2: true });
  // Flood protection in addition to the per-credential limit (all senders together).
  const inboundLimiter = rateLimit({
    windowMs: 60_000,
    limit: 240,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `wa-inbound:${req.integration?.credential ?? 'none'}`,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many inbound WhatsApp deliveries')),
  });

  router.post(
    '/whatsapp/inbound',
    scope,
    inboundLimiter,
    validate({ body: inboundSchema }),
    async (req, res) => {
      res.json(await whatsapp.acceptInbound(req.body));
    },
  );

  router.post(
    '/whatsapp/inbound/:id/process',
    scope,
    validate({ params: idParams }),
    async (req, res) => {
      res.json(await whatsapp.processInbound(req.validated.params.id));
    },
  );

  router.post(
    '/whatsapp/process-pending',
    scope,
    validate({ body: pendingSchema }),
    async (req, res) => {
      res.json(await whatsapp.processPending({ limit: req.body.limit }));
    },
  );

  return router;
}

export function createCustomerWhatsappRoutes({ env, whatsapp }) {
  const router = Router();
  const linking = whatsapp?.linking;
  const limiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `wa-link:${req.user?._id ?? 'anonymous'}`,
    skip: () => env.isTest,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many requests. Wait a moment and try again.')),
  });
  const unavailable = () =>
    new ApiError(503, 'WHATSAPP_ASSISTANT_DISABLED', 'The WhatsApp assistant is not enabled');

  router.get('/whatsapp', async (req, res) => {
    if (!linking) {
      return res.json({ whatsapp: { enabled: false, eligible: false, link: null, pending: null } });
    }
    res.json({ whatsapp: await linking.status(req.user) });
  });

  router.post('/whatsapp/link', limiter, async (req, res) => {
    if (!linking) throw unavailable();
    const challenge = await linking.issue(req.user);
    res.status(201).json({ challenge, whatsapp: await linking.status(req.user) });
  });

  router.post(
    '/whatsapp/link/:id/confirm',
    limiter,
    validate({ params: idParams }),
    async (req, res) => {
      if (!linking) throw unavailable();
      res.json({ whatsapp: await linking.confirm(req.user, req.validated.params.id) });
    },
  );

  router.post(
    '/whatsapp/link/:id/reject',
    limiter,
    validate({ params: idParams }),
    async (req, res) => {
      if (!linking) throw unavailable();
      res.json({ whatsapp: await linking.reject(req.user, req.validated.params.id) });
    },
  );

  router.delete('/whatsapp/link', limiter, async (req, res) => {
    if (!linking) throw unavailable();
    res.json({ whatsapp: await linking.revoke(req.user) });
  });

  return router;
}
