import mongoose from 'mongoose';

export const USER_ROLES = Object.freeze(['customer', 'vendor']);
export const USER_STATUSES = Object.freeze(['active', 'disabled']);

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
    // Argon2id PHC string. Never selected unless explicitly requested.
    passwordHash: {
      type: String,
      required: true,
      select: false,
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
    notificationPreferences: {
      emailUpdates: { type: Boolean, default: true },
      emailReminders: { type: Boolean, default: true },
      inAppReminders: { type: Boolean, default: true },
      whatsappOptIn: { type: Boolean, default: false },
      whatsappOptInAt: { type: Date, default: null },
      whatsappReminders: { type: Boolean, default: true },
    },
    status: {
      type: String,
      enum: USER_STATUSES,
      default: 'active',
      required: true,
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
        return ret;
      },
    },
  },
);

// Emails are stored lowercased, so a plain unique index enforces case-insensitive uniqueness.
userSchema.index({ email: 1 }, { unique: true });

export const User = mongoose.models.User ?? mongoose.model('User', userSchema);
