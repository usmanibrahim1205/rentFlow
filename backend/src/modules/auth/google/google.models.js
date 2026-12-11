import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const GOOGLE_INTENTS = Object.freeze(['login', 'link']);

/**
 * One Google sign-in attempt (Batch A), created by POST /auth/google/start and consumed
 * exactly once by the callback. It is bound to the browser that started it: only a hash
 * of the random value in that browser's HTTP-only `rf_oauth` cookie is stored, and the
 * callback must present both that cookie and the matching `state`. The PKCE verifier
 * and nonce never leave the server. TTL-deleted shortly after expiry.
 */
const attemptSchema = new mongoose.Schema(
  {
    bindingHash: { type: String, required: true },
    state: { type: String, required: true },
    nonce: { type: String, required: true },
    codeVerifier: { type: String, required: true },
    intent: { type: String, enum: GOOGLE_INTENTS, required: true },
    // Link attempts only: the signed-in account that asked (re-checked at the callback).
    user: { type: ObjectId, ref: 'User', default: null },
    returnTo: { type: String, default: null, maxlength: 512 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
attemptSchema.index({ bindingHash: 1 }, { unique: true });
attemptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60 });

export const GoogleAuthAttempt =
  mongoose.models.GoogleAuthAttempt ?? mongoose.model('GoogleAuthAttempt', attemptSchema);

/**
 * A verified Google identity waiting for the person to complete registration (name
 * confirmation) — no account exists until they do. Bound to the browser by the hash of
 * its HTTP-only `rf_gsignup` cookie, single use (`usedAt`), short-lived.
 */
const signupSchema = new mongoose.Schema(
  {
    ticketHash: { type: String, required: true },
    sub: { type: String, required: true },
    email: { type: String, required: true },
    emailTrusted: { type: Boolean, required: true },
    suggestedName: { type: String, default: '' },
    returnTo: { type: String, default: null, maxlength: 512 },
    usedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
signupSchema.index({ ticketHash: 1 }, { unique: true });
signupSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60 });

export const GoogleSignupTicket =
  mongoose.models.GoogleSignupTicket ?? mongoose.model('GoogleSignupTicket', signupSchema);
