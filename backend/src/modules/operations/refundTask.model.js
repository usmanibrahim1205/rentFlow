import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Phase 7: one consolidated "refund due" task per booking. The amounts are computed from
 * the ledger (refundable deposit still held + any overpayment); RentFlow never moves the
 * money. A person sends the transfer from the shop's own banking/NayaPay app and records
 * it here with the transfer reference — only then are `deposit_refund` / `refund` posted.
 *
 *   due ──(staff confirms the transfer)──▶ paid
 *    └──(nothing owed any more, e.g. refunded in Finance)──▶ closed
 */
export const REFUND_TASK_STATUSES = Object.freeze(['due', 'paid', 'closed']);

const refundTaskSchema = new mongoose.Schema(
  {
    reservation: { type: ObjectId, ref: 'Reservation', required: true },
    customer: { type: ObjectId, ref: 'User', default: null },
    reference: { type: String, required: true },
    status: { type: String, enum: REFUND_TASK_STATUSES, default: 'due' },
    open: { type: Boolean, default: true },
    // Computed from the ledger; refreshed while due.
    deposit: { type: Number, default: 0, min: 0 },
    overpayment: { type: Number, default: 0, min: 0 },
    total: { type: Number, default: 0, min: 0 },
    reason: { type: String, default: '' }, // completed / cancelled / overpaid
    computedAt: { type: Date, required: true },
    // Recorded transfer (by a person, after sending it).
    transfer: {
      method: { type: String, default: null },
      reference: { type: String, default: '' },
      note: { type: String, default: '' },
      sentAt: { type: Date, default: null },
      recordedAt: { type: Date, default: null },
      recordedBy: { type: ObjectId, ref: 'User', default: null },
      ledgerEntries: { type: [ObjectId], default: [] },
    },
    closedReason: { type: String, default: '' },
    reminders: { type: Number, default: 0 },
  },
  { timestamps: true },
);

refundTaskSchema.index(
  { reservation: 1 },
  { unique: true, partialFilterExpression: { open: true }, name: 'one_open_refund_per_booking' },
);
refundTaskSchema.index({ open: 1, createdAt: 1 });

export const RefundTask =
  mongoose.models.RefundTask ?? mongoose.model('RefundTask', refundTaskSchema);
