import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { customerReservation } from '../reservations/serializers.js';
import { automateRequest } from '../autopilot/extensions.js';
import { requestQuoteView } from '../operations/extensionRequest.service.js';
import { customerSummary } from '../operations/serializers.js';
import { durationLabel } from './proposals.js';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Batch AI-1 — confirmed rental actions in Flo.
 *
 * The model can only PREPARE an action (a tool). Preparing re-uses the existing services to
 * check that the action is allowed right now and to compute its exact terms (an extension
 * quote, revised terms, what a cancellation affects). The result is stored here, bound to
 * the session customer and the conversation, versioned (hash of the exact terms) and
 * short-lived. Only the customer's explicit click — a CSRF-protected API request, never a
 * model tool — executes it:
 *
 *   ownership (session) → open + unexpired → echoed version matches → atomic claim
 *   (one executor; concurrent or repeated clicks replay) → the EXISTING service call
 *   (cancelByCustomer / extensionRequests.submit / extensionRequests.accept), which
 *   re-checks every business rule inside its own transaction and records the same
 *   lifecycle event as the manual action (→ outbox → n8n / in-app notifications).
 *
 * Changed terms at execution produce a NEW proposal that needs a new confirmation. Every
 * step is appended to the record's audit trail.
 */

export const ACTION_TTL_MS = 10 * 60_000;
/** A claim older than this is considered abandoned (crash) and may be retried. */
export const ACTION_LEASE_MS = 60_000;
export const ACTION_KINDS = Object.freeze([
  'cancel_reservation',
  'request_extension',
  'accept_extension_revision',
]);
export const ACTION_STATUSES = Object.freeze([
  'proposed',
  'executing',
  'executed',
  'cancelled',
  'expired',
  'superseded',
  'failed',
]);

const auditSchema = new mongoose.Schema(
  {
    at: { type: Date, required: true },
    event: { type: String, required: true },
    detail: { type: String, default: '' },
  },
  { _id: false },
);

const actionSchema = new mongoose.Schema(
  {
    customer: { type: ObjectId, ref: 'User', required: true },
    conversation: { type: ObjectId, ref: 'AiConversation', default: null },
    kind: { type: String, enum: ACTION_KINDS, required: true },
    reference: { type: String, required: true },
    // Exact parameters the service will be called with (server-derived, never model numbers).
    params: { type: Mixed, default: {} },
    // What the confirmation card shows (server-built).
    summary: { type: Mixed, required: true },
    version: { type: String, required: true },
    status: { type: String, enum: ACTION_STATUSES, default: 'proposed' },
    expiresAt: { type: Date, required: true },
    // Server-generated: replays of the same confirmation never act twice.
    idempotencyKey: { type: String, required: true },
    claimedAt: { type: Date, default: null },
    result: { type: Mixed, default: null },
    failure: {
      type: new mongoose.Schema({ code: String, message: String }, { _id: false }),
      default: null,
    },
    supersededBy: { type: ObjectId, default: null },
    audit: { type: [auditSchema], default: [] },
  },
  { timestamps: true },
);
actionSchema.index({ customer: 1, conversation: 1, status: 1 });
// Kept for audit longer than proposals; the reservation records stay regardless.
actionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 });

export const AiActionProposal =
  mongoose.models.AiActionProposal ?? mongoose.model('AiActionProposal', actionSchema);

const PKT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const pkt = (value) => (value ? `${PKT.format(new Date(value))} PKT` : null);
const text = (value, max = 200) => String(value ?? '').slice(0, max);

const versionOf = (kind, reference, params, summary) =>
  createHash('sha256').update(JSON.stringify({ kind, reference, params, summary })).digest('hex');

function effectiveStatus(doc, now) {
  return doc.status === 'proposed' && doc.expiresAt <= now ? 'expired' : doc.status;
}

/** Card data for one action (live status). */
export function actionView(doc, now = new Date()) {
  const status = effectiveStatus(doc, now);
  return {
    id: String(doc._id),
    kind: doc.kind,
    reference: doc.reference,
    status,
    confirmable: status === 'proposed',
    version: doc.version,
    expiresAt: doc.expiresAt,
    summary: doc.summary,
    result: doc.result ?? null,
    failure: doc.failure?.code ? { code: doc.failure.code, message: doc.failure.message } : null,
  };
}

