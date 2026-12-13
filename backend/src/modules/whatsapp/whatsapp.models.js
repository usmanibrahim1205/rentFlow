import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Batch E — Flo WhatsApp Assistant persistence. Everything lives in the application's
 * MongoDB (no Redis, no second store). Retention (TTL indexes):
 *   inbound messages and conversation turns   30 days
 *   audit records                              180 days
 *   contacts                                   365 days after their last message
 *   link challenges                            1 day after issue
 * Links are kept (revoked/expired ones too) as the account's audit trail.
 */

const DAY = 24 * 60 * 60;

const sealedSchema = new mongoose.Schema(
  { ciphertext: String, iv: String, tag: String, keyId: String },
  { _id: false },
);

// ---- contacts --------------------------------------------------------------------------------

/**
 * One WhatsApp sender (a phone-number chat id). Holds no account: an account is attached
 * only through an active WhatsappLink. The number is stored sealed (AES-256-GCM) and as a
 * keyed hash for lookup; only the last four digits are kept in clear for masked display.
 */
const contactSchema = new mongoose.Schema(
  {
    phoneHash: { type: String, required: true },
    phone: { type: sealedSchema, required: true, select: false },
    phoneLast4: { type: String, required: true },
    // Batch F: 'phone' (a phone-number chat) or 'lid' (a WhatsApp privacy id, never a phone).
    idKind: { type: String, enum: ['phone', 'lid'], default: 'phone' },
    session: { type: String, required: true },
    status: { type: String, enum: ['active', 'blocked'], default: 'active' },
    firstSeenAt: { type: Date, required: true },
    lastInboundAt: { type: Date, required: true },
    // Per-contact ordering: every accepted inbound message gets the next sequence number
    // (`lastSeq` allocates; `latestSeq` is the newest message actually stored — a reply to
    // an older message is superseded once a newer one exists).
    lastSeq: { type: Number, default: 0 },
    latestSeq: { type: Number, default: 0 },
    // One processing run at a time per contact (lease).
    busyUntil: { type: Date, default: null },
    busyToken: { type: String, default: null },
    // Legacy field name. Marks a previous answered conversational turn, across resets.
    introducedAt: { type: Date, default: null },
    // Explicit conversational opt-out (STOP) and reactivation (START): only commands
    // typed by the sender change these, never the AI.
    optedOutAt: { type: Date, default: null },
    reactivatedAt: { type: Date, default: null },
    // A new epoch starts whenever the identity behind the chat changes (link, unlink,
    // revocation) or the sender asks for RESET: older turns are never used as context.
    contextEpoch: { type: Number, default: 0 },
    summary: { type: String, maxlength: 1500, default: '' },
    // At most one "limit reached" / "busy" notice per window.
    lastLimitNoticeAt: { type: Date, default: null },
    // Wrong LINK codes from this chat (brute-force protection).
    linkFailures: { type: [Date], default: [] },
  },
  { timestamps: true },
);
contactSchema.index({ phoneHash: 1 }, { unique: true });
contactSchema.index({ lastInboundAt: 1 }, { expireAfterSeconds: 365 * DAY });

export const WhatsappContact =
  mongoose.models.WhatsappContact ?? mongoose.model('WhatsappContact', contactSchema);

// ---- inbound messages ------------------------------------------------------------------------

export const INBOUND_STATUSES = Object.freeze([
  'accepted', // stored, waiting to be processed
  'processing', // a processing run holds it
  'answered', // a reply job exists (or the command needed none)
  'coalesced', // answered together with a later message of the same contact
  'ignored', // no reply by policy (opted out, queue full…)
  'rate_limited', // over a usage limit; no AI call
  'failed', // processing failed; a fallback reply may exist
]);

/**
 * One accepted inbound message. `providerMessageId` is unique: the persistent dedup key
 * (n8n retries, WAHA re-deliveries and replays are recognised). The text itself lives in
 * the conversation turn, not here.
 */
