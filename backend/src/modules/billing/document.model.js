import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Batch B financial documents. Each document is an IMMUTABLE snapshot of
 * authoritative records (the reservation's price snapshot and the append-only
 * ledger) taken when it was issued. PDFs are rendered from the snapshot on
 * request, so nothing else is stored and a document never changes afterwards:
 * corrections and extensions are new, linked documents.
 *
 *   invoice                  the agreed rental charge, once posted (checkout)
 *   extension_invoice        supplementary invoice for one charged extension
 *   billing_adjustment       later charges or credits (late return, damage, …)
 *   receipt                  one recorded payment or deposit received
 *   deposit_refund_receipt   one recorded deposit refund
 */
export const DOCUMENT_TYPES = Object.freeze({
  invoice: 'INV',
  extension_invoice: 'SUP',
  billing_adjustment: 'ADJ',
  receipt: 'RCT',
  deposit_refund_receipt: 'DRF',
});

const documentSchema = new mongoose.Schema(
  {
    number: { type: String, required: true },
    type: { type: String, enum: Object.keys(DOCUMENT_TYPES), required: true },
    reservation: { type: ObjectId, ref: 'Reservation', required: true },
    customer: { type: ObjectId, ref: 'User', required: true },
    // What the document is about (e.g. `invoice:<reservation>`, `receipt:<ledger entry>`):
    // unique, so a retry or a concurrent request can never issue it twice.
    sourceKey: { type: String, required: true },
    ledgerEntries: [{ type: ObjectId, ref: 'LedgerEntry' }],
    issuedAt: { type: Date, required: true },
    total: { type: Number, required: true },
    snapshot: { type: Mixed, required: true },
    // SHA-256 of the snapshot as issued (integrity check when rendering).
    contentHash: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);

documentSchema.index({ number: 1 }, { unique: true });
documentSchema.index({ sourceKey: 1 }, { unique: true });
documentSchema.index({ reservation: 1, issuedAt: 1 });

// Append-only, like the ledger: issued documents are never edited or deleted.
for (const hook of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
]) {
  documentSchema.pre(hook, function refuse() {
    throw new Error('Financial documents are immutable');
  });
}

export const FinancialDocument =
  mongoose.models.FinancialDocument ?? mongoose.model('FinancialDocument', documentSchema);

/** Per-type, per-year sequence (`INV-2026` → 1, 2, 3 …), incremented inside the issuing transaction. */
const counterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, required: true },
});

export const DocumentCounter =
  mongoose.models.DocumentCounter ?? mongoose.model('DocumentCounter', counterSchema);
