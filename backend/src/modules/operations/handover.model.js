import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Batch B: a short-lived, single-use, purpose-bound handover credential that the
 * customer shows at pickup or return (QR code, or a manual code). Only hashes
 * are stored: the QR secret and the manual code exist in plain text only in the
 * response to the customer who generated them.
 *
 * A credential never changes a rental by itself. It is consumed inside the
 * existing checkout / return transaction, so the credential and the state
 * change commit (or roll back) together.
 */
export const HANDOVER_PURPOSES = Object.freeze(['pickup', 'return']);
export const HANDOVER_STATUSES = Object.freeze(['active', 'used', 'superseded', 'locked']);

const handoverCredentialSchema = new mongoose.Schema(
  {
    reservation: { type: ObjectId, ref: 'Reservation', required: true },
    customer: { type: ObjectId, ref: 'User', required: true },
    purpose: { type: String, enum: HANDOVER_PURPOSES, required: true },
    status: { type: String, enum: HANDOVER_STATUSES, default: 'active' },
    // SHA-256 of the 32-byte QR secret, and of the credential-salted manual code.
    secretHash: { type: String, required: true },
    codeHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    failedAttempts: { type: Number, default: 0 },
    usedAt: { type: Date, default: null },
    usedBy: { type: ObjectId, ref: 'User', default: null },
    // How the vendor presented it when it was consumed.
    usedWith: { type: String, enum: ['qr', 'code', null], default: null },
    supersededAt: { type: Date, default: null },
    lockedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

handoverCredentialSchema.index({ reservation: 1, purpose: 1, status: 1 });
handoverCredentialSchema.index({ customer: 1, createdAt: -1 });

export const HandoverCredential =
  mongoose.models.HandoverCredential ??
  mongoose.model('HandoverCredential', handoverCredentialSchema);
