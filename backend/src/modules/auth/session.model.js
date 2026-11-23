import mongoose from 'mongoose';

/**
 * Server-side record of a login. The session cookie's JWT carries this
 * document's id (`sid`); deleting the document revokes the JWT immediately.
 */
const sessionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

// Look up / revoke all sessions of a user.
sessionSchema.index({ user: 1 });
// MongoDB removes expired sessions automatically (checked roughly every 60 s;
// expiry is also enforced in code, so the delay is harmless).
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Session = mongoose.models.Session ?? mongoose.model('Session', sessionSchema);
