import { op } from '../../utils/query.js';
import { NotificationJob } from '../automation/automation.models.js';
import { ExtensionRequest } from '../operations/extensionRequest.model.js';
import { Inspection, needsChargeDecision } from '../operations/inspection.model.js';
import { RefundTask } from '../operations/refundTask.model.js';
import { IncomingPayment } from '../payments/incomingPayment.model.js';
import { PaymentIntent } from '../payments/paymentIntent.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { getLifecyclePolicy } from './policy.js';

/**
 * Phase 8 — the consolidated, exception-driven work queue. Routine rentals advance on
 * their own (autopilot); this lists only what needs a person: physical work (prepare,
 * hand over, inspect), judgement (damage, loss, unresolved substitutions, extension
 * conflicts), money that could not be matched, refunds to send, and failed notices.
 * Mechanical exceptions resolve themselves (attention flags clear when the condition
 * goes away) and disappear from this list without anyone touching them.
 *
 * Read-only and bounded; computed from the live records each time.
 */

const HOUR = 3_600_000;
const LIMIT = 100;

const ATTENTION = {
  unit_unavailable: ['inventory', 'high', 'Allocated unit unavailable'],
  substitution_needed: ['inventory', 'high', 'No equivalent unit to substitute'],
  late_return_risk: ['inventory', 'medium', 'Unit may not be back in time'],
  turnaround_risk: ['inventory', 'medium', 'Tight turnaround'],
  missed_pickup: ['pickup', 'medium', 'Missed pickup'],
  overdue_escalation: ['overdue', 'high', 'Overdue — escalated'],
};

const resRef = (r) => ({
  id: String(r._id),
  reference: r.reference,
  status: r.status,
  customerName: r.customerSnapshot?.fullName ?? '',
});

