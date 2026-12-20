import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { reservationEvent } from '../automation/events.js';
import { bumpUnits, loadReservation, persist } from '../operations/common.js';
import { applyExtensionInTx } from '../operations/extension.service.js';
import { ExtensionRequest } from '../operations/extensionRequest.model.js';
import {
  inapplicable,
  quoteNow,
  setRequestStatus,
} from '../operations/extensionRequest.service.js';
import { ensureAllocations } from '../operations/lifecycle.js';
import { openOnlineIntent } from '../payments/online.service.js';
import { PaymentIntent } from '../payments/paymentIntent.model.js';
import { releaseAutomation } from './extensionHold.js';
import { getLifecyclePolicy } from './policy.js';

/**
 * Phase 5 — customer self-service extensions, approved without staff when nothing needs
 * judgement:
 *
 *   request (terms shown + accepted by the customer when submitting)
 *     ├─ terms changed / conflict / not possible → stays with the shop (existing flow)
 *     ├─ nothing to pay → applied at once (system)
 *     └─ amount due → online extension payment opens; the extra time is HELD (bounded:
 *        the payment window + grace) so nobody else books it; when the matcher verifies
 *        the money the extension is applied in the same transaction (applyPaidExtension).
 *        Unpaid → the request expires and the hold is released.
 *
 * Every application reuses applyExtensionInTx: fresh quote, availability with the
 * turnaround buffer, unit revision bumps, deterministic ledger keys.
 */

const MINUTE = 60_000;

/** Automates one open request inside the caller's transaction. Returns an outcome. */
export async function automateRequestInTx(session, request, doc, { settings, now = new Date() }) {
  const policy = await getLifecyclePolicy(session);
  if (policy.paused || !policy.extensions.autoApprove) return { outcome: 'manual' };
  if (request.status !== 'pending' || request.payment?.intent) return { outcome: 'unchanged' };
  ensureAllocations(doc);
  if (inapplicable(doc, request, now)) return { outcome: 'manual' };
  const { quote, conflicts } = await quoteNow(doc, request.requestedEndAt, { session, now });
  if (conflicts.length || quote.quoteVersion !== request.quote.quoteVersion) {
    return { outcome: 'manual' };
  }
  if (quote.totalDue === 0) {
    await approveInTx(session, request, doc, quote, { now });
    return { outcome: 'applied' };
  }
  if (!settings?.payee?.title || !settings?.payee?.account) return { outcome: 'manual' };
  const { intent } = await openOnlineIntent(session, doc, {
    purpose: 'extension',
    depositPart: 0,
    chargesPart: quote.totalDue,
    components: [
      { kind: 'extension', amount: quote.totalCharge },
      ...(quote.totalDue > quote.totalCharge
        ? [{ kind: 'late_fee', amount: quote.totalDue - quote.totalCharge }]
        : []),
    ],
    settings,
    actorType: 'system',
    windowMinutes: policy.extensions.paymentHoldMinutes,
    extensionRequest: request._id,
    // A small identification shortfall stays as balance only when a deposit covers it.
    depositHeldAfter: 0,
    now,
  });
  const until = new Date(intent.expiresAt.getTime() + (settings.graceMinutes ?? 0) * MINUTE);
  request.automated = true;
  request.payment = { intent: intent._id, amount: intent.expectedAmount, dueAt: intent.expiresAt };
  request.hold = {
    units: quote.units,
    fromAt: quote.rentFrom,
    toAt: request.requestedEndAt,
    until,
  };
  request.history.push({
    status: 'pending',
    at: now,
    actorType: 'system',
    note: `Online payment of Rs ${intent.expectedAmount} opened; extra time held until ${until.toISOString()}`,
  });
  await request.save({ session });
  await bumpUnits(quote.units, session);
  await reservationEvent(session, 'extension.payment_due', doc, {
    actorType: 'system',
    data: {
      extensionRequest: String(request._id),
      requestedEndAt: request.requestedEndAt,
      amount: intent.expectedAmount,
      holdUntil: intent.expiresAt,
    },
    dedupeKey: `extension.payment_due:${request._id}`,
  });
  await persist(doc, session);
  return { outcome: 'payment_due', intent };
}

