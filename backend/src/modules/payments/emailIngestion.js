import { z } from 'zod';
import { runTransaction } from '../../config/transactions.js';
import { writeConflict } from '../operations/common.js';
import { isDuplicateKey } from './audit.js';
import { recordIncomingPayment } from './intents.service.js';
import {
  authenticateEmail,
  contentDigestOf,
  decodeMimeWords,
  htmlToText,
  NAYAPAY_EMAIL_FORMAT,
  parseNayapayEmail,
  REQUIRED_EMAIL_FIELDS,
} from './nayapayEmail.js';
import { PaymentEmail } from './paymentEmail.model.js';

/** Headers n8n forwards (in Gmail's top-to-bottom order). Everything else stays in Gmail. */
export const FORWARDED_HEADERS = Object.freeze([
  'from',
  'to',
  'delivered-to',
  'subject',
  'date',
  'message-id',
  'authentication-results',
  'arc-authentication-results',
  'received-spf',
  'return-path',
]);

const MIN_DATE = Date.UTC(2024, 0, 1);

export const nayapayEmailSchema = z.strictObject({
  gmailMessageId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
  gmailThreadId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{6,64}$/)
    .nullish(),
  // Gmail `internalDate` (ms since epoch): when the mailbox received the message.
  internalDate: z.union([z.string().regex(/^\d{12,14}$/), z.number().int()]).transform(Number),
  headers: z
    .array(
      z.strictObject({
        name: z
          .string()
          .trim()
          .toLowerCase()
          .refine((n) => FORWARDED_HEADERS.includes(n), 'Header not accepted'),
        value: z.string().max(8000),
      }),
    )
    .min(1)
    .max(40),
  text: z.string().max(60_000).nullish(),
  html: z.string().max(90_000).nullish(),
  bodyTruncated: z.boolean().default(false),
});

