import mongoose from 'mongoose';

/**
 * Every NayaPay notification email n8n hands over, once per Gmail message —
 * including the ones that do NOT become an incoming payment (failed authentication,
 * unparseable, outgoing/failed transfers, duplicates). Nothing is lost, and each
 * outcome is explainable during reconciliation.
 *
 * Holds only what reconciliation needs: the authentication verdict, the parsed
 * payment fields and a digest of the body. Never the full email or other mail.
 *
 *   accepted      authenticated, parsed → IncomingPayment `received`
 *   needs_review  kept for the vendor (uncertain sender, missing amount/id, unknown format)
 *   duplicate     same NayaPay transaction as an earlier email
 *   ignored       authenticated, but not money received (outgoing, failed, promotional)
 */
export const PAYMENT_EMAIL_OUTCOMES = Object.freeze([
  'accepted',
  'needs_review',
  'duplicate',
  'ignored',
]);

const paymentEmailSchema = new mongoose.Schema(
  {
    gmailMessageId: { type: String, required: true },
    gmailThreadId: { type: String, default: null },
    receivedAt: { type: Date, required: true }, // Gmail internal date
    subject: { type: String, default: '' },
    from: { type: String, default: '' },
    authentication: { type: mongoose.Schema.Types.Mixed, required: true },
    kind: { type: String, default: 'unknown' }, // incoming_payment | outgoing | failed | other | unknown
    parserVersion: { type: String, default: null },
    fields: { type: mongoose.Schema.Types.Mixed, default: null }, // { raw, normalized }
    missingFields: { type: [String], default: [] },
    problems: { type: [String], default: [] },
    contentDigest: { type: String, default: null },
    bodyTruncated: { type: Boolean, default: false },
    outcome: { type: String, enum: PAYMENT_EMAIL_OUTCOMES, required: true },
    reason: { type: String, default: '' },
    incomingPayment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'IncomingPayment',
      default: null,
    },
    credential: { type: String, default: null },
  },
  { timestamps: true },
);

paymentEmailSchema.index({ gmailMessageId: 1 }, { unique: true });
paymentEmailSchema.index({ outcome: 1, receivedAt: -1 });

export const PaymentEmail =
  mongoose.models.PaymentEmail ?? mongoose.model('PaymentEmail', paymentEmailSchema);