export async function exceptionQueue(now = new Date()) {
  const policy = await getLifecyclePolicy();
  const items = [];
  const push = (item) => items.push({ autoResolves: false, ...item });

  // 1. Reservation-level flags raised by automation it could not resolve itself.
  const flagged = await Reservation.find(
    { attention: op({ $elemMatch: { resolvedAt: null } }) },
    { reference: 1, status: 1, customerSnapshot: 1, attention: 1, startAt: 1, endAt: 1 },
  )
    .limit(LIMIT)
    .lean();
  for (const r of flagged) {
    for (const flag of r.attention.filter((a) => !a.resolvedAt)) {
      const [group, severity, title] = ATTENTION[flag.type] ?? ['other', 'medium', flag.type];
      push({
        kind: flag.type,
        group,
        severity,
        title,
        detail: flag.message,
        since: flag.detectedAt,
        reservation: resRef(r),
        autoResolves: true,
      });
    }
  }

  // 2. Money that needs a person (unmatched / ambiguous / late payments).
  const incoming = await IncomingPayment.find(
    { status: 'needs_review' },
    { amount: 1, matchDecision: 1, transactionAt: 1, createdAt: 1, senderAccountTitle: 1 },
  )
    .sort({ createdAt: 1 })
    .limit(LIMIT)
    .lean();
  for (const p of incoming) {
    push({
      kind: 'payment_review',
      group: 'payments',
      severity: 'high',
      title: `Payment of Rs ${p.amount} needs review`,
      detail: (p.matchDecision?.reasons ?? []).join(', ').replaceAll('_', ' '),
      since: p.createdAt,
      payment: { id: String(p._id), amount: p.amount, from: p.senderAccountTitle ?? '' },
    });
  }
  const reviewIntents = await PaymentIntent.find(
    { status: 'needs_review', incomingPayment: null },
    { reservation: 1, expectedAmount: 1, reviewReasons: 1, updatedAt: 1, purpose: 1 },
  )
    .limit(LIMIT)
    .lean();
  const intentRes = new Map(
    (
      await Reservation.find(
        { _id: op({ $in: reviewIntents.map((i) => i.reservation) }) },
        { reference: 1, status: 1, customerSnapshot: 1 },
      ).lean()
    ).map((r) => [String(r._id), r]),
  );
  for (const intent of reviewIntents) {
    const r = intentRes.get(String(intent.reservation));
    if (!r) continue;
    push({
      kind: 'payment_intent_review',
      group: 'payments',
      severity: 'high',
      title: `Online payment (${intent.purpose ?? 'advance'}) needs review`,
      detail: (intent.reviewReasons ?? []).join(', ').replaceAll('_', ' '),
      since: intent.updatedAt,
      reservation: resRef(r),
    });
  }

  // 3. Physical work that only staff can do.
  const prepHorizon = new Date(now.getTime() + policy.preparation.leadHours * HOUR);
  const physical = await Reservation.find(
    {
      $or: [
        {
          status: op({ $in: ['confirmed', 'preparing'] }),
          startAt: op({ $lte: prepHorizon }),
          endAt: op({ $gt: now }),
        },
        { status: 'ready_for_pickup', startAt: op({ $lte: new Date(now.getTime() + 2 * HOUR) }) },
        { allocations: op({ $elemMatch: { state: 'returned' } }) },
      ],
    },
    { reference: 1, status: 1, customerSnapshot: 1, allocations: 1, startAt: 1, endAt: 1 },
  )
    .sort({ startAt: 1 })
    .limit(LIMIT)
    .lean();
  for (const r of physical) {
    const allocations = r.allocations ?? [];
    const returned = allocations.filter((a) => a.state === 'returned').length;
    if (returned) {
      push({
        kind: 'inspection_due',
        group: 'inspection',
        severity: 'medium',
        title: `Inspect ${returned} returned unit(s)`,
        detail: 'Confirm condition, function and safety (one step when nothing changed)',
        since: r.endAt,
        reservation: resRef(r),
      });
    }
    if (['confirmed', 'preparing'].includes(r.status)) {
      const left = allocations.filter((a) => a.state === 'allocated').length;
      push({
        kind: 'preparation_due',
        group: 'preparation',
        severity: r.startAt <= new Date(now.getTime() + 2 * HOUR) ? 'high' : 'low',
        title: left ? `Prepare ${left} unit(s)` : 'Preparation',
        detail: 'Physically check and pack the equipment; ready-for-pickup is automatic',
        since: r.startAt,
        reservation: resRef(r),
      });
    }
    if (r.status === 'ready_for_pickup') {
      push({
        kind: 'handover_due',
        group: 'pickup',
        severity: 'low',
        title: 'Hand over to the customer',
        detail: 'Scan the customer’s pickup code; the checkout is prefilled',
        since: r.startAt,
        reservation: resRef(r),
      });
    }
  }

  // 4. Judgement: damage / unpriced missing accessories (auto-charged ones never appear).
  const undecided = await Inspection.find(
    { 'chargeDecision.decision': null },
    { reservation: 1, result: 1, missingAccessories: 1, damageDescription: 1, createdAt: 1 },
  )
    .sort({ createdAt: 1 })
    .limit(LIMIT)
    .lean();
  const chargeable = undecided.filter(needsChargeDecision);
  if (chargeable.length) {
    const byId = new Map(
      (
        await Reservation.find(
          { _id: op({ $in: chargeable.map((i) => i.reservation) }), status: 'awaiting_inspection' },
          { reference: 1, status: 1, customerSnapshot: 1 },
        ).lean()
      ).map((r) => [String(r._id), r]),
    );
    for (const i of chargeable) {
      const r = byId.get(String(i.reservation));
      if (!r) continue;
      push({
        kind: 'charge_decision',
        group: 'damage',
        severity: 'high',
        title:
          i.damageDescription || i.result === 'fail'
            ? 'Decide on damage'
            : 'Decide on missing items',
        detail: i.damageDescription || (i.missingAccessories ?? []).join(', '),
        since: i.createdAt,
        reservation: resRef(r),
      });
    }
  }

  // 5. Extension requests the automation handed to the shop (conflict / changed terms).
  const extensions = await ExtensionRequest.find(
    { open: true, status: 'pending', 'payment.intent': null },
    { reservation: 1, reference: 1, requestedEndAt: 1, createdAt: 1, automated: 1 },
  )
    .limit(LIMIT)
    .lean();
  for (const e of extensions) {
    push({
      kind: 'extension_decision',
      group: 'extensions',
      severity: 'medium',
      title: 'Extension request needs a decision',
      detail: e.automated
        ? 'Another booking conflicts, the terms changed, or online payment is unavailable'
        : 'Waiting for the automatic check',
      since: e.createdAt,
      reservation: { id: String(e.reservation), reference: e.reference },
      extensionRequest: String(e._id),
    });
  }

  // 6. Refunds to send (a person makes the transfer, then records it).
  const refunds = await RefundTask.find({ status: 'due' })
    .sort({ createdAt: 1 })
    .limit(LIMIT)
    .lean();
  for (const t of refunds) {
    push({
      kind: 'refund_due',
      group: 'refunds',
      severity: now - t.createdAt > 3 * 24 * HOUR ? 'high' : 'medium',
      title: `Send refund of Rs ${t.total}`,
      detail: [
        t.deposit && `deposit Rs ${t.deposit}`,
        t.overpayment && `overpayment Rs ${t.overpayment}`,
      ]
        .filter(Boolean)
        .join(' + '),
      since: t.createdAt,
      reservation: { id: String(t.reservation), reference: t.reference },
      refundTask: String(t._id),
    });
  }

  // 7. Notifications that could not be delivered (last 7 days).
  const failed = await NotificationJob.find(
    {
      status: op({ $in: ['failed', 'uncertain'] }),
      updatedAt: op({ $gte: new Date(now.getTime() - 7 * 24 * HOUR) }),
    },
    { template: 1, channel: 1, status: 1, reservation: 1, updatedAt: 1, lastError: 1 },
  )
    .sort({ updatedAt: -1 })
    .limit(50)
    .lean();
  for (const j of failed) {
    push({
      kind: 'notification_failed',
      group: 'communication',
      severity: 'low',
      title: `${j.channel} notice ${j.status}: ${j.template.replaceAll('_', ' ')}`,
      detail: typeof j.lastError === 'string' ? j.lastError : (j.lastError?.message ?? ''),
      since: j.updatedAt,
      reservation: j.reservation ? { id: String(j.reservation) } : null,
    });
  }

  const rank = { high: 0, medium: 1, low: 2 };
  items.sort(
    (a, b) => rank[a.severity] - rank[b.severity] || new Date(a.since) - new Date(b.since),
  );
  const counts = {};
  for (const i of items) counts[i.group] = (counts[i.group] ?? 0) + 1;
  return { paused: policy.paused, generatedAt: now, counts, total: items.length, items };
}
