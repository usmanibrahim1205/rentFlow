import { op } from '../../utils/query.js';
import { NotificationJob } from './automation.models.js';
import { Reservation } from '../reservations/reservation.model.js';
import { effectiveStatus } from '../operations/lifecycle.js';
import { financialSummary } from '../operations/common.js';
import { recordEvent } from './events.js';
import { getAutomationSettings } from './settings.js';
import { runScheduledBriefing } from '../businessAi/intelligence/runtime.js';
import { getLifecyclePolicy } from '../autopilot/policy.js';
import { runContextualReminders } from '../autopilot/contextualReminders.js';

/**
 * Reminder scheduling. Reminders are not stored ahead of time: each run looks
 * at reservations whose reminder moment has arrived and records a reminder
 * event with a DETERMINISTIC key that includes the moment it refers to, e.g.
 * `pickup:<reservation>:<startAt>`. Consequences:
 *
 * - restarts and concurrent workers cannot duplicate a reminder (unique key);
 * - an extension changes `endAt`, so the return reminder is re-planned for the
 *   new time automatically, and the old one is suppressed at delivery;
 * - a reminder whose moment passed more than `maxDelayMinutes` ago is skipped,
 *   so prolonged downtime never releases a backlog of stale reminders;
 * - delivery re-checks eligibility (cancelled, checked out, returned…).
 *
 * Booked inside a reminder window: no separate reminder — the confirmation
 * (or checkout / extension) message already states the time.
 */

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const PRE_CHECKOUT = ['confirmed', 'preparing', 'ready_for_pickup'];

const historyAt = (doc, to) =>
  [...(doc.statusHistory ?? [])].reverse().find((h) => h.to === to)?.at ?? null;

async function emit(type, doc, { dedupeKey, data = {} }) {
  const created = await recordEvent(null, {
    type,
    reservation: doc._id,
    customer: doc.customer,
    entity: { kind: 'reservation', id: doc._id },
    actorType: 'system',
    data: { reference: doc.reference, ...data },
    dedupeKey,
  });
  return created ? 1 : 0;
}

/** Pickup reminders (customer) and "preparation not started" alerts (vendor). */
async function pickupReminders(now, r) {
  if (!r.pickupReminders) return 0;
  const lead = r.pickupHoursBefore * HOUR;
  const docs = await Reservation.find(
    {
      status: op({ $in: PRE_CHECKOUT }),
      startAt: op({ $gt: now, $lte: new Date(now.getTime() + lead) }),
    },
    { reference: 1, customer: 1, status: 1, startAt: 1, statusHistory: 1 },
  ).lean();
  let count = 0;
  for (const doc of docs) {
    const remindAt = doc.startAt.getTime() - lead;
    if (now.getTime() - remindAt > r.maxDelayMinutes * MINUTE) continue; // stale
    const confirmedAt = historyAt(doc, 'confirmed');
    if (confirmedAt && confirmedAt.getTime() >= remindAt) continue; // confirmation already said it
    count += await emit('reminder.pickup', doc, {
      dedupeKey: `pickup:${doc._id}:${doc.startAt.toISOString()}`,
      data: { needsPreparation: doc.status === 'confirmed' },
    });
  }
  return count;
}

async function returnReminders(now, r) {
  if (!r.returnReminders) return 0;
  const lead = r.returnHoursBefore * HOUR;
  const docs = await Reservation.find(
    {
      status: op({ $in: ['active', 'partially_returned'] }),
      endAt: op({ $gt: now, $lte: new Date(now.getTime() + lead) }),
    },
    { reference: 1, customer: 1, endAt: 1, checkout: 1, extensions: 1 },
  ).lean();
  let count = 0;
  for (const doc of docs) {
    const remindAt = doc.endAt.getTime() - lead;
    if (now.getTime() - remindAt > r.maxDelayMinutes * MINUTE) continue;
    const lastTold = Math.max(
      doc.checkout?.at?.getTime() ?? 0,
      ...(doc.extensions ?? []).map((e) => e.at.getTime()),
    );
    if (lastTold >= remindAt) continue; // checkout / extension message already said it
    count += await emit('reminder.return', doc, {
      dedupeKey: `return:${doc._id}:${doc.endAt.toISOString()}`,
    });
  }
  return count;
}