const inboundSchema = new mongoose.Schema(
  {
    providerMessageId: { type: String, required: true },
    contact: { type: ObjectId, ref: 'WhatsappContact', required: true },
    session: { type: String, required: true },
    seq: { type: Number, required: true },
    kind: { type: String, enum: ['text', 'command'], default: 'text' },
    command: { type: String, default: null },
    providerTimestamp: { type: Date, required: true },
    receivedAt: { type: Date, required: true },
    hmacVerified: { type: Boolean, default: false },
    truncated: { type: Boolean, default: false },
    // The message text, sealed (AES-256-GCM) until processing moves it into the turn; then
    // wiped. Not stored at all for messages that are ignored.
    body: { type: sealedSchema, default: undefined, select: false },
    status: { type: String, enum: INBOUND_STATUSES, default: 'accepted' },
    reason: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    // The turn holding the text (conversation context) and the reply, if any.
    turn: { type: ObjectId, ref: 'WhatsappTurn', default: null },
    replyJob: { type: ObjectId, ref: 'NotificationJob', default: null },
    answeredBy: { type: ObjectId, ref: 'WhatsappInbound', default: null },
    // Who the sender was when the message was processed (null = public).
    linkedUser: { type: ObjectId, ref: 'User', default: null },
    processedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
inboundSchema.index({ providerMessageId: 1 }, { unique: true });
inboundSchema.index({ contact: 1, seq: 1 }, { unique: true });
inboundSchema.index({ status: 1, receivedAt: 1 });
inboundSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * DAY });

export const WhatsappInbound =
  mongoose.models.WhatsappInbound ?? mongoose.model('WhatsappInbound', inboundSchema);

// ---- conversation turns ----------------------------------------------------------------------

/**
 * The WhatsApp conversation (separate from website conversations). Bounded text only;
 * no prompts, tool payloads or raw provider data. Expires after 30 days.
 */
const turnSchema = new mongoose.Schema(
  {
    contact: { type: ObjectId, ref: 'WhatsappContact', required: true },
    epoch: { type: Number, required: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    text: { type: String, maxlength: 4000, default: '' },
    // Compact digest of what the answer showed (slugs, plan), for later context.
    digest: { type: String, maxlength: 800, default: '' },
    // Whether the turn contains account data (never used as context for another identity).
    private: { type: Boolean, default: false },
    // Chatwoot handoff: Flo suggested bringing in the team in this answer.
    escalated: { type: Boolean, default: false },
    // Written by a person in Chatwoot (kept as context for Flo when it takes over again).
    human: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
turnSchema.index({ contact: 1, epoch: 1, createdAt: -1 });
turnSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * DAY });

export const WhatsappTurn =
  mongoose.models.WhatsappTurn ?? mongoose.model('WhatsappTurn', turnSchema);

// ---- account links ---------------------------------------------------------------------------

export const LINK_STATUSES = Object.freeze(['active', 'revoked', 'expired']);

/**
 * WhatsApp ↔ RentFlow account. At most one ACTIVE link per account and per contact
 * (partial unique indexes: concurrent confirmations cannot both win).
 */
const linkSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    contact: { type: ObjectId, ref: 'WhatsappContact', required: true },
    phoneLast4: { type: String, required: true },
    // Batch F: 'phone' (a phone-number chat) or 'lid' (a WhatsApp privacy id, never a phone).
    idKind: { type: String, enum: ['phone', 'lid'], default: 'phone' },
    status: { type: String, enum: LINK_STATUSES, default: 'active' },
    challenge: { type: ObjectId, ref: 'WhatsappLinkChallenge', required: true },
    linkedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    // customer | whatsapp_command | password_changed | account_disabled | expired | relinked
    revokedReason: { type: String, default: null },
  },
  { timestamps: true },
);
linkSchema.index(
  { user: 1 },
  { unique: true, partialFilterExpression: { status: 'active' }, name: 'one_active_link_per_user' },
);
linkSchema.index(
  { contact: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'active' },
    name: 'one_active_link_per_contact',
  },
);
linkSchema.index({ user: 1, createdAt: -1 });

