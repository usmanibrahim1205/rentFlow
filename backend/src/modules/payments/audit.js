import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { writeConflict } from '../operations/common.js';

export const PAYMENT_ACTOR_TYPES = Object.freeze(['customer', 'vendor', 'system', 'integration']);

/** One audited change of a payment record (status change or a recorded event). */
export const paymentHistorySchema = new mongoose.Schema(
  {
    from: { type: String, default: null },
    to: { type: String, required: true },
    // Non-status events (receipt_added, grace_granted, …); null for plain status changes.
    event: { type: String, default: null },
    at: { type: Date, required: true },
    actorType: { type: String, enum: PAYMENT_ACTOR_TYPES, required: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reason: { type: String, default: '', maxlength: 1000 },
  },
  { _id: false },
);

/**
 * Applies one audited status change inside `session`. The update is conditional
 * on the status AND revision read here, so two concurrent changes of one record
 * can never both apply: the loser gets a write conflict and its transaction
 * retries against the winner's state.
 */
export async function transitionRecord(
  Model,
  transitions,
  session,
  id,
  { to, from, actorType, actor = null, reason = '', now = new Date(), set = {}, unset, guard },
) {
  const current = await Model.findById(id).session(session);
  if (!current) throw ApiError.notFound('Payment record not found');
  if (from && current.status !== from) {
    throw new ApiError(409, 'PAYMENT_STATE_CHANGED', `This payment is now ${current.status}`);
  }
  if (!transitions[current.status]?.includes(to)) {
    throw new ApiError(
      409,
      'INVALID_PAYMENT_TRANSITION',
      `A ${current.status.replaceAll('_', ' ')} payment cannot become ${to.replaceAll('_', ' ')}`,
    );
  }
  guard?.(current, now);
  const update = {
    $set: { status: to, statusReason: reason, ...(typeof set === 'function' ? set(current) : set) },
    $inc: { revision: 1 },
    $push: { history: { from: current.status, to, at: now, actorType, actor, reason } },
  };
  if (unset) update.$unset = unset;
  const updated = await Model.findOneAndUpdate(
    { _id: current._id, status: current.status, revision: current.revision },
    update,
    { session, returnDocument: 'after' },
  );
  if (!updated) throw writeConflict('Payment record changed');
  return updated;
}

/** A unique-index violation on `field` (or any field when omitted). */
export const isDuplicateKey = (error, field) =>
  error?.code === 11000 &&
  (!field || Object.keys(error.keyPattern ?? {}).some((k) => k === field || k.endsWith(field)));

/** Normalises a transaction identifier for duplicate detection (case/space-insensitive). */
export function normalizeTxnId(value) {
  if (value == null) return null;
  const clean = String(value)
    .replace(/[\s-]+/g, '')
    .toUpperCase();
  return clean.length >= 4 ? clean : null;
}

/** `<institution>:<id>` — sender-side ids are only unique within their institution. */
export function senderTxnKey(institution, txnId) {
  const id = normalizeTxnId(txnId);
  const source = String(institution ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  return id && source ? `${source}:${id}` : null;
}
