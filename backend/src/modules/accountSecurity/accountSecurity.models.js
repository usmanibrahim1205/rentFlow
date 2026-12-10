import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const CHALLENGE_PURPOSES = Object.freeze([
  'email_verification', // proves ownership of the account e-mail (or a pending new e-mail)
  'password_reset', // e-mailed single-use reset link
  'phone_verification', // WhatsApp one-time code proving ownership of the phone number
]);
export const CHALLENGE_STATUSES = Object.freeze([
  'active', // may still be used (until expiresAt)
  'consumed', // used successfully — never again
  'superseded', // a newer challenge for the same purpose replaced it
  'locked', // too many wrong codes
  'cancelled', // the address it challenged changed or was removed
]);

/**
 * One verification or recovery challenge. The secret (link token or code) is never
 * stored — only its keyed hash. `target` is the address the challenge was sent to;
 * it is selected only by the services that need it. Documents are deleted
 * automatically 30 days after they expire (audit events outlive them).
 */
const challengeSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    purpose: { type: String, enum: CHALLENGE_PURPOSES, required: true },
    channel: { type: String, enum: ['email', 'whatsapp'], required: true },
    target: { type: String, required: true, select: false },
    secretHash: { type: String, required: true, select: false },
    status: { type: String, enum: CHALLENGE_STATUSES, default: 'active', required: true },
    expiresAt: { type: Date, required: true },
    consumedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    endedReason: { type: String, default: null },
    failedAttempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    job: { type: ObjectId, ref: 'NotificationJob', default: null },
    purgeAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false },
);
challengeSchema.index({ secretHash: 1 }, { unique: true });
challengeSchema.index({ user: 1, purpose: 1, createdAt: -1 });
challengeSchema.index({ user: 1, purpose: 1, status: 1 });
challengeSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const AccountChallenge =
  mongoose.models.AccountChallenge ?? mongoose.model('AccountChallenge', challengeSchema);

export const SECURITY_ACTIONS = Object.freeze([
  'account_registered',
  'email_verification_requested',
  'email_verification_throttled',
  'email_verified',
  'email_verification_failed',
  'email_change_requested',
  'email_changed',
  'password_reset_requested',
  'password_reset_throttled',
  'password_reset_completed',
  'password_reset_failed',
  'password_changed',
  'phone_changed',
  'phone_verification_requested',
  'phone_verification_throttled',
  'phone_verified',
  'phone_verification_failed',
  'whatsapp_consent_granted',
  'whatsapp_consent_withdrawn',
  'whatsapp_marketing_changed',
  'security_delivery_suppressed',
  // Google sign-in (Batch A)
  'google_signin',
  'google_signin_failed',
  'google_linked',
  'google_link_failed',
  'google_unlinked',
]);

/**
 * Security audit trail. Records who/what/when and the outcome — never a token, code,
 * password or full address (addresses appear only as short hashes). Kept 400 days.
 */
const securityAuditSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', default: null },
    action: { type: String, enum: SECURITY_ACTIONS, required: true },
    outcome: { type: String, enum: ['success', 'failure', 'info'], default: 'info' },
    reason: { type: String, default: null, maxlength: 120 },
    channel: { type: String, default: null },
    addressHash: { type: String, default: null },
    ipHash: { type: String, default: null },
    challenge: { type: ObjectId, ref: 'AccountChallenge', default: null },
    at: { type: Date, required: true },
    purgeAt: { type: Date, required: true },
  },
  { versionKey: false },
);
securityAuditSchema.index({ user: 1, at: -1 });
securityAuditSchema.index({ action: 1, at: -1 });
securityAuditSchema.index({ at: -1 });
securityAuditSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const SecurityAuditEvent =
  mongoose.models.SecurityAuditEvent ?? mongoose.model('SecurityAuditEvent', securityAuditSchema);
