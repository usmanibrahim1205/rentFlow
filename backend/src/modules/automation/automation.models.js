import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Phase 6 persistence. Everything lives in the application's MongoDB; there is
 * no other queue or database. See docs/AUTOMATION.md for the full design.
 */

// ---- business events ------------------------------------------------------------

export const EVENT_STATUSES = Object.freeze(['pending', 'processing', 'processed', 'failed']);

/**
 * Event handoff states (RentFlow → n8n):
 *   ready       processed by RentFlow (in-app done); waiting for n8n to claim it
 *   claimed     n8n holds a time-limited claim (claimToken, claimedUntil)
 *   dispatched  n8n decided the external messages (/dispatch) — final
 *   expired     too old to message about when n8n came to it — final
 *   failed      claimed repeatedly without a dispatch — final, needs a person
 *   returned    routing went back to RentFlow before n8n dispatched it; RentFlow
 *               planned its external messages itself — final
 */
export const HANDOFF_STATES = Object.freeze([
  'ready',
  'claimed',
  'dispatched',
  'expired',
  'failed',
  'returned',
]);

const handoffSchema = new mongoose.Schema(
  {
    state: { type: String, enum: HANDOFF_STATES, required: true },
    readyAt: { type: Date, required: true },
    // Best-effort webhook push to n8n (W1). Failure never affects the event.
    notify: {
      attempts: { type: Number, default: 0 },
      lastAttemptAt: { type: Date, default: null },
      notifiedAt: { type: Date, default: null },
      nextAt: { type: Date, default: null },
      lastError: { type: String, default: null },
    },
    claimToken: { type: String, default: null },
    claimedUntil: { type: Date, default: null },
    claimedBy: { type: String, default: null },
    claimCount: { type: Number, default: 0 },
    // Token of the claim whose dispatch was recorded: a repeated dispatch is recognised.
    finalizedClaimToken: { type: String, default: null },
    finishedAt: { type: Date, default: null },
    // What /dispatch decided (no addresses): template, channels, per-channel outcome.
    result: { type: Mixed, default: null },
    lastError: { type: String, default: null },
  },
  { _id: false },
);

/**
 * A durable record that something happened. Written in the SAME transaction as
 * the business change, so an event exists if and only if the change committed.
 * The event processor turns it into in-app notifications and delivery jobs.
 */
const eventSchema = new mongoose.Schema(
  {
    type: { type: String, required: true },
    occurredAt: { type: Date, required: true },
    // Related entities (ids only — no names, emails or phone numbers).
    reservation: { type: ObjectId, ref: 'Reservation', default: null },
    customer: { type: ObjectId, ref: 'User', default: null },
    entity: {
      kind: { type: String, default: null },
      id: { type: ObjectId, default: null },
    },
    actorType: { type: String, enum: ['customer', 'vendor', 'system', null], default: null },
    actor: { type: ObjectId, ref: 'User', default: null },
    // Minimal payload needed to plan notifications (amounts, counts, equipment ids).
    data: { type: Mixed, default: {} },
    // Optional natural key: the same logical event is recorded only once.
    dedupeKey: { type: String, default: undefined },
    status: { type: String, enum: EVENT_STATUSES, default: 'pending', required: true },
    attempts: { type: Number, default: 0 },
    leaseUntil: { type: Date, default: null },
    lockedBy: { type: String, default: null },
    processedAt: { type: Date, default: null },
    lastError: { type: String, default: '' },
    // n8n handoff (automation Phase 1). Absent on events that were never offered
    // to n8n (legacy events, and every event while RentFlow routes external
    // messages itself). See handoff.js for the state machine.
    handoff: { type: handoffSchema, default: undefined },
  },
  { timestamps: true },
);
eventSchema.index({ status: 1, occurredAt: 1 });
eventSchema.index({ 'handoff.state': 1, occurredAt: 1 }, { sparse: true });
eventSchema.index({ 'handoff.state': 1, 'handoff.notify.nextAt': 1 }, { sparse: true });
eventSchema.index({ status: 1, leaseUntil: 1 });
eventSchema.index({ reservation: 1, occurredAt: 1 });
eventSchema.index({ type: 1, occurredAt: -1 });
eventSchema.index(
  { dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } },
);