/** Overdue: the first notice is the rental.overdue event; then one per repeat period. */
async function overdueReminders(now, r, cap) {
  if (!r.overdueReminders) return 0;
  const repeat = r.overdueRepeatHours * HOUR;
  const docs = await Reservation.find(
    {
      $or: [
        { status: 'overdue' },
        { status: op({ $in: ['active', 'partially_returned'] }), endAt: op({ $lte: now }) },
      ],
    },
    { reference: 1, customer: 1, endAt: 1, status: 1, allocations: 1 },
  ).lean();
  let count = 0;
  for (const doc of docs) {
    if (effectiveStatus(doc, now) !== 'overdue') continue;
    const n = Math.floor((now.getTime() - doc.endAt.getTime()) / repeat);
    if (n < 1) continue;
    // Phase 1: bounded — after `cap` repeats the case is escalated to staff instead.
    if (cap > 0 && n > cap) continue;
    const slot = doc.endAt.getTime() + n * repeat;
    if (now.getTime() - slot > r.maxDelayMinutes * MINUTE) continue;
    count += await emit('reminder.overdue', doc, {
      dedupeKey: `overdue:${doc._id}:${doc.endAt.toISOString()}:${n}`,
    });
  }
  return count;
}

/** Customer balance reminders (completed with money owed) and vendor settlement alerts. */
async function settlementReminders(now, r, cap) {
  if (!r.settlementReminders) return 0;
  const repeat = r.settlementRepeatHours * HOUR;
  const due = (anchor) => {
    const n = Math.floor((now.getTime() - anchor.getTime()) / repeat);
    if (n < 1) return null;
    return now.getTime() - (anchor.getTime() + n * repeat) <= r.maxDelayMinutes * MINUTE ? n : null;
  };
  let count = 0;
  const owing = await Reservation.find({
    status: 'completed',
    'completion.financialStatus': 'outstanding',
  }).limit(500);
  for (const doc of owing) {
    const n = due(doc.completion.at);
    if (n === null) continue;
    if (cap > 0 && n > cap) continue; // bounded: no endless balance reminders
    const { balance } = await financialSummary(doc);
    if (balance <= 0) continue;
    count += await emit('reminder.settlement', doc, {
      dedupeKey: `settlement:${doc._id}:${n}`,
      data: { balance },
    });
  }
  const waiting = await Reservation.find(
    {
      status: 'awaiting_inspection',
      allocations: op({ $not: { $elemMatch: { state: op({ $ne: 'inspected' }) } } }),
    },
    { reference: 1, customer: 1, allocations: 1 },
  )
    .limit(500)
    .lean();
  for (const doc of waiting) {
    const returned = doc.allocations.map((a) => a.returnedAt).filter(Boolean);
    if (returned.length === 0) continue;
    const n = due(new Date(Math.max(...returned.map((d) => d.getTime()))));
    if (n === null) continue;
    count += await emit('reminder.vendor_settlement', doc, {
      dedupeKey: `vsettle:${doc._id}:${n}`,
    });
  }
  return count;
}

/** Daily vendor alert when deliveries failed (or are uncertain) in the last 24 h. */
async function deliveryFailureAlert(now) {
  const count = await NotificationJob.countDocuments({
    status: op({ $in: ['failed', 'uncertain'] }),
    updatedAt: op({ $gt: new Date(now.getTime() - 24 * HOUR) }),
  });
  if (count === 0) return 0;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now);
  const created = await recordEvent(null, {
    type: 'automation.delivery_failures',
    actorType: 'system',
    data: { count },
    dedupeKey: `delivery_failures:${day}`,
  });
  return created ? 1 : 0;
}

export async function runReminders({ now = new Date() } = {}) {
  const { reminders } = await getAutomationSettings();
  const { monitoring } = await getLifecyclePolicy();
  const cap = monitoring.maxRepeatReminders;
  const counts = {
    pickup: await pickupReminders(now, reminders),
    return: await returnReminders(now, reminders),
    overdue: await overdueReminders(now, reminders, cap),
    settlement: await settlementReminders(now, reminders, cap),
    // Phase 8: contextual reminders (missing receipt, payment deadline, refunds, reviews).
    contextual: await runContextualReminders(now),
    deliveryFailures: await deliveryFailureAlert(now),
    // Batch AI-4: at most one daily briefing per Karachi day (when enabled and due).
    dailyBriefing: await runScheduledBriefing(now),
  };
  return counts;
}