async function approveInTx(session, request, doc, quote, { now }) {
  const extension = await applyExtensionInTx(
    session,
    doc,
    { endAt: request.requestedEndAt, quoteVersion: quote.quoteVersion },
    {
      actorType: 'system',
      actor: null,
      idempotencyKey: `request:${request._id}`,
      now,
      // The shop's policy approved it, so the shop's eligibility rules apply.
      rules: 'vendor',
      request: request._id,
      reason: 'Extension approved automatically',
    },
  );
  request.hold = { units: undefined, fromAt: null, toAt: null, until: null };
  request.extension = extension._id;
  request.appliedAt = now;
  request.decidedAt = now;
  setRequestStatus(request, 'approved', {
    at: now,
    actorType: 'system',
    note: 'Approved automatically (available, terms unchanged, paid)',
  });
  await request.save({ session });
  await reservationEvent(session, 'extension.approved_automatically', doc, {
    actorType: 'system',
    data: { extensionRequest: String(request._id), requestedEndAt: request.requestedEndAt },
    dedupeKey: `extension.approved_automatically:${request._id}`,
  });
  await persist(doc, session);
  return extension;
}

/** Customer route helper: automate a request right after it was submitted. */
export function automateRequest(requestId, { settings }) {
  return runTransaction(async (session) => {
    const now = new Date();
    const request = await ExtensionRequest.findById(requestId).session(session);
    if (!request?.open) return { outcome: 'unchanged', request };
    const doc = await loadReservation({ _id: request.reservation }, session);
    const result = await automateRequestInTx(session, request, doc, { settings, now });
    return { ...result, request };
  });
}

async function requestFor(session, intent) {
  if (!intent.extensionRequest) return null;
  return ExtensionRequest.findById(intent.extensionRequest).session(session);
}

/** Why verified extension money cannot approve the extension (→ staff review). */
export async function extensionPaymentProblems(session, doc, intent, now) {
  const request = await requestFor(session, intent);
  if (
    !request ||
    request.status !== 'pending' ||
    String(request.payment?.intent) !== String(intent._id)
  ) {
    return ['extension_already_decided'];
  }
  ensureAllocations(doc);
  if (inapplicable(doc, request, now)) return ['extension_no_longer_possible'];
  const { quote, conflicts } = await quoteNow(doc, request.requestedEndAt, { session, now });
  if (conflicts.length) return ['extension_conflict'];
  if (quote.totalDue !== intent.settlement?.chargesPart) return ['extension_terms_changed'];
  return [];
}

/** Applies the paid extension (called by the matcher inside its confirmation transaction). */
export async function applyPaidExtension(session, doc, intent, now) {
  const request = await requestFor(session, intent);
  if (!request) throw new ApiError(409, 'EXTENSION_NOT_FOUND', 'Extension request not found');
  const { quote } = await quoteNow(doc, request.requestedEndAt, { session, now });
  return approveInTx(session, request, doc, quote, { now });
}

/**
 * Sweep: automates pending requests (e.g. submitted from Flo or while paused), and
 * expires requests that can no longer happen or whose payment window passed.
 */
export async function runExtensionAutomation({ settings, now = new Date(), limit = 100 }) {
  const report = { automated: 0, expired: 0 };
  const open = await ExtensionRequest.find({ open: true }, { _id: 1 })
    .sort({ createdAt: 1 })
    .limit(limit)
    .lean();
  for (const { _id } of open) {
    try {
      const outcome = await runTransaction(async (session) => {
        const request = await ExtensionRequest.findById(_id).session(session);
        if (!request?.open) return null;
        const doc = await loadReservation({ _id: request.reservation }, session);
        ensureAllocations(doc);
        let reason = inapplicable(doc, request, now);
        if (!reason && request.payment?.intent) {
          const intent = await PaymentIntent.findById(request.payment.intent).session(session);
          if (intent && ['expired', 'cancelled'].includes(intent.status)) {
            reason = 'The extension was not paid in time';
          }
        }
        if (reason) {
          await releaseAutomation(session, request, { now, reason });
          setRequestStatus(request, 'expired', { at: now, actorType: 'system', note: reason });
          request.reason = reason;
          await request.save({ session });
          await reservationEvent(session, 'extension.expired', doc, {
            actorType: 'system',
            data: { extensionRequest: String(request._id), reason, endAt: doc.endAt },
            dedupeKey: `extension.expired:${request._id}`,
          });
          await persist(doc, session);
          return 'expired';
        }
        if (request.status === 'pending' && !request.payment?.intent && !request.automated) {
          const result = await automateRequestInTx(session, request, doc, { settings, now });
          if (result.outcome === 'manual') {
            // Decided once: the shop keeps it (no re-evaluation every sweep).
            request.automated = true;
            request.history.push({
              status: 'pending',
              at: now,
              actorType: 'system',
              note: 'Needs the shop: terms changed, another booking conflicts, or online payment is unavailable',
            });
            await request.save({ session });
            return 'manual';
          }
          return result.outcome;
        }
        return null;
      });
      if (outcome === 'expired') report.expired += 1;
      else if (outcome === 'applied' || outcome === 'payment_due') report.automated += 1;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    }
  }
  return report;
}
