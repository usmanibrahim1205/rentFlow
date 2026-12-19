import { op } from '../../../../utils/query.js';
import { EquipmentUnit } from '../../../inventory/unit.model.js';
import { blockingFilter, overlapFilter } from '../../../reservations/availability.js';
import { Reservation } from '../../../reservations/reservation.model.js';
import { pkt } from '../../common.js';
import {
  blocked,
  fingerprint,
  needs,
  period,
  rentalByReference,
  reservationLines,
  reservationLink,
  statusLabel,
  text,
} from '../common.js';

/**
 * Rental request decisions — executed by the EXISTING `reservations.confirm` / `reject`
 * (status transition, allocation re-validation, statusHistory, lifecycle event → n8n).
 */

/** Read-only availability check of the units allocated at request time. */
async function allocationCheck(doc, now) {
  const units = await EquipmentUnit.find(
    { _id: op({ $in: doc.allocatedUnits ?? [] }) },
    { assetCode: 1, status: 1 },
  ).lean();
  const outOfService = units.filter((u) => u.status !== 'available').map((u) => u.assetCode);
  const missing = (doc.allocatedUnits ?? []).length - units.length;
  const clashes = await Reservation.find(
    {
      _id: op({ $ne: doc._id }),
      allocatedUnits: op({ $in: doc.allocatedUnits ?? [] }),
      ...overlapFilter(doc.startAt, doc.endAt),
      ...blockingFilter(now),
    },
    { reference: 1, status: 1, startAt: 1, endAt: 1 },
  )
    .limit(5)
    .lean();
  return {
    ok: outOfService.length === 0 && missing === 0 && clashes.length === 0,
    outOfService,
    missing,
    clashes: clashes.map((c) => ({
      label: c.reference,
      detail: `${statusLabel(c.status)} · ${period(c)}`,
    })),
  };
}

const decisionState = async (doc, now) =>
  fingerprint({
    status: doc.status,
    hold: doc.holdExpiresAt,
    units: (doc.allocatedUnits ?? []).map(String),
    pricing: doc.pricing?.totalPayable,
    available: (await allocationCheck(doc, now)).ok,
  });

async function loadPending(reference, now, { approving = false } = {}) {
  const doc = await rentalByReference(reference);
  if (!doc)
    return needs(
      'reference',
      `No rental has the reference "${text(reference, 20)}". Ask the vendor to check it.`,
    );
  if (doc.status !== 'pending_confirmation')
    return blocked(
      'NOT_PENDING',
      `${doc.reference} is not awaiting approval: it is "${statusLabel(doc.status)}".`,
    );
  // Prepaid bookings are confirmed only by verified money, never approved by hand or by Flo.
  if (doc.payment?.mode === 'prepaid')
    return blocked(
      'PAYMENT_BOOKING',
      `${doc.reference} is a prepaid booking: it confirms automatically once its advance payment is verified. Payment problems are handled in Payments.`,
    );
  // The small-deposit manual path needs the advance recorded, which only the shop can check.
  if (approving && doc.payment?.mode === 'manual' && (doc.payment.advanceRequired ?? 0) > 0)
    return blocked(
      'ADVANCE_REQUIRED',
      `${doc.reference} needs its advance of Rs ${doc.payment.advanceRequired} recorded: confirm it from the reservation page after checking the money.`,
    );
  if (doc.holdExpiresAt && doc.holdExpiresAt <= now)
    return blocked(
      'HOLD_EXPIRED',
      `The request ${doc.reference} expired at ${pkt(doc.holdExpiresAt)} before it was approved. The customer must submit a new request.`,
    );
  return { doc };
}

function basePreview(doc, now) {
  const minutesLeft = doc.holdExpiresAt
    ? Math.round((doc.holdExpiresAt.getTime() - now.getTime()) / 60000)
    : null;
  return {
    facts: [
      { label: 'Rental', value: doc.reference },
      { label: 'Customer', value: text(doc.customerSnapshot?.fullName, 80) },
      { label: 'Pickup', value: pkt(doc.startAt) },
      { label: 'Return', value: pkt(doc.endAt) },
      { label: 'Status', value: statusLabel(doc.status) },
      ...(doc.holdExpiresAt ? [{ label: 'Request expires', value: pkt(doc.holdExpiresAt) }] : []),
      ...(doc.customerNotes
        ? [{ label: 'Customer note', value: text(doc.customerNotes, 300) }]
        : []),
    ],
    items: { title: 'Equipment and assigned units', rows: reservationLines(doc) },
    money: [
      { label: 'Rental charge', amount: doc.pricing?.rentalSubtotal ?? 0 },
      { label: 'Refundable deposit', amount: doc.pricing?.depositTotal ?? 0 },
      { label: 'Total payable', amount: doc.pricing?.totalPayable ?? 0, strong: true },
    ],
    warnings:
      minutesLeft !== null && minutesLeft <= 30
        ? [`This request expires in about ${Math.max(minutesLeft, 0)} minutes.`]
        : [],
    links: [reservationLink(doc)],
  };
}

