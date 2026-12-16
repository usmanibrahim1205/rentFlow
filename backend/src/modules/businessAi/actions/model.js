import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Batch AI-3 — a confirmation-based business action prepared by Flo for Business.
 *
 * Deliberately SEPARATE from the customer assistant's `AiActionProposal`: a vendor proposal
 * belongs to one signed-in STAFF account (`owner`) and the staff session it was prepared in
 * (`sessionHash`), so customer and staff actions can never be confused, and one staff member
 * cannot execute another's private conversation proposals.
 *
 * Everything executable is server-derived: `params` are the exact arguments the existing
 * service will be called with (validated and resolved to record ids by RentFlow, never ids
 * written by the model), `preview` is the card the vendor confirms, `baseline` is the state of
 * the target records the preview was computed from (stale detection) and `version` is a hash
 * of all of it (the click must echo it).
 */

export const VENDOR_ACTION_STATUSES = Object.freeze([
  'proposed',
  'executing',
  'executed',
  'cancelled',
  'expired',
  'superseded',
  'stale',
  'failed',
]);

const auditSchema = new mongoose.Schema(
  {
    at: { type: Date, required: true },
    event: { type: String, required: true },
    actor: { type: ObjectId, ref: 'User', default: null },
    detail: { type: String, default: '' },
  },
  { _id: false },
);

const proposalSchema = new mongoose.Schema(
  {
    owner: { type: ObjectId, ref: 'User', required: true },
    // sha256 of the staff session id the proposal was prepared in (never the raw id).
    sessionHash: { type: String, required: true },
    conversation: { type: ObjectId, ref: 'BusinessAiConversation', default: null },
    kind: { type: String, required: true },
    // What the action is about (for superseding and the conversation digest).
    subject: { type: String, required: true },
    target: {
      type: new mongoose.Schema(
        { type: String, id: String, label: String, reference: String },
        { _id: false },
      ),
      default: null,
    },
    // The validated tool arguments (for "prepare again" with fresh data).
    request: { type: Mixed, default: {} },
    params: { type: Mixed, default: {} },
    preview: { type: Mixed, required: true },
    baseline: { type: String, default: '' },
    version: { type: String, required: true },
    status: { type: String, enum: VENDOR_ACTION_STATUSES, default: 'proposed' },
    expiresAt: { type: Date, required: true },
    idempotencyKey: { type: String, required: true },
    claimedAt: { type: Date, default: null },
    result: { type: Mixed, default: null },
    failure: {
      type: new mongoose.Schema({ code: String, message: String }, { _id: false }),
      default: null,
    },
    staleReason: { type: String, default: null },
    supersededBy: { type: ObjectId, default: null },
    audit: { type: [auditSchema], default: [] },
  },
  { timestamps: true },
);
proposalSchema.index({ owner: 1, conversation: 1, status: 1 });
proposalSchema.index({ idempotencyKey: 1 }, { unique: true });
// Audit records are kept for a year; the business records they changed stay regardless.
proposalSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 24 * 60 * 60 });

export const VendorActionProposal =
  mongoose.models.VendorActionProposal ?? mongoose.model('VendorActionProposal', proposalSchema);
