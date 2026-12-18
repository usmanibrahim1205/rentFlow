import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { Session } from '../auth/session.model.js';
import { MESSAGE_REPORT_REASONS, REPORT_NOTE_MAX } from '../moderation/report.model.js';
import { SHOP_KEY } from '../reviews/review.model.js';
import { User } from '../users/user.model.js';
import { customerChannel, shopChannel } from './hub.js';
import { CONTEXT_KINDS, MESSAGE_BODY_MAX } from './messaging.models.js';

// ---- schemas ----------------------------------------------------------------------------------

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const idParams = z.strictObject({ id: objectId });
const seq = z.coerce.number().int().min(0).max(1_000_000_000);
export const messageInput = z.strictObject({
  body: z
    .string({ error: 'Write a message' })
    .trim()
    .min(1, 'Write a message')
    .max(MESSAGE_BODY_MAX, `Keep messages under ${MESSAGE_BODY_MAX} characters`),
  clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid message id'),
});
const inquiryStartSchema = z.strictObject({
  context: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.enum(['equipment', 'package']),
      slug: z.string().trim().toLowerCase().min(1).max(80),
    }),
    z.strictObject({
      kind: z.literal('rental'),
      reference: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^RF-[A-Z0-9]{4,12}$/, 'Invalid rental reference'),
    }),
  ]),
  message: messageInput,
});
const customerStartSchema = z.union([
  inquiryStartSchema,
  z.strictObject({ context: z.strictObject({ kind: z.literal('support') }) }),
]);
const vendorStartSchema = z.strictObject({ reservation: objectId, message: messageInput });
const listQuery = z.object({
  unread: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  kind: z.enum(CONTEXT_KINDS).optional(),
  q: z.string().trim().max(80).optional(),
  before: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(30).default(20),
});
const historyQuery = z.object({
  before: seq.optional(),
  after: seq.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
const readSchema = z.strictObject({ upToSeq: z.number().int().min(0).max(1_000_000_000) });
export const messageReportSchema = z.strictObject({
  reason: z.enum(MESSAGE_REPORT_REASONS),
  note: z.string().trim().max(REPORT_NOTE_MAX).optional().default(''),
  message: objectId.optional(),
});

// ---- serializers ---------------------------------------------------------------------------------

export function conversationView(doc, role) {
  const mine = role === 'customer' ? 'customer' : 'vendor';
  const theirs = mine === 'customer' ? 'vendor' : 'customer';
  return {
    id: String(doc._id),
    context: {
      kind: doc.context.kind,
      label: doc.context.label,
      slug: doc.context.slug ?? null,
      reference: doc.context.reference ?? null,
      // Staff can open the rental record; customers use the reference.
      ...(role === 'vendor' && doc.context.kind === 'rental' && { id: String(doc.context.id) }),
    },
    ...(role === 'vendor' && { customer: { name: doc.customerName } }),
    status: doc.status,
    startedBy: doc.startedBy,
    lastMessageAt: doc.lastMessageAt,
    lastSenderRole: doc.lastSenderRole,
    preview: doc.lastPreview,
    lastSeq: doc.lastSeq,
    unread: doc[`${mine}Unread`] ?? 0,
    lastReadSeq: doc[`${mine}LastReadSeq`] ?? 0,
    otherLastReadSeq: doc[`${theirs}LastReadSeq`] ?? 0,
  };
}

export function messageView(message, role, { shopName, customerName, otherLastReadSeq = 0 }) {
  const mine = message.senderRole === (role === 'customer' ? 'customer' : 'vendor');
  const hidden = Boolean(message.hidden?.at);
  return {
    id: String(message._id),
    seq: message.seq,
    senderRole: message.senderRole,
    // Staff accounts are never identified to customers: the shop speaks as the shop.
    senderName: message.senderRole === 'vendor' ? shopName : customerName || 'Customer',
    mine,
    body: hidden ? null : message.body,
    hidden,
    createdAt: message.createdAt,
    ...(mine && { clientId: message.clientId, readByOther: message.seq <= otherLastReadSeq }),
  };
}

// ---- routes ------------------------------------------------------------------------------------------

function limiter(name, { windowMs, limit, skipInTests = false, env }, message) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${name}:${req.user?._id ?? 'anonymous'}`,
    skip: () => skipInTests && env.isTest,
    handler: (req, res, next) => next(new ApiError(429, 'RATE_LIMITED', message)),
  });
}

/**
 * Routes shared by both portals (`/api/v1/customer/...` and `/api/v1/vendor/...`). The portal
 * router has already authenticated the account and checked its role; the service scopes
 * every query to that account.
 */
export function createMessagingRoutes({ role, messaging, hub, env }) {
  const router = Router();
  const shopName = env.BUSINESS_NAME;
  const sendLimit = limiter(
    'msg-send',
    { windowMs: 60 * 1000, limit: env.MESSAGE_RATE_LIMIT_PER_MINUTE, env },
    'You are sending messages too quickly. Wait a moment and try again.',
  );
  const startLimit = limiter(
    'msg-start',
    { windowMs: 60 * 60 * 1000, limit: env.MESSAGE_NEW_CONVERSATIONS_PER_HOUR, env },
    'Too many new conversations. Try again later.',
  );
  const reportLimit = limiter(
    'msg-report',
    { windowMs: 60 * 60 * 1000, limit: 20, skipInTests: true, env },
    'Too many reports. Try again later.',
  );
  const views = (conversation, items) => {
    const theirs = role === 'customer' ? 'vendorLastReadSeq' : 'customerLastReadSeq';
    const options = {
      shopName,
      customerName: conversation.customerName,
      otherLastReadSeq: conversation[theirs] ?? 0,
    };
    return items.map((m) => messageView(m, role, options));
  };

  router.use(['/conversations', '/messages'], (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/messages/unread', async (req, res) => {
    res.json({ unread: await messaging.unreadTotal(req.user) });
  });

  router.get('/conversations', validate({ query: listQuery }), async (req, res) => {
    const { items, hasMore } = await messaging.list(req.user, req.validated.query);
    res.json({ items: items.map((c) => conversationView(c, role)), hasMore });
  });

  router.post(
    '/conversations',
    startLimit,
    sendLimit,
    validate({ body: role === 'customer' ? customerStartSchema : vendorStartSchema }),
    async (req, res) => {
      const result =
        role === 'customer'
          ? await messaging.startAsCustomer(req.user, req.body)
          : await messaging.startAsVendor(req.user, req.body);
      res.status(result.created ? 201 : 200).json({
        conversation: conversationView(result.conversation, role),
        ...(result.message && { message: views(result.conversation, [result.message])[0] }),
        created: result.created,
        replayed: result.replayed,
      });
    },
  );

  router.get('/conversations/:id', validate({ params: idParams }), async (req, res) => {
    const conversation = await messaging.load(req.user, req.validated.params.id);
    res.json({ conversation: conversationView(conversation, role) });
  });

  router.get(
    '/conversations/:id/messages',
    validate({ params: idParams, query: historyQuery }),
    async (req, res) => {
      const { conversation, items, hasMore } = await messaging.messages(
        req.user,
        req.validated.params.id,
        req.validated.query,
      );
      res.json({
        conversation: conversationView(conversation, role),
        items: views(conversation, items),
        hasMore,
      });
    },
  );

  router.post(
    '/conversations/:id/messages',
    sendLimit,
    validate({ params: idParams, body: messageInput }),
    async (req, res) => {
      const { conversation, message, replayed } = await messaging.send(
        req.user,
        req.validated.params.id,
        req.body,
      );
      res.status(replayed ? 200 : 201).json({
        conversation: conversationView(conversation, role),
        message: views(conversation, [message])[0],
        replayed,
      });
    },
  );

  router.post(
    '/conversations/:id/read',
    validate({ params: idParams, body: readSchema }),
    async (req, res) => {
      const conversation = await messaging.markRead(req.user, req.validated.params.id, req.body);
      res.json({ conversation: conversationView(conversation, role) });
    },
  );

  router.post(
    '/conversations/:id/report',
    reportLimit,
    validate({ params: idParams, body: messageReportSchema }),
    async (req, res) => {
      const { duplicate } = await messaging.report(req.user, req.validated.params.id, req.body);
      res.status(duplicate ? 200 : 201).json({ reported: true, duplicate });
    },
  );

  // ---- real-time hints (Server-Sent Events) ------------------------------------------------------
  router.get('/messages/stream', (req, res) => openStream(req, res, { role, hub, env }));

  return router;
}

/**
 * One SSE stream per tab. Subscriptions come only from the authenticated account. The
 * session and account are re-checked at every heartbeat, so a signed-out, expired or
 * disabled account loses its stream within one heartbeat interval.
 */
function openStream(req, res, { role, hub, env }) {
  if (!hub) throw new ApiError(503, 'STREAM_UNAVAILABLE', 'Live updates are not available');
  const userId = String(req.user._id);
  const channels = [role === 'customer' ? customerChannel(userId) : shopChannel(SHOP_KEY)];
  let open = true;
  let timer = null;
  const client = {
    userId,
    channels,
    send(type, data) {
      if (open) res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    close(reason) {
      if (!open) return;
      client.send('closed', { reason });
      finish();
    },
  };
  const added = hub.add(client);
  if (!added.ok) {
    throw new ApiError(
      503,
      'STREAM_CAPACITY',
      'Too many live connections. Updates will refresh periodically.',
    );
  }
  function finish() {
    if (!open) return;
    open = false;
    clearInterval(timer);
    hub.remove(client);
    res.end();
  }

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'private, no-store, no-transform',
    Connection: 'keep-alive',
    // nginx: do not buffer the stream (Caddy streams without configuration).
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  // Browsers reconnect after 10 s by themselves; the client then fetches what it missed.
  res.write(`retry: 10000\n\n`);
  client.send('ready', { at: new Date().toISOString() });

  const sessionId = req.auth?.sessionId;
  timer = setInterval(async () => {
    try {
      const [session, user] = await Promise.all([
        Session.findById(sessionId, { expiresAt: 1 }).lean(),
        User.findById(userId, { status: 1, role: 1 }).lean(),
      ]);
      if (
        !session ||
        session.expiresAt <= new Date() ||
        user?.status !== 'active' ||
        user.role !== role
      ) {
        client.close('session_ended');
        return;
      }
      if (open) res.write(`: keep-alive\n\n`);
    } catch {
      client.close('server_error');
    }
  }, env.MESSAGING_HEARTBEAT_SECONDS * 1000);
  timer.unref?.();
  req.on('close', finish);
}