const target = (doc) => ({
  type: 'reservation',
  id: String(doc._id),
  reference: doc.reference,
  label: `${doc.reference} · ${text(doc.customerSnapshot?.fullName, 60)}`,
});

async function recoverDecision(proposal, ctx, to) {
  const doc = await Reservation.findById(proposal.params.reservationId).lean();
  if (!doc) return null;
  if (doc.status === 'pending_confirmation') return { applied: false };
  const last = doc.statusHistory?.at(-1);
  if (
    doc.status === to &&
    String(last?.actor) === String(ctx.user._id) &&
    proposal.claimedAt &&
    last.at >= proposal.claimedAt
  )
    return { applied: true, result: decisionResult(doc, to) };
  return null;
}

const decisionResult = (doc, to) => ({
  message:
    to === 'confirmed'
      ? `${doc.reference} is approved. The customer is notified through the usual confirmation message.`
      : `${doc.reference} is rejected. The customer is notified with your reason.`,
  reservationStatus: statusLabel(doc.status),
  links: [reservationLink(doc)],
});

export const approveRental = {
  kind: 'approve_rental',
  label: 'Approve rental request',
  confirmLabel: 'Approve request',
  async prepare({ reference, note = '' }, ctx) {
    const loaded = await loadPending(reference, ctx.now, { approving: true });
    if (!loaded.doc) return loaded;
    const { doc } = loaded;
    const check = await allocationCheck(doc, ctx.now);
    if (!check.ok) {
      return blocked(
        'ALLOCATION_INVALID',
        `The units assigned to ${doc.reference} are no longer free for this period${
          check.outOfService.length ? ` (${check.outOfService.join(', ')} out of service)` : ''
        }. It cannot be approved as is; reject it or open the rental to resolve it.`,
        { conflicts: check.clashes },
      );
    }
    const preview = basePreview(doc, ctx.now);
    return {
      ready: {
        subject: `reservation:${doc._id}:decision`,
        target: target(doc),
        params: { reservationId: String(doc._id), note: text(note, 500) },
        preview: {
          ...preview,
          title: `Approve rental request ${doc.reference}`,
          facts: [...preview.facts, { label: 'Availability', value: 'All assigned units free' }],
          ...(note && { notes: [{ label: 'Approval note', body: text(note, 500) }] }),
          effects: [
            'The request becomes an approved booking; the assigned units stay reserved.',
            'The customer receives the usual approval message (their notification choices apply).',
            'No payment is recorded and preparation does not start automatically.',
          ],
        },
        baseline: await decisionState(doc, ctx.now),
      },
    };
  },
  async state(proposal) {
    const doc = await Reservation.findById(proposal.params.reservationId);
    return doc ? decisionState(doc, new Date()) : 'gone';
  },
  async execute(proposal, ctx) {
    const doc = await ctx.services.reservations.confirm(proposal.params.reservationId, ctx.user, {
      note: proposal.params.note ?? '',
    });
    return decisionResult(doc, 'confirmed');
  },
  recover: (proposal, ctx) => recoverDecision(proposal, ctx, 'confirmed'),
};

export const rejectRental = {
  kind: 'reject_rental',
  label: 'Reject rental request',
  confirmLabel: 'Reject request',
  tone: 'danger',
  async prepare({ reference, reason }, ctx) {
    const clean = text(reason, 500);
    if (clean.length < 3)
      return needs(
        'reason',
        'A rejection needs a reason the customer will see. Ask the vendor for it.',
      );
    const loaded = await loadPending(reference, ctx.now);
    if (!loaded.doc) return loaded;
    const { doc } = loaded;
    const preview = basePreview(doc, ctx.now);
    return {
      ready: {
        subject: `reservation:${doc._id}:decision`,
        target: target(doc),
        params: { reservationId: String(doc._id), reason: clean },
        preview: {
          ...preview,
          title: `Reject rental request ${doc.reference}`,
          notes: [{ label: 'Reason shown to the customer', body: clean }],
          effects: [
            'The request is rejected and its assigned units are released.',
            'The customer is notified with this reason.',
            'This cannot be undone; the customer would need to send a new request.',
          ],
        },
        baseline: await decisionState(doc, ctx.now),
      },
    };
  },
  async state(proposal) {
    const doc = await Reservation.findById(proposal.params.reservationId);
    return doc ? decisionState(doc, new Date()) : 'gone';
  },
  async execute(proposal, ctx) {
    const doc = await ctx.services.reservations.reject(proposal.params.reservationId, ctx.user, {
      reason: proposal.params.reason,
    });
    return decisionResult(doc, 'rejected');
  },
  recover: (proposal, ctx) => recoverDecision(proposal, ctx, 'rejected'),
};