export const WhatsappLink =
  mongoose.models.WhatsappLink ?? mongoose.model('WhatsappLink', linkSchema);

export const CHALLENGE_STATUSES = Object.freeze([
  'issued', // shown on the website, waiting for the code from WhatsApp
  'claimed', // the code arrived from a WhatsApp chat; waiting for the website confirmation
  'confirmed', // the signed-in customer confirmed: a link exists
  'rejected', // the customer said the number is not theirs
  'cancelled', // replaced by a newer challenge, or cancelled
  'expired',
]);

/**
 * A short-lived, single-use linking challenge. Only an HMAC of the code is stored.
 * Bound to the account that created it (website session) and, once claimed, to the
 * WhatsApp chat that sent it; confirmation needs the same account's session again.
 */
const challengeSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    codeHash: { type: String, required: true },
    status: { type: String, enum: CHALLENGE_STATUSES, default: 'issued' },
    issuedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    contact: { type: ObjectId, ref: 'WhatsappContact', default: null },
    phoneLast4: { type: String, default: null },
    // Batch F: 'phone' (a phone-number chat) or 'lid' (a WhatsApp privacy id, never a phone).
    idKind: { type: String, enum: ['phone', 'lid'], default: 'phone' },
    claimedAt: { type: Date, default: null },
    confirmBy: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
challengeSchema.index({ codeHash: 1 }, { unique: true });
challengeSchema.index({ user: 1, status: 1 });
challengeSchema.index({ issuedAt: 1 }, { expireAfterSeconds: DAY });

export const WhatsappLinkChallenge =
  mongoose.models.WhatsappLinkChallenge ?? mongoose.model('WhatsappLinkChallenge', challengeSchema);

// ---- audit -----------------------------------------------------------------------------------

export const AUDIT_ACTIONS = Object.freeze([
  'inbound_accepted',
  'inbound_duplicate',
  'inbound_ignored',
  'inbound_rejected',
  'processed',
  'coalesced',
  'rate_limited',
  'authorization_failed',
  'tool_executed',
  'proposal_prepared',
  'reply_queued',
  'reply_superseded',
  'provider_failure',
  'opt_out',
  'reactivated',
  'link_challenge_issued',
  'link_code_claimed',
  'link_code_failed',
  'link_confirmed',
  'link_rejected',
  'link_revoked',
  'link_refused',
  'context_reset',
]);

/**
 * Security and operational events. Never message text, phone numbers, codes or tokens:
 * a contact id, a correlation hash, an action, an outcome and a short reason code.
 */
const auditSchema = new mongoose.Schema(
  {
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    outcome: { type: String, enum: ['success', 'refused', 'failure', 'info'], default: 'info' },
    reason: { type: String, maxlength: 120, default: null },
    contact: { type: ObjectId, ref: 'WhatsappContact', default: null },
    user: { type: ObjectId, ref: 'User', default: null },
    inbound: { type: ObjectId, ref: 'WhatsappInbound', default: null },
    // Correlation only (first 16 hex of SHA-256), e.g. of a provider message id.
    ref: { type: String, maxlength: 32, default: null },
    detail: { type: mongoose.Schema.Types.Mixed, default: null },
    at: { type: Date, required: true },
  },
  { versionKey: false },
);
auditSchema.index({ at: 1 }, { expireAfterSeconds: 180 * DAY });
auditSchema.index({ contact: 1, at: -1 });
auditSchema.index({ user: 1, at: -1 });
auditSchema.index({ action: 1, at: -1 });

export const WhatsappAudit =
  mongoose.models.WhatsappAudit ?? mongoose.model('WhatsappAudit', auditSchema);
