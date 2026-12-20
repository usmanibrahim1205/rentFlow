import { BusinessEvent } from './automation.models.js';

/**
 * Event catalogue. Business operations record these inside their own
 * transaction (pass the session), so an event exists exactly when the change
 * committed. Scheduler-generated events (reminder.*, waitlist.available, …)
 * carry a deterministic `dedupeKey` instead.
 */
export const EVENT_TYPES = Object.freeze([
  // reservations
  'reservation.created',
  'reservation.confirmed',
  'reservation.rejected',
  'reservation.cancelled',
  'reservation.expired',
  'reservation.affected',
  'reservation.reassigned',
  // rental lifecycle
  'rental.preparing',
  'rental.ready',
  'rental.checked_out',
  'rental.extended',
  'rental.overdue',
  'rental.missed_pickup',
  'rental.unit_returned',
  'rental.returned',
  'rental.completed',
  // Phase 1: an outstanding completed rental was paid in full (financial settlement).
  'rental.settled',
  // Phase 1: a unit declared lost / stolen / not returned (with evidence), or recovered.
  'rental.unit_lost',
  'rental.unit_recovered',
  // Phase 5/8: exception-driven monitoring.
  'rental.overdue_escalated',
  'extension.approved_automatically',
  'extension.payment_due',
  'extension.expired',
  'attention.substitution_needed',
  // Phase 2: purpose-specific online payments (balance, extension) verified.
  'payment.balance_verified',
  'payment.receipt_missing',
  'payment.deadline_near',
  // Phase 7: a refund is due to the customer and waits for the shop's transfer.
  'refund.due',
  'review.requested',
  // Batch B: extension requests (approval itself is recorded as rental.extended)
  'extension.requested',
  'extension.revised',
  'extension.rejected',
  'extension.withdrawn',
  // Batch B: QR / code-verified handovers (audit; the checkout/return events notify)
  'handover.verified',
  // Batch B: a financial document (invoice, adjustment, refund receipt) was issued
  'document.issued',
  // Batch C: verified reviews and customer–shop messages (no text in event data)
  'review.created',
  'review.responded',
  'message.inquiry',
  'message.unread', // a customer has unread shop messages (one per read episode)
  'message.vendor_unread', // the shop has unread customer messages (one per read episode)
  // inspection and maintenance
  'inspection.passed',
  'inspection.failed',
  'maintenance.opened',
  'maintenance.completed',
  // money
  'payment.recorded',
  // Phase 5: an advance verified from NayaPay + receipt evidence (deposit posted, booking confirmed)
  'payment.verified',
  // Phase 6 reconciliation (customer messages; the payment record keeps the audit).
  'payment.correction_requested',
  'payment.refund_due',
  'payment.refunded',
  'charges.approved',
  'deposit.settled',
  // scheduled
  'reminder.pickup',
  'reminder.return',
  'reminder.overdue',
  'reminder.settlement',
  'reminder.vendor_settlement',
  // waitlist and automation health
  'waitlist.available',
  // Batch A: stock may have grown (unit back in service / added, listing restored)
  'inventory.available',
  'automation.delivery_failures',
  // support requests (Phase 7)
  'support.issue_created',
  'support.issue_responded',
  'support.issue_status_changed',
]);
const KNOWN = new Set(EVENT_TYPES);

const idOf = (value) => (value ? (value._id ?? value) : null);

/**
 * Records one business event. Inside a transaction, pass `session` so the
 * event commits or rolls back with the change that produced it. With a
 * `dedupeKey`, a repeat of the same logical event is ignored (returns null).
 */
export async function recordEvent(
  session,
  { type, reservation, customer, entity, actorType = null, actor = null, data = {}, dedupeKey, at },
) {
  if (!KNOWN.has(type)) throw new Error(`Unknown event type ${type}`);
  const doc = {
    type,
    occurredAt: at ?? new Date(),
    reservation: idOf(reservation),
    customer: idOf(customer),
    entity: entity ? { kind: entity.kind, id: idOf(entity.id) } : { kind: null, id: null },
    actorType,
    actor: idOf(actor),
    data,
    ...(dedupeKey && { dedupeKey }),
    status: 'pending',
  };
  try {
    const [created] = await BusinessEvent.create([doc], session ? { session } : {});
    return created;
  } catch (error) {
    // Only a duplicate of a deduplicated event is ignored. (Inside a
    // transaction this aborts it, so transactional callers never pass a key
    // that may already exist.)
    if (error?.code === 11000 && dedupeKey && !session) return null;
    throw error;
  }
}

/** Reservation-scoped event helper: ids and the minimal payload only. */
export function reservationEvent(
  session,
  type,
  doc,
  { actorType, actor, data = {}, dedupeKey } = {},
) {
  return recordEvent(session, {
    type,
    reservation: doc._id,
    customer: doc.customer,
    entity: { kind: 'reservation', id: doc._id },
    actorType,
    actor,
    data: { reference: doc.reference, ...data },
    dedupeKey,
  });
}