export const BusinessEvent =
  mongoose.models.BusinessEvent ?? mongoose.model('BusinessEvent', eventSchema);

// ---- outbox: external delivery jobs ------------------------------------------------

export const JOB_STATUSES = Object.freeze([
  'pending', // waiting for its first attempt
  'processing', // claimed by a worker (lease)
  'retry', // a retryable failure; next attempt at nextAttemptAt
  'delivered', // provider accepted it (or captured in development)
  'failed', // permanent failure or retries exhausted
  'suppressed', // no longer eligible / no consent / channel disabled
  'uncertain', // the provider may or may not have sent it — needs review
  'deferred', // certainly not sent; waiting (quiet hours, pacing, provider offline)
]);
/**
 * Where a job came from: RentFlow's planner (legacy routing), an n8n /dispatch, or an
 * account-security challenge (Milestones A/C: verification and recovery messages).
 */
// Batch E: `conversation` — a Flo WhatsApp reply to a message the sender wrote. It is not a
// notification: its address and text are sealed on the job (wiped when the job ends) and it
// may have no account (a public sender). It still goes through the same checkpoint.
export const JOB_ORIGINS = Object.freeze(['planner', 'dispatch', 'security', 'conversation']);
/**
 * What the provider later said about an accepted message (receipts), ranked so
 * that updates only move forward: a late "delivered" never hides a "read", and
 * a bounce or complaint is never overwritten.
 */
export const PROVIDER_STATUS_RANK = Object.freeze({
  accepted: 1,
  deferred: 1,
  // Milestone B: WhatsApp single tick (WAHA ack SERVER) — on WhatsApp's servers, not yet on the phone.
  sent: 2,
  soft_bounce: 2,
  delivered: 3,
  read: 4,
  hard_bounce: 5,
  invalid: 5,
  blocked: 5,
  spam: 5,
  unsubscribed: 5,
  failed: 5,
});
/** Who called the provider. */
export const DELIVERY_MECHANISMS = Object.freeze(['express', 'n8n']);
/**
 * What the provider endpoint was: captured locally, a mock stand-in, the real
 * provider, or not verifiable (an n8n run that did not declare it). "Uncertain"
 * is an outcome (job status), not an environment.
 */
export const DELIVERY_ENVIRONMENTS = Object.freeze(['captured', 'mock', 'live', 'unverified']);
export const CHANNELS = Object.freeze(['email', 'whatsapp']);

const attemptSchema = new mongoose.Schema(
  {
    number: Number,
    worker: String,
    owner: String,
    startedAt: Date,
    // Set just before the provider is called: an abandoned attempt without it
    // certainly sent nothing.
    providerCalledAt: { type: Date, default: null },
    // Phase 2B (WhatsApp via n8n): when n8n really started the provider request,
    // as reported with the result and clamped to the checkpoint's send window.
    sendAttemptAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    outcome: { type: String, default: null }, // delivered | retryable | permanent | uncertain
    provider: { type: String, default: null },
    // Legacy (Phase 6) label; replaced by mechanism + environment below.
    mode: { type: String, default: null },
    // Who called the provider (express worker or n8n) — independent of what
    // the provider endpoint was.
    mechanism: { type: String, enum: [...DELIVERY_MECHANISMS, null], default: null },
    environment: { type: String, enum: [...DELIVERY_ENVIRONMENTS, null], default: null },
    providerMessageId: { type: String, default: null },
    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
    // Phase 1 (n8n): whether the provider declared at the pre-send checkpoint
    // deduplicates repeats, the template n8n rendered, and the n8n execution.
    idempotentProvider: { type: Boolean, default: null },
    templateId: { type: String, default: null },
    templateVersion: { type: String, default: null },
    executionId: { type: String, default: null },
    // SHA-256 of the address handed out for this attempt (bounce suppression).
    addressHash: { type: String, default: null },
  },
  { _id: false },
);

