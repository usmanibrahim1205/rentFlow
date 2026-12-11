import mongoose from 'mongoose';

export const USER_ROLES = Object.freeze(['customer', 'vendor']);
export const USER_STATUSES = Object.freeze(['active', 'disabled']);
export const USER_CAPABILITIES = Object.freeze(['moderator']);

/** True when the account may use moderation operations (Batch C). */
export const isModerator = (user) =>
  Boolean(
    user &&
    user.role === 'vendor' &&
    user.status === 'active' &&
    Array.isArray(user.capabilities) &&
    user.capabilities.includes('moderator'),
  );

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Email address is invalid'],
    },
    fullName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    // Argon2id PHC string. Never selected unless explicitly requested. Absent only for an
    // account created through Google sign-in that has not set a password yet (Batch A):
    // such an account cannot sign in with a password until it completes a password reset.
    passwordHash: {
      type: String,
      default: undefined,
      select: false,
    },
    // Linked Google identity (Batch A). `sub` is Google's stable subject identifier — the
    // only value used to recognise the account; `email` is informational (the address
    // Google reported when it was linked). Never serialised (see toJSON and /auth/methods).
    google: {
      type: new mongoose.Schema(
        {
          sub: { type: String, required: true, maxlength: 255 },
          email: { type: String, default: null, lowercase: true, trim: true, maxlength: 254 },
          linkedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: undefined,
    },
    role: {
      type: String,
      enum: USER_ROLES,
      default: 'customer',
      required: true,
    },
    // Phase 6: optional phone (normalised E.164, e.g. +923001234567) and
    // notification preferences. Nobody is opted into WhatsApp by default.
    phone: { type: String, default: null, match: /^\+[1-9]\d{7,14}$/ },
    // Address ownership (automation Milestones A and C). Null = not proven. Existing
    // accounts start unverified: nothing marks an address verified without a completed
    // challenge (or a completed e-mailed password reset, which proves the same thing).
    emailVerifiedAt: { type: Date, default: null },
    phoneVerifiedAt: { type: Date, default: null },
    // An e-mail change waiting for the new address to be verified. The account keeps
    // signing in with `email` until then. Never exposed to other users.
    pendingEmail: { type: String, default: null, lowercase: true, trim: true, maxlength: 254 },
    // Per-purpose cooldown slots for verification / recovery messages (accountSecurity).
    securityThrottle: { type: mongoose.Schema.Types.Mixed, default: undefined, select: false },
    // Last password change (reset or change); every session is revoked at that moment.
    passwordChangedAt: { type: Date, default: null },
    notificationPreferences: {
      emailUpdates: { type: Boolean, default: true },
      emailReminders: { type: Boolean, default: true },
      inAppReminders: { type: Boolean, default: true },
      whatsappOptIn: { type: Boolean, default: false },
      whatsappOptInAt: { type: Date, default: null },
      whatsappReminders: { type: Boolean, default: true },
      // Milestone C: optional (non-transactional) WhatsApp messages. No such category is
      // sent today; the switch exists so consent is recorded separately from it.
      whatsappMarketing: { type: Boolean, default: false },
      whatsappMarketingAt: { type: Date, default: null },
    },
    status: {
      type: String,
      enum: USER_STATUSES,
      default: 'active',
      required: true,
    },
    // Batch C: extra powers on a vendor (staff) account. `moderator` allows review and
    // conversation moderation. Granted only by an operator with `npm run moderator`; no API
    // endpoint can set it. Absent (undefined) on ordinary accounts.
    capabilities: {
      type: [{ type: String, enum: USER_CAPABILITIES }],
      default: undefined,
    },
  },
  {
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform(doc, ret) {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.passwordHash;
        delete ret.securityThrottle;
        delete ret.google;
        return ret;
      },
    },
  },
);

// Emails are stored lowercased, so a plain unique index enforces case-insensitive uniqueness.
userSchema.index({ email: 1 }, { unique: true });
// One RentFlow account per Google identity. Partial: accounts without Google are not indexed.
userSchema.index(
  { 'google.sub': 1 },
  { unique: true, partialFilterExpression: { 'google.sub': { $type: 'string' } } },
);

export const User = mongoose.models.User ?? mongoose.model('User', userSchema);