const NOT_OPEN = {
  executed: 'This action was already carried out.',
  executing: 'This action is being carried out. Please wait a moment.',
  cancelled: 'You dismissed this action. Ask Flo again if you still want it.',
  superseded: 'These terms were replaced by newer ones. Please review the latest card.',
  expired: 'This confirmation expired. Ask Flo to check again.',
  failed: 'This action could not be completed. Ask Flo to check the rental again.',
};

const notOpen = (status) =>
  new ApiError(409, 'ACTION_NOT_OPEN', NOT_OPEN[status] ?? 'This action is closed.', [{ status }]);

const linesOf = (view) => view.items.map((i) => `${i.quantity} × ${text(i.equipment.name, 80)}`);

export function createRentalActionService({
  reservations,
  extensions,
  extensionRequests,
  finance,
  payments = null,
}) {
  const owned = async (user, id) => {
    if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Action not found');
    // Same 404 whether it does not exist or belongs to someone else.
    const doc = await AiActionProposal.findOne({ _id: id, customer: user._id });
    if (!doc) throw ApiError.notFound('Action not found');
    return doc;
  };

  // ---- preparation: business rules checked with the existing services ------------------

  async function cancelTerms(user, reference, reason, now) {
    const reservation = await reservations.getForCustomer(user, reference); // 404 if not own
    const view = customerReservation(reservation, now);
    if (!view.canCancel) {
      const started = new Date(view.startAt) <= now;
      throw new ApiError(
        409,
        'CANCELLATION_NOT_ALLOWED',
        ['cancelled', 'rejected', 'expired', 'completed'].includes(view.status)
          ? `This rental is already ${view.status.replaceAll('_', ' ')}; there is nothing to cancel.`
          : started
            ? 'Rentals can only be cancelled online before they start. Contact the shop for help.'
            : `A ${view.status.replaceAll('_', ' ')} rental cannot be cancelled online. Contact the shop for help.`,
        [{ status: view.status }],
      );
    }
    let paid;
    try {
      paid = customerSummary((await finance.customerView(user, reference, now)).summary).paid ?? 0;
    } catch {
      paid = 0;
    }
    return {
      params: { reason: text(reason, 300) },
      summary: {
        title: `Cancel ${view.status === 'pending_confirmation' ? 'rental request' : 'booking'} ${view.reference}`,
        reference: view.reference,
        status: view.status,
        period: `${pkt(view.startAt)} → ${pkt(view.endAt)}`,
        items: linesOf(view),
        rentalCharge: view.pricing.rentalSubtotal,
        refundableDeposit: view.pricing.depositTotal,
        paid,
        effects: [
          'The reservation is cancelled and its equipment is released for other customers.',
          paid > 0
            ? 'You have recorded payments on this rental. Refunds are handled by the shop under its policy — Flo cannot promise a refund.'
            : 'No payment is recorded on this rental.',
          'This cannot be undone. A new request would need fresh availability.',
        ],
      },
    };
  }

  async function extensionTerms(user, reference, endAt) {
    const open = (await extensionRequests.listForCustomer(user, reference)).find((r) =>
      ['pending', 'awaiting_customer'].includes(r.status),
    );
    if (open) {
      throw new ApiError(
        409,
        'EXTENSION_REQUEST_OPEN',
        open.status === 'awaiting_customer'
          ? 'This rental already has an extension request with revised terms waiting for your answer.'
          : 'This rental already has an extension request waiting for the shop’s decision.',
        [{ status: open.status }],
      );
    }
    // The existing quotation: own rental, active, not overdue, valid new end, policy snapshot.
    const { quote } = await extensions.quote(
      { customer: user._id, reference },
      { endAt },
      { actorType: 'customer' },
    );
    if (!quote.available) {
      throw new ApiError(
        409,
        'EXTENSION_CONFLICT',
        'The equipment is booked by another customer for part of that time. Choose an earlier return time.',
      );
    }
    return {
      params: { endAt: new Date(quote.toEndAt).toISOString(), quoteVersion: quote.quoteVersion },
      summary: {
        title: `Request an extension for ${reference}`,
        reference,
        currentReturnTime: pkt(quote.fromEndAt),
        newReturnTime: pkt(quote.toEndAt),
        additionalTime: durationLabel(quote.additionalHours),
        lines: quote.lines.map((l) => ({
          name: text(l.equipmentName ?? l.equipment?.name, 80),
          quantity: l.quantity,
          charge: l.charge,
        })),
        totalCharge: quote.totalCharge,
        depositChange: 0,
        effects: [
          'If the extra time is free and the price is unchanged, it is approved automatically — right away when nothing is due, otherwise once your online payment is verified (the time is held briefly while you pay).',
          'Otherwise the shop reviews the request; if it revises the price, Flo shows you the new terms to accept or decline.',
          'Your refundable deposit does not change.',
        ],
      },
    };
  }

  async function revisionTerms(user, reference, requestId) {
    const requests = await extensionRequests.listForCustomer(user, reference);
    const request = requestId
      ? requests.find((r) => String(r._id) === requestId)
      : requests.find((r) => r.status === 'awaiting_customer');
    if (!request) {
      throw new ApiError(
        409,
        'NO_REVISED_TERMS',
        'There are no revised extension terms waiting for your answer on this rental.',
      );
    }
    if (request.status !== 'awaiting_customer' || !request.revisedQuote) {
      throw new ApiError(
        409,
        'NO_REVISED_TERMS',
        request.status === 'pending'
          ? 'The shop has not decided on this extension request yet.'
          : `This extension request is ${request.status.replaceAll('_', ' ')}.`,
        [{ status: request.status }],
      );
    }
    const q = requestQuoteView(request.revisedQuote);
    const original = requestQuoteView(request.quote);
    return {
      params: { requestId: String(request._id), quoteVersion: q.quoteVersion },
      summary: {
        title: `Accept the revised extension for ${reference}`,
        reference,
        newReturnTime: pkt(q.toEndAt),
        additionalTime: durationLabel(q.additionalHours),
        originalCharge: original.totalCharge,
        totalCharge: q.totalCharge,
        lateFees: q.lateFees ?? null,
        totalDue: q.totalDue,
        depositChange: 0,
        effects: [
          'Accepting applies the extension with the revised terms the shop offered.',
          'Your refundable deposit does not change.',
        ],
      },
    };
  }

  /** Prepares (never executes) an action for the session customer. Throws ApiError. */
  async function prepare(
    user,
    { conversation = null, kind, reference, endAt, reason = '', requestId = null },
    now = new Date(),
  ) {
    let terms;
    if (kind === 'cancel_reservation') terms = await cancelTerms(user, reference, reason, now);
    else if (kind === 'request_extension') {
      terms = await extensionTerms(user, reference, endAt);
    } else if (kind === 'accept_extension_revision') {
      terms = await revisionTerms(user, reference, requestId);
    } else throw ApiError.validation([{ path: 'kind', message: 'Unknown action' }]);

    const doc = await AiActionProposal.create({
      customer: user._id,
      conversation,
      kind,
      reference,
      params: terms.params,
      summary: terms.summary,
      version: versionOf(kind, reference, terms.params, terms.summary),
      expiresAt: new Date(now.getTime() + ACTION_TTL_MS),
      idempotencyKey: `ai-action-${randomBytes(24).toString('hex')}`,
      audit: [{ at: now, event: 'prepared', detail: kind }],
    });
    // Only the newest card for the same action on the same rental stays confirmable.
    await AiActionProposal.updateMany(
      {
        customer: user._id,
        conversation,
        kind,
        reference,
        status: 'proposed',
        _id: op({ $ne: doc._id }),
      },
      {
        $set: { status: 'superseded', supersededBy: doc._id },
        $push: { audit: { at: now, event: 'superseded', detail: String(doc._id) } },
      },
    );
    return doc;
  }

  // ---- execution: explicit customer confirmation --------------------------------------

  async function finish(doc, set, event, detail = '') {
    return AiActionProposal.findOneAndUpdate(
      { _id: doc._id },
      { $set: set, $push: { audit: { at: new Date(), event, detail: text(detail, 200) } } },
      { returnDocument: 'after' },
    );
  }

  async function execute(user, doc) {
    const p = doc.params ?? {};
    if (doc.kind === 'cancel_reservation') {
      try {
        const updated = await reservations.cancelByCustomer(user, doc.reference, {
          reason: p.reason || 'Cancelled by the customer in Flo',
        });
        return {
          reference: updated.reference,
          reservationStatus: updated.status,
          message: `${updated.reference} is cancelled.`,
        };
      } catch (error) {
        // A previous attempt of THIS action may have committed before a crash.
        if (error?.code === 'INVALID_STATUS_TRANSITION') {
          const current = await reservations.getForCustomer(user, doc.reference);
          const last = current.statusHistory?.at(-1);
          if (
            current.status === 'cancelled' &&
            last?.actorType === 'customer' &&
            doc.claimedAt &&
            last.at >= doc.createdAt
          ) {
            return {
              reference: current.reference,
              reservationStatus: 'cancelled',
              message: `${current.reference} is cancelled.`,
            };
          }
        }
        throw error;
      }
    }
    if (doc.kind === 'request_extension') {
      const { request, replayed } = await extensionRequests.submit(
        user,
        doc.reference,
        { endAt: new Date(p.endAt), quoteVersion: p.quoteVersion, note: '' },
        { idempotencyKey: doc.idempotencyKey },
      );
      // Phase 5: the same automation as the web form — available, unchanged and priced →
      // approved now (nothing due) or a payment opens with the extra time held.
      let current = request;
      if (!replayed) {
        try {
          ({ request: current } = await automateRequest(request._id, { settings: payments }));
        } catch (error) {
          if (!(error instanceof ApiError)) throw error; // the sweep retries; the shop decides
        }
      }
      current ??= request;
      const paymentDue = current.status === 'pending' && current.payment?.amount > 0;
      return {
        reference: doc.reference,
        requestStatus: current.status,
        paymentDue: paymentDue ? current.payment.amount : 0,
        paymentDeadline: paymentDue ? pkt(current.payment.dueAt) : null,
        message:
          current.status === 'applied'
            ? `The extension for ${doc.reference} is approved. Your new return time is ${pkt(current.requestedEndAt)}.`
            : paymentDue
              ? `The extra time is held for you. Pay Rs ${current.payment.amount} online from the rental page by ${pkt(current.payment.dueAt)} and the extension is approved automatically once the payment is verified.`
              : `Extension request sent for ${doc.reference}. The shop will review it.`,
      };
    }
    const result = await extensionRequests.accept(user, doc.reference, p.requestId, {
      quoteVersion: p.quoteVersion,
    });
    if (result.outcome === 'revised') {
      const error = new ApiError(409, 'QUOTE_CHANGED', 'The terms changed again.');
      throw error;
    }
    if (result.outcome === 'expired') {
      throw new ApiError(409, 'REQUEST_EXPIRED', text(result.reason) || 'The request expired.');
    }
    return {
      reference: doc.reference,
      requestStatus: result.request.status,
      reservationStatus: result.reservation?.status ?? null,
      newReturnTime: pkt(result.reservation?.endAt),
      message: `The extension for ${doc.reference} is applied with the revised terms.`,
    };
  }

  /** Changed terms → a fresh proposal for the same action (needs a new confirmation). */
  async function reprepare(user, doc, now) {
    try {
      const next = await prepare(
        user,
        {
          conversation: doc.conversation,
          kind: doc.kind,
          reference: doc.reference,
          endAt: doc.params?.endAt ? new Date(doc.params.endAt) : undefined,
          reason: doc.params?.reason ?? '',
          requestId: doc.params?.requestId ?? null,
        },
        now,
      );
      await finish(doc, { status: 'superseded', supersededBy: next._id }, 'terms_changed');
      return next;
    } catch {
      return null;
    }
  }

  async function confirm(user, id, { version }) {
    const now = new Date();
    const doc = await owned(user, id);
    const status = effectiveStatus(doc, now);
    if (status === 'executed') return { action: doc, replayed: true };
    const stale = doc.status === 'executing' && doc.claimedAt <= new Date(now - ACTION_LEASE_MS);
    if (status === 'executing' && !stale) {
      throw new ApiError(409, 'ACTION_IN_PROGRESS', NOT_OPEN.executing, [{ status }]);
    }
    if (status !== 'proposed' && !stale) {
      if (status === 'expired' && doc.status === 'proposed') {
        await AiActionProposal.updateOne(
          { _id: doc._id, status: 'proposed' },
          { $set: { status: 'expired' }, $push: { audit: { at: now, event: 'expired' } } },
        );
      }
      throw notOpen(status);
    }
    if (version !== doc.version) {
      throw new ApiError(
        409,
        'ACTION_MISMATCH',
        'This confirmation does not match the terms shown. Please review the card again.',
      );
    }
    // Atomic claim: exactly one request executes; the others replay or wait.
    const claimed = await AiActionProposal.findOneAndUpdate(
      {
        _id: doc._id,
        customer: user._id,
        version,
        $or: [
          { status: 'proposed', expiresAt: op({ $gt: now }) },
          { status: 'executing', claimedAt: op({ $lte: new Date(now - ACTION_LEASE_MS) }) },
        ],
      },
      {
        $set: { status: 'executing', claimedAt: now },
        $push: { audit: { at: now, event: 'confirmed', detail: 'customer click' } },
      },
      { returnDocument: 'after' },
    );
    if (!claimed) {
      const current = await owned(user, id);
      if (current.status === 'executed') return { action: current, replayed: true };
      throw new ApiError(409, 'ACTION_IN_PROGRESS', NOT_OPEN.executing, [
        { status: current.status },
      ]);
    }

    let result;
    try {
      result = await execute(user, claimed);
    } catch (error) {
      const code = error?.code ?? 'ERROR';
      if (['QUOTE_CHANGED'].includes(code)) {
        const next = await reprepare(user, claimed, now);
        if (next) {
          throw new ApiError(
            409,
            'ACTION_CHANGED',
            'The terms changed since this card was shown. Please review the updated terms.',
            [{ action: actionView(next, now) }],
          );
        }
      }
      if (error instanceof ApiError && error.statusCode === 503) {
        // Transient contention: release the claim so the customer can simply retry.
        await finish(claimed, { status: 'proposed', claimedAt: null }, 'retryable_failure', code);
      } else {
        await finish(
          claimed,
          {
            status: 'failed',
            failure: { code, message: text(error?.message ?? 'Failed') },
          },
          'failed',
          code,
        );
      }
      throw error;
    }
    const done = await finish(
      claimed,
      { status: 'executed', result, failure: null },
      'executed',
      result.message,
    );
    return { action: done, replayed: false };
  }

  async function dismiss(user, id) {
    const doc = await owned(user, id);
    const now = new Date();
    const updated = await AiActionProposal.findOneAndUpdate(
      { _id: doc._id, status: 'proposed', expiresAt: op({ $gt: now }) },
      {
        $set: { status: 'cancelled' },
        $push: { audit: { at: now, event: 'dismissed' } },
      },
      { returnDocument: 'after' },
    );
    if (!updated) throw notOpen(effectiveStatus(await owned(user, id), now));
    return updated;
  }

  /** Stored cards → their live state (executed, expired…), own records only. */
  async function hydrate(user, messages) {
    const ids = messages
      .map((m) => m.structured?.actionProposal?.id)
      .filter((v) => v && mongoose.isValidObjectId(v));
    if (!ids.length) return messages;
    const docs = await AiActionProposal.find({ _id: op({ $in: ids }), customer: user._id });
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    const now = new Date();
    return messages.map((m) => {
      const id = m.structured?.actionProposal?.id;
      if (!id) return m;
      const doc = byId.get(id);
      const plain = typeof m.toObject === 'function' ? m.toObject() : m;
      return {
        ...plain,
        structured: {
          ...plain.structured,
          actionProposal: doc
            ? actionView(doc, now)
            : { ...plain.structured.actionProposal, status: 'expired', confirmable: false },
        },
      };
    });
  }

  async function closeForConversation(user, conversation) {
    await AiActionProposal.updateMany(
      { customer: user._id, conversation, status: 'proposed' },
      { $set: { status: 'cancelled' }, $push: { audit: { at: new Date(), event: 'closed' } } },
    );
  }

  return { prepare, confirm, dismiss, get: owned, hydrate, closeForConversation };
}