/**
 * One message to one recipient on one channel. The unique `jobKey` (event +
 * channel + recipient) makes planning idempotent. Recipients are user ids:
 * addresses are resolved at delivery time and never stored here.
 */
const jobSchema = new mongoose.Schema(
  {
    jobKey: { type: String, required: true },
    event: { type: ObjectId, ref: 'BusinessEvent', default: null },
    template: { type: String, required: true },
    channel: { type: String, enum: CHANNELS, required: true },
    // Optional only for Flo replies to a public (unlinked) WhatsApp sender.
    recipient: {
      type: ObjectId,
      ref: 'User',
      default: null,
      required() {
        return this.origin !== 'conversation';
      },
    },
    reservation: { type: ObjectId, ref: 'Reservation', default: null },
    waitlistEntry: { type: ObjectId, ref: 'WaitlistEntry', default: null },
    // Template variables that are not secret (reference, amounts, times).
    vars: { type: Mixed, default: {} },
    owner: { type: String, enum: ['express', 'n8n'], required: true },
    status: { type: String, enum: JOB_STATUSES, default: 'pending', required: true },
    notBefore: { type: Date, required: true },
    nextAttemptAt: { type: Date, required: true },
    attemptCount: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 6 },
    attempts: { type: [attemptSchema], default: [] },
    leaseUntil: { type: Date, default: null },
    lockedBy: { type: String, default: null },
    // Random per claim: a delivery result is accepted only with the current token.
    claimToken: { type: String, default: null },
    // Token of the claim whose result was recorded: a repeated (duplicate)
    // result report is recognised and ignored.
    finalizedClaimToken: { type: String, default: null },
    // Stable provider idempotency key (Resend `Idempotency-Key`).
    idempotencyKey: { type: String, required: true },
    provider: { type: String, default: null },
    mode: { type: String, default: null }, // legacy Phase 6 label (see attempts)
    mechanism: { type: String, enum: [...DELIVERY_MECHANISMS, null], default: null },
    environment: { type: String, enum: [...DELIVERY_ENVIRONMENTS, null], default: null },
    providerMessageId: { type: String, default: null },
    // First time the provider was called with the current idempotency key:
    // Resend only deduplicates a key for 24 hours from then.
    idempotencyWindowStartedAt: { type: Date, default: null },
    // Vendor decisions to resend failed/uncertain jobs (who, when, what they acknowledged).
    manualRetries: {
      type: [
        {
          _id: false,
          by: { type: ObjectId, ref: 'User', required: true },
          at: { type: Date, required: true },
          previousStatus: { type: String, required: true },
          decision: { type: String, required: true }, // resend_failed | resend_uncertain_confirmed
          acknowledgedPossibleDuplicate: { type: Boolean, default: false },
        },
      ],
      default: [],
    },
    deliveredAt: { type: Date, default: null },
    suppressedReason: { type: String, default: '' },
    // ---- Phase 1 (n8n) ----
    origin: { type: String, enum: JOB_ORIGINS, default: 'planner' },
    // Template version n8n's routing table chose at dispatch, and the provider
    // template it finally rendered (reported with the result).
    templateVersion: { type: String, default: null },
    templateId: { type: String, default: null },
    // Provider whose deduplication window `idempotencyWindowStartedAt` refers to.
    idempotencyProvider: { type: String, default: null },
    // Waiting without having been sent (quiet hours, pacing, provider offline…).
    deferral: {
      reason: { type: String, default: null },
      until: { type: Date, default: null },
      count: { type: Number, default: 0 },
    },
    // Provider acceptance (status delivered + deliveredAt) is not delivery:
    // receipts record what happened afterwards, forward-only.
    providerStatus: {
      state: { type: String, default: null },
      rank: { type: Number, default: 0 },
      at: { type: Date, default: null },
    },
    confirmedDeliveredAt: { type: Date, default: null },
    // ---- Milestones A/C (origin 'security') ----
    // The challenge this message carries. The address comes from the challenge (it may be
    // a pending new e-mail or an unverified phone), never from the job.
    security: {
      challenge: { type: ObjectId, ref: 'AccountChallenge', default: null },
      purpose: { type: String, default: null },
      expiresAt: { type: Date, default: null },
    },
    // AES-256-GCM sealed { token } / { code } (accountSecurity/secrets.js). Never selected by
    // default and deleted as soon as the job ends or the challenge ends.
    secret: {
      type: { ciphertext: String, iv: String, tag: String, keyId: String, _id: false },
      default: undefined,
      select: false,
    },
    // ---- Batch E (origin 'conversation') ----
    conversation: {
      type: {
        _id: false,
        contact: { type: ObjectId, ref: 'WhatsappContact', required: true },
        inbound: { type: ObjectId, ref: 'WhatsappInbound', default: null },
        // The newest inbound sequence number this reply answers: a newer message supersedes it.
        seq: { type: Number, required: true },
        // reply | notice | optout_confirmation | link_status | handoff
        // Chatwoot: agent (a person's reply) | staff_alert (handoff alert to the administrator)
        kind: { type: String, default: 'reply' },
        // The mirrored Chatwoot message, and the delivery state last reported to it.
        chatwootMessageId: { type: Number, default: null },
        chatwootState: { type: String, default: null },
        // Contains account information: sent only while the same link is still active.
        private: { type: Boolean, default: false },
        link: { type: ObjectId, ref: 'WhatsappLink', default: null },
        // Not sent after this time (stale).
        expiresAt: { type: Date, required: true },
      },
      default: undefined,
    },
    lastError: {
      code: { type: String, default: null },
      message: { type: String, default: null },
      retryable: { type: Boolean, default: null },
    },
  },
  { timestamps: true },
);
jobSchema.index({ jobKey: 1 }, { unique: true });
// Batch E: per-address limits for conversation replies (the sender may have no account).
jobSchema.index({ channel: 1, 'attempts.addressHash': 1, 'attempts.providerCalledAt': 1 });
jobSchema.index(
  { 'conversation.contact': 1, status: 1 },
  { partialFilterExpression: { origin: 'conversation' } },
);
jobSchema.index({ owner: 1, status: 1, nextAttemptAt: 1 }); // claiming
jobSchema.index({ status: 1, leaseUntil: 1 }); // lease recovery
jobSchema.index({ status: 1, updatedAt: -1 }); // vendor history
jobSchema.index({ reservation: 1, createdAt: -1 });
jobSchema.index({ event: 1, channel: 1 }); // dispatch results
jobSchema.index({ providerMessageId: 1 }, { sparse: true }); // receipts
jobSchema.index({ recipient: 1, channel: 1, 'attempts.providerCalledAt': 1 }); // recipient limits
jobSchema.index({ channel: 1, 'attempts.providerCalledAt': 1 }); // channel pacing
jobSchema.index(
  { status: 1, 'security.expiresAt': 1 },
  { partialFilterExpression: { origin: 'security' } },
); // security payload purge

