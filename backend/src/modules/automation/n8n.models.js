import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Automation Phase 1 (n8n integration foundation) persistence. Everything stays
 * in RentFlow's MongoDB. No provider credential is stored here: Brevo and WAHA
 * keys live only in n8n's encrypted credential store.
 */

// ---- delivery control (singleton) -----------------------------------------------------

export const DELIVERY_OWNERS = Object.freeze(['express', 'n8n']);
export const EVENT_ROUTINGS = Object.freeze(['rentflow', 'n8n']);
/**
 * Who n8n-dispatched messages may reach:
 *   allowlist  only the listed (consenting, test) accounts — the Phase 1 default
 *   verified   any consenting customer whose address ownership is verified. Cannot
 *              be activated until recipient verification exists (see control.js).
 */
export const AUDIENCES = Object.freeze(['allowlist', 'verified']);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const channelControl = {
  enabled: { type: Boolean, default: true },
  paused: { type: Boolean, default: false },
  pausedReason: { type: String, default: null, maxlength: 200 },
  audience: { type: String, enum: AUDIENCES, default: 'allowlist' },
  allowlist: { type: [{ type: ObjectId, ref: 'User' }], default: [] },
};

/**
 * The single source of truth for external delivery: which mechanism is the ONE
 * active sender (ownership), who routes events to channels, operational
 * switches, quiet hours, pacing and recipient limits. n8n reads it through
 * GET /integrations/n8n/config; changes go through control.js (CLI for now —
 * owner/admin authorization is required before exposing them in the portal).
 */
const controlSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'delivery' },
    deliveryOwner: { type: String, enum: DELIVERY_OWNERS, required: true },
    // Incremented on every ownership change (audit; lets a stale sender notice).
    ownerEpoch: { type: Number, default: 1 },
    eventRouting: { type: String, enum: EVENT_ROUTINGS, default: 'rentflow' },
    pause: {
      all: { type: Boolean, default: false },
      reason: { type: String, default: null, maxlength: 200 },
      at: { type: Date, default: null },
    },
    channels: {
      email: channelControl,
      whatsapp: channelControl,
    },
    // WhatsApp only. Asia/Karachi has no daylight saving time.
    quietHours: {
      enabled: { type: Boolean, default: true },
      start: { type: String, default: '00:00', match: HHMM },
      end: { type: String, default: '09:00', match: HHMM },
      timezone: { type: String, default: 'Asia/Karachi' },
    },
    pacing: {
      whatsapp: {
        minIntervalSeconds: { type: Number, default: 30, min: 10, max: 3600 },
        maxPerHour: { type: Number, default: 40, min: 1, max: 200 },
        maxPerDay: { type: Number, default: 200, min: 1, max: 1000 },
        // Atomic pacing gate (Phase 2B: taken at the pre-send checkpoint): the
        // next moment a WhatsApp provider request may start.
        nextAllowedAt: { type: Date, default: null },
        // The message holding the current slot (`jobId:attempt`), when it took it,
        // and when the last provider request really started (n8n's report).
        slotHolder: { type: String, default: null },
        slotTakenAt: { type: Date, default: null },
        lastSendAttemptAt: { type: Date, default: null },
        // Batch F: the SHARED transport gate, taken by every WhatsApp provider request
        // (proactive notifications and Flo replies alike), with the same reservation and
        // settlement rules as the proactive slot but a short gap (WHATSAPP_TRANSPORT_MIN_GAP_MS).
        transportNextAllowedAt: { type: Date, default: null },
        transportHolder: { type: String, default: null },
        transportTakenAt: { type: Date, default: null },
        transportLastSendAt: { type: Date, default: null },
      },
      email: {
        maxPerHour: { type: Number, default: 100, min: 1, max: 1000 },
        // Brevo's free plan allows 300 per day, shared with marketing.
        maxPerDay: { type: Number, default: 250, min: 1, max: 10_000 },
      },
    },
    // Rolling 24 hours per recipient (priority.js): `perDay` holds routine messages only;
    // essential transactional messages have their own, higher abuse cap.
    recipientLimits: {
      email: {
        perDay: { type: Number, default: 25, min: 1, max: 100 },
        essentialPerDay: { type: Number, default: 60, min: 1, max: 200 },
      },
      whatsapp: {
        perDay: { type: Number, default: 10, min: 1, max: 50 },
        essentialPerDay: { type: Number, default: 30, min: 1, max: 100 },
      },
    },
    // A one-off, operator-set window in which proactive WhatsApp messages to ONE account may
    // be sent during quiet hours (a delivery test on the operator's own account). Bounded in
    // time and count; never applies to other recipients, security codes or the global setting.
    quietHoursException: {
      recipient: { type: ObjectId, ref: 'User', default: null },
      until: { type: Date, default: null },
      maxMessages: { type: Number, default: 0, min: 0, max: 10 },
      remaining: { type: Number, default: 0, min: 0, max: 10 },
      reason: { type: String, default: null, maxlength: 200 },
    },
    handoff: {
      claimSeconds: { type: Number, default: 120, min: 30, max: 900 },
      // Older events are not messaged about any more (marked expired).
      maxAgeMinutes: { type: Number, default: 1440, min: 10, max: 10_080 },
      // Claimed this many times without a dispatch → failed (a person looks).
      maxClaims: { type: Number, default: 5, min: 1, max: 20 },
    },
    version: { type: Number, default: 1 },
    history: {
      type: [
        {
          _id: false,
          version: Number,
          change: String,
          by: String,
          at: Date,
        },
      ],
      default: [],
    },
  },
  { timestamps: true },
);