const subjectOf = (headers) =>
  decodeMimeWords(headers.find((h) => h.name === 'subject')?.value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

/**
 * Decides what an email becomes. Only an authenticated, recognised incoming payment
 * with an amount may become an IncomingPayment, so a forged email can never occupy
 * a NayaPay transaction id or a Gmail message id that a genuine one needs.
 */
function decide(auth, parsed, bodyTruncated) {
  if (!auth.verified) return { outcome: 'needs_review', reason: `authentication_${auth.verdict}` };
  if (['outgoing', 'failed', 'other'].includes(parsed.kind)) {
    return { outcome: 'ignored', reason: parsed.kind };
  }
  if (parsed.kind !== 'incoming_payment')
    return { outcome: 'needs_review', reason: 'unrecognised_format' };
  const n = parsed.fields.normalized;
  if (n.amount === null) return { outcome: 'needs_review', reason: 'amount_missing' };
  if (!Number.isSafeInteger(n.amount) || n.amount < 1)
    return { outcome: 'needs_review', reason: 'amount_not_whole' };
  if (n.currency && n.currency !== 'PKR')
    return { outcome: 'needs_review', reason: 'currency_unsupported' };
  // Recorded as money received, but kept out of automatic matching until a person looks.
  const incomplete = REQUIRED_EMAIL_FIELDS.find((f) => n[f] === null);
  if (incomplete)
    return { outcome: 'needs_review', reason: `${incomplete}_missing`, incoming: true };
  if (bodyTruncated) return { outcome: 'needs_review', reason: 'body_truncated', incoming: true };
  if (parsed.problems.length)
    return { outcome: 'needs_review', reason: parsed.problems[0], incoming: true };
  return { outcome: 'accepted', reason: '', incoming: true };
}

const summary = (email, replayed) => ({
  emailId: String(email._id),
  outcome: email.outcome,
  reason: email.reason,
  incomingPaymentId: email.incomingPayment ? String(email.incomingPayment) : null,
  replayed,
});

/**
 * Records one NayaPay notification email handed over by n8n (workflow 05).
 * Idempotent per Gmail message; one NayaPay transaction becomes at most one
 * incoming payment. Stores the payment fields and verdicts, never the email body.
 * Nothing is matched, confirmed or posted to the ledger here.
 */
export async function ingestNayapayEmail(
  input,
  { env, format = NAYAPAY_EMAIL_FORMAT, credential = null, now = new Date() },
) {
  const payload = nayapayEmailSchema.parse(input);
  const known = await PaymentEmail.findOne({ gmailMessageId: payload.gmailMessageId });
  if (known) return summary(known, true);

  const receivedAt = new Date(payload.internalDate);
  const auth = authenticateEmail(payload.headers, {
    trustedDomains: env.NAYAPAY_EMAIL_DOMAINS ?? [],
    mailbox: env.NAYAPAY_GMAIL_ADDRESS ?? null,
  });
  const subject = subjectOf(payload.headers);
  const text = payload.text?.trim() ? payload.text : htmlToText(payload.html);
  const parsed = parseNayapayEmail({ subject, from: auth.from, text }, format);
  const contentDigest = contentDigestOf(parsed.lines);
  const problems = [...parsed.problems];
  if (receivedAt.getTime() < MIN_DATE || receivedAt.getTime() > now.getTime() + 5 * 60_000)
    problems.push('received_date_implausible');
  const decision = decide(auth, parsed, payload.bodyTruncated);
  if (problems.includes('received_date_implausible') && decision.outcome === 'accepted') {
    decision.outcome = 'needs_review';
    decision.reason = 'received_date_implausible';
  }
  const n = parsed.fields?.normalized ?? {};

  const email = await runTransaction(async (session) => {
    const again = await PaymentEmail.findOne({ gmailMessageId: payload.gmailMessageId }).session(
      session,
    );
    if (again) return { doc: again, replayed: true };
    let { outcome, reason } = decision;
    let incomingId = null;
    if (decision.incoming) {
      const { incoming, replayed } = await recordIncomingPayment(
        session,
        {
          gmailMessageId: payload.gmailMessageId,
          providerTxnId: n.providerTxnId,
          amount: n.amount,
          receivedAt,
          transactionAt: n.transactionAt ? new Date(n.transactionAt) : null,
          channel: parsed.fields.raw.channel,
          senderAccountTitle: parsed.fields.raw.senderAccountTitle ?? '',
          senderAccountMasked: parsed.fields.raw.senderAccount ?? '',
          destinationAccountTitle: parsed.fields.raw.destinationAccountTitle ?? '',
          destinationAccountMasked: parsed.fields.raw.destinationAccount ?? '',
          sourceInstitution: n.sourceInstitution,
          evidence: { ...parsed.fields, parserVersion: parsed.parserVersion },
          authentication: {
            verified: true,
            from: auth.from,
            dkim: auth.dkim,
            spf: auth.spf,
            dmarc: auth.dmarc,
          },
          contentDigest,
          status: outcome === 'accepted' ? 'received' : 'needs_review',
          statusReason: reason,
        },
        { now },
      );
      incomingId = incoming._id;
      if (replayed) {
        // Same NayaPay transaction as an earlier email (e.g. a resend). A different
        // amount under the same id is suspicious and goes to review instead.
        const same = incoming.amount === n.amount;
        outcome = same ? 'duplicate' : 'needs_review';
        reason = same ? 'same_transaction' : 'transaction_id_conflict';
      }
    }
    try {
      const [doc] = await PaymentEmail.create(
        [
          {
            gmailMessageId: payload.gmailMessageId,
            gmailThreadId: payload.gmailThreadId ?? null,
            receivedAt,
            subject,
            from: auth.from,
            authentication: auth,
            kind: parsed.kind,
            parserVersion: parsed.parserVersion,
            fields: parsed.fields,
            missingFields: parsed.missingFields,
            problems,
            contentDigest,
            bodyTruncated: payload.bodyTruncated,
            outcome,
            reason,
            incomingPayment: incomingId,
            credential,
          },
        ],
        { session },
      );
      return { doc, replayed: false };
    } catch (error) {
      if (isDuplicateKey(error)) throw writeConflict('Email recorded concurrently');
      throw error;
    }
  });
  return summary(email.doc, email.replayed);
}