export const NotificationJob =
  mongoose.models.NotificationJob ?? mongoose.model('NotificationJob', jobSchema);

// ---- in-app notifications ------------------------------------------------------------

const notificationSchema = new mongoose.Schema(
  {
    recipient: { type: ObjectId, ref: 'User', required: true },
    audience: { type: String, enum: ['customer', 'vendor'], required: true },
    type: { type: String, required: true },
    title: { type: String, required: true, maxlength: 200 },
    message: { type: String, required: true, maxlength: 1000 },
    entity: {
      kind: { type: String, default: null },
      id: { type: ObjectId, default: null },
      reference: { type: String, default: null },
    },
    // Internal, relative app path only (validated when created).
    link: { type: String, default: null },
    // Dedupes per recipient (e.g. one notification per event per user).
    dedupeKey: { type: String, required: true },
    readAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
notificationSchema.index({ recipient: 1, dedupeKey: 1 }, { unique: true });
notificationSchema.index({ recipient: 1, createdAt: -1 });
notificationSchema.index({ recipient: 1, readAt: 1 }); // unread counts

export const Notification =
  mongoose.models.Notification ?? mongoose.model('Notification', notificationSchema);

// ---- development capture ------------------------------------------------------------

/** What the capture provider "sent". Nothing leaves the machine. */
const capturedSchema = new mongoose.Schema(
  {
    job: { type: ObjectId, ref: 'NotificationJob', required: true },
    channel: { type: String, enum: CHANNELS, required: true },
    to: { type: String, required: true }, // masked address
    subject: { type: String, default: '' },
    text: { type: String, required: true },
    html: { type: String, default: '' },
    template: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
capturedSchema.index({ createdAt: -1 });
capturedSchema.index({ job: 1 });

export const CapturedMessage =
  mongoose.models.CapturedMessage ?? mongoose.model('CapturedMessage', capturedSchema);

// ---- smart waitlist ---------------------------------------------------------------------

export const WAITLIST_STATUSES = Object.freeze([
  'waiting',
  'notified',
  'fulfilled',
  'cancelled',
  'expired',
]);
export const ACTIVE_WAITLIST = Object.freeze(['waiting', 'notified']);

const waitlistSchema = new mongoose.Schema(
  {
    customer: { type: ObjectId, ref: 'User', required: true },
    startAt: { type: Date, required: true },
    endAt: { type: Date, required: true },
    // The customer's selection as made (restored into the cart when notified).
    selection: {
      items: [{ _id: false, equipment: String, quantity: Number }], // equipment slugs
      packages: [{ _id: false, package: String, quantity: Number }], // package slugs
    },
    packages: [
      {
        _id: false,
        package: { type: ObjectId, ref: 'RentalPackage' },
        name: String,
        slug: String,
        quantity: Number,
      },
    ],
    // Total demand per equipment (packages expanded) — what evaluation checks.
    demand: [
      {
        _id: false,
        equipment: { type: ObjectId, ref: 'Equipment', required: true },
        name: { type: String, required: true },
        slug: { type: String, required: true },
        quantity: { type: Number, required: true, min: 1 },
      },
    ],
    // Hash of period + demand: one active entry per customer per identical request.
    selectionKey: { type: String, required: true },
    status: { type: String, enum: WAITLIST_STATUSES, default: 'waiting', required: true },
    notifiedAt: { type: Date, default: null },
    notifyCount: { type: Number, default: 0 },
    lastEvaluatedAt: { type: Date, default: null },
    fulfilledBy: { type: String, default: null }, // reservation reference
    // Batch A — availability alerts: the external channels this alert may use (in-app is
    // always on), and when it stops (never later than the requested start). Entries from
    // before Batch A have no `channels`: they follow the account preferences as before.
    channels: {
      type: {
        _id: false,
        email: { type: Boolean, default: true },
        whatsapp: { type: Boolean, default: false },
      },
      default: undefined,
    },
    expiresAt: { type: Date, default: null },
    history: [
      {
        _id: false,
        status: String,
        at: Date,
        note: String,
      },
    ],
  },
  { timestamps: true },
);
waitlistSchema.index({ customer: 1, createdAt: -1 });
waitlistSchema.index({ 'demand.equipment': 1, status: 1, createdAt: 1 });
waitlistSchema.index({ status: 1, startAt: 1 });
waitlistSchema.index(
  { customer: 1, selectionKey: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['waiting', 'notified'] } } },
);

export const WaitlistEntry =
  mongoose.models.WaitlistEntry ?? mongoose.model('WaitlistEntry', waitlistSchema);