export const AutomationControl =
  mongoose.models.AutomationControl ?? mongoose.model('AutomationControl', controlSchema);

// ---- provider health and workflow heartbeats -----------------------------------------------

export const HEALTH_STATES = Object.freeze(['healthy', 'degraded', 'unavailable', 'unknown']);

/**
 * Latest snapshot per provider (`provider:brevo`) or n8n workflow
 * (`workflow:event-sweep`), reported by n8n. Snapshots older than
 * HEALTH_STALE_MS are treated as unknown.
 */
const healthSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    kind: { type: String, enum: ['provider', 'workflow'], required: true },
    name: { type: String, required: true },
    channel: { type: String, enum: ['email', 'whatsapp', null], default: null },
    state: { type: String, enum: HEALTH_STATES, required: true },
    detail: { type: String, default: null, maxlength: 300 },
    checkedAt: { type: Date, required: true },
    receivedAt: { type: Date, required: true },
    lastHealthyAt: { type: Date, default: null },
    quota: {
      remaining: { type: Number, default: null },
      limit: { type: Number, default: null },
    },
    executionId: { type: String, default: null },
    transitions: {
      type: [{ _id: false, from: String, to: String, at: Date }],
      default: [],
    },
  },
  { timestamps: true },
);

export const AutomationHealth =
  mongoose.models.AutomationHealth ?? mongoose.model('AutomationHealth', healthSchema);

// ---- workflow errors -----------------------------------------------------------------------

const WORKFLOW_ERROR_TTL_DAYS = 30;

/** A cleaned-up record of an n8n workflow failure (error workflow → RentFlow). */
const workflowErrorSchema = new mongoose.Schema(
  {
    // workflow + execution + node: a repeated report is recognised and ignored.
    errorKey: { type: String, required: true },
    workflow: { type: String, required: true, maxlength: 100 },
    executionId: { type: String, default: null, maxlength: 100 },
    node: { type: String, default: null, maxlength: 100 },
    severity: { type: String, enum: ['error', 'warning'], default: 'error' },
    // Redacted: addresses, phone numbers and token-like strings are removed.
    message: { type: String, required: true, maxlength: 500 },
    occurredAt: { type: Date, required: true },
    receivedAt: { type: Date, required: true },
  },
  { timestamps: false },
);
workflowErrorSchema.index({ errorKey: 1 }, { unique: true });
workflowErrorSchema.index({ occurredAt: -1 });
workflowErrorSchema.index(
  { receivedAt: 1 },
  { expireAfterSeconds: WORKFLOW_ERROR_TTL_DAYS * 24 * 3600 },
);

