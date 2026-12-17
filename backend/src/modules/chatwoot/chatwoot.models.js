import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Chatwoot support desk — RentFlow's side of the integration.
 *
 * A *stream* names one RentFlow conversation that is mirrored to one Chatwoot conversation:
 *   wa:<WhatsappContact id>      → inbox "RentFlow WhatsApp"   (one conversation per chat)
 *   web:<AiConversation id>      → inbox "RentFlow Web AI"     (one per Flo conversation)
 *   msg:<Conversation id>        → inbox "RentFlow Customer Support" (customer ↔ shop)
 *   issue:<SupportIssue id>      → inbox "RentFlow Customer Support" (support requests)
 * RentFlow stays the system of record; Chatwoot is the agents' desk.
 */

export const STREAM_KINDS = Object.freeze(['wa', 'web', 'msg', 'issue']);

/** stream ↔ Chatwoot contact / conversation. */
const threadSchema = new mongoose.Schema(
  {
    stream: { type: String, required: true },
    kind: { type: String, enum: STREAM_KINDS, required: true },
    localId: { type: ObjectId, required: true },
    // The RentFlow customer behind the stream, when known for certain (verified link or session).
    customer: { type: ObjectId, ref: 'User', default: null },
    inboxId: { type: Number, required: true },
    contactId: { type: Number, default: null },
    sourceId: { type: String, default: null },
    conversationId: { type: Number, default: null },
    labels: { type: [String], default: [] },
  },
  { timestamps: true },
);
threadSchema.index({ stream: 1 }, { unique: true });
threadSchema.index(
  { conversationId: 1 },
  { unique: true, partialFilterExpression: { conversationId: { $type: 'number' } } },
);

export const ChatwootThread =
  mongoose.models.ChatwootThread ?? mongoose.model('ChatwootThread', threadSchema);

/**
 * RentFlow → Chatwoot outbox. Every mirrored item is written here first (idempotency key),
 * then delivered by the worker in creation order per stream, with retries and backoff. The
 * message text is sealed at rest and removed once delivered.
 */
const outboxSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    stream: { type: String, required: true },
    // message | note | labels | status | handoff | resume | message_status
    op: { type: String, required: true },
    // Non-secret parameters (direction, sender, ids). Text is in `sealed`.
    data: { type: Mixed, default: {} },
    sealed: { type: Mixed, default: null, select: false },
    // Who/what the conversation is about (thread creation needs it once).
    subject: { type: Mixed, default: null },
    status: {
      type: String,
      enum: ['pending', 'processing', 'done', 'failed', 'skipped'],
      default: 'pending',
    },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: () => new Date() },
    leaseUntil: { type: Date, default: null },
    lastError: { type: String, default: null },
    result: { type: Mixed, default: null },
    doneAt: { type: Date, default: null },
  },
  { timestamps: true },
);
outboxSchema.index({ key: 1 }, { unique: true });
outboxSchema.index({ status: 1, nextAttemptAt: 1, createdAt: 1 });
outboxSchema.index({ stream: 1, status: 1, createdAt: 1 });
// Delivered items are kept 30 days for diagnosis.
outboxSchema.index(
  { doneAt: 1 },
  { expireAfterSeconds: 30 * 86_400, partialFilterExpression: { doneAt: { $type: 'date' } } },
);

export const ChatwootOutbox =
  mongoose.models.ChatwootOutbox ?? mongoose.model('ChatwootOutbox', outboxSchema);

/** Webhook deliveries already handled (Chatwoot may retry; agents may double-send). */
const webhookEventSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    event: { type: String, required: true },
    outcome: { type: String, default: null },
    receivedAt: { type: Date, required: true },
  },
  { timestamps: false },
);
webhookEventSchema.index({ key: 1 }, { unique: true });
webhookEventSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 30 * 86_400 });

export const ChatwootWebhookEvent =
  mongoose.models.ChatwootWebhookEvent ??
  mongoose.model('ChatwootWebhookEvent', webhookEventSchema);

/**
 * Human handoff and the Flo pause, persistent (survives restarts). At most one ACTIVE
 * handoff per stream (partial unique index), so concurrent requests cannot create two.
 */
export const HANDOFF_CHANNELS = Object.freeze(['whatsapp', 'web']);
const handoffSchema = new mongoose.Schema(
  {
    stream: { type: String, required: true },
    channel: { type: String, enum: HANDOFF_CHANNELS, required: true },
    status: { type: String, enum: ['active', 'ended'], default: 'active' },
    // customer_request | frustration | unresolved | agent_takeover | command
    trigger: { type: String, required: true },
    reason: { type: String, maxlength: 300, default: '' },
    customer: { type: ObjectId, ref: 'User', default: null },
    requestedAt: { type: Date, required: true },
    pausedUntil: { type: Date, required: true },
    lastHumanReplyAt: { type: Date, default: null },
    conversationId: { type: Number, default: null },
    alert: {
      state: { type: String, default: 'none' }, // none | queued | not_configured | partial | failed
      job: { type: ObjectId, default: null },
      jobs: { type: [ObjectId], default: undefined },
    },
    // "Your request is already with the team" is said at most once per handoff.
    reminderAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    // resolved | handed_back | timeout | failed
    endedBy: { type: String, default: null },
  },
  { timestamps: true },
);
handoffSchema.index(
  { stream: 1 },
  { unique: true, partialFilterExpression: { status: 'active' }, name: 'one_active_per_stream' },
);
handoffSchema.index({ status: 1, pausedUntil: 1 });
handoffSchema.index({ stream: 1, requestedAt: -1 });

export const FloHandoff = mongoose.models.FloHandoff ?? mongoose.model('FloHandoff', handoffSchema);