export const WorkflowError =
  mongoose.models.WorkflowError ?? mongoose.model('WorkflowError', workflowErrorSchema);

// ---- provider delivery receipts -----------------------------------------------------------

export const RECEIPT_STATUSES = Object.freeze([
  'accepted',
  'sent',
  'deferred',
  'soft_bounce',
  'delivered',
  'read',
  'hard_bounce',
  'invalid',
  'blocked',
  'spam',
  'unsubscribed',
  'failed',
]);

/**
 * One provider status update (Brevo webhook event, WAHA message.ack), already
 * normalised by n8n. `receiptKey` makes repeated webhook deliveries harmless.
 * A receipt that arrives before n8n reported the send result is kept unmatched
 * and applied when the job's provider message id becomes known.
 */
const receiptSchema = new mongoose.Schema(
  {
    receiptKey: { type: String, required: true },
    provider: { type: String, required: true },
    providerMessageId: { type: String, required: true, maxlength: 200 },
    status: { type: String, enum: RECEIPT_STATUSES, required: true },
    providerEvent: { type: String, default: null, maxlength: 60 },
    occurredAt: { type: Date, required: true },
    receivedAt: { type: Date, required: true },
    job: { type: ObjectId, ref: 'NotificationJob', default: null },
    applied: { type: Boolean, default: false },
  },
  { timestamps: false },
);
receiptSchema.index({ receiptKey: 1 }, { unique: true });
receiptSchema.index({ provider: 1, providerMessageId: 1, applied: 1 });
receiptSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 180 * 24 * 3600 });

export const DeliveryReceipt =
  mongoose.models.DeliveryReceipt ?? mongoose.model('DeliveryReceipt', receiptSchema);

// ---- suppression list ----------------------------------------------------------------------

/** Statuses after which an address must not be messaged again automatically. */
export const SUPPRESSING_STATUSES = Object.freeze([
  'hard_bounce',
  'invalid',
  'blocked',
  'spam',
  'unsubscribed',
]);

/**
 * An address that must not receive automatic messages (hard bounce, complaint…).
 * Keyed by a hash of the address, so a customer who changes their address is no
 * longer suppressed, and the raw address is not duplicated here.
 */
const suppressionSchema = new mongoose.Schema(
  {
    channel: { type: String, enum: ['email', 'whatsapp'], required: true },
    addressHash: { type: String, required: true },
    user: { type: ObjectId, ref: 'User', default: null },
    reason: { type: String, enum: SUPPRESSING_STATUSES, required: true },
    provider: { type: String, default: null },
    job: { type: ObjectId, ref: 'NotificationJob', default: null },
  },
  { timestamps: true },
);
suppressionSchema.index({ channel: 1, addressHash: 1 }, { unique: true });

export const DeliverySuppression =
  mongoose.models.DeliverySuppression ?? mongoose.model('DeliverySuppression', suppressionSchema);

// ---- integration request nonces (replay protection) ----------------------------------------

/** Signed-request nonces, kept a little longer than the signature window. */
const nonceSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true }, // `${credential}:${nonce}`
    createdAt: { type: Date, required: true },
    meta: { type: Mixed, default: null },
  },
  { versionKey: false },
);
nonceSchema.index({ createdAt: 1 }, { expireAfterSeconds: 15 * 60 });

export const IntegrationNonce =
  mongoose.models.IntegrationNonce ?? mongoose.model('IntegrationNonce', nonceSchema);
