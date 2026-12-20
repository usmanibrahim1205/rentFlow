import { IncomingPayment } from '../payments/incomingPayment.model.js';
import { approvalFilter, paymentStageFilter } from '../reservations/paymentStage.js';
import { op } from '../../utils/query.js';
import { SupportIssue } from '../support/support.js';
import { reviewCounts } from '../maintenanceIntelligence/intelligence.service.js';
import { Reservation } from '../reservations/reservation.model.js';
import { businessMidnight, nextDay } from '../reservations/time.js';
import { ACTIVE_MAINTENANCE, MaintenanceRecord } from './maintenance.model.js';
import {
  ACTIVE_WAITLIST,
  BusinessEvent,
  NotificationJob,
  WaitlistEntry,
} from '../automation/automation.models.js';
import { HOLD_WARNING_MINUTES } from '../payments/reconciliation.service.js';

/**
 * Vendor work queues. Each is a plain filter over reservations, computed from
 * timestamps and allocation records at read time (no background job needed).
 */
export function queueFilter(queue, now = new Date()) {
  switch (queue) {
    case 'preparation': // confirmed or being prepared, not yet ended
      return { status: op({ $in: ['confirmed', 'preparing'] }), endAt: op({ $gt: now }) };
    case 'pickup':
      return { status: 'ready_for_pickup' };
    case 'returns': // units out with customers (incl. overdue)
      return { status: op({ $in: ['active', 'overdue', 'partially_returned'] }) };
    case 'overdue':
      return {
        $or: [
          { status: 'overdue' },
          { status: op({ $in: ['active', 'partially_returned'] }), endAt: op({ $lte: now }) },
        ],
      };
    case 'inspection': // at least one returned unit waiting for inspection
      return { allocations: op({ $elemMatch: { state: 'returned' } }) };
    case 'attention':
      return { attention: op({ $elemMatch: { resolvedAt: null } }) };
    case 'settlement': // everything back and inspected; ready to settle and complete
      return {
        status: 'awaiting_inspection',
        allocations: op({ $not: { $elemMatch: { state: op({ $nin: ['inspected', 'lost'] }) } } }),
      };
    default:
      return {};
  }
}

const QUEUE_SORT = {
  preparation: { startAt: 1 },
  pickup: { startAt: 1 },
  returns: { endAt: 1 },
  overdue: { endAt: 1 },
  inspection: { updatedAt: 1 },
  attention: { startAt: 1 },
  settlement: { updatedAt: 1 },
};
export const queueSort = (queue) => ({ ...(QUEUE_SORT[queue] ?? { startAt: 1 }), _id: 1 });

const PREVIEW_FIELDS = {
  reference: 1,
  status: 1,
  startAt: 1,
  endAt: 1,
  holdExpiresAt: 1,
  customerSnapshot: 1,
  allocations: 1,
  attention: 1,
  items: 1,
};

/** Operational dashboard: counts and the first few items of every queue. */
export async function vendorDashboard(now = new Date(), previewSize = 5) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now);
  const dayStart = businessMidnight(today);
  const dayEnd = businessMidnight(nextDay(today));

  const extra = {
    // Approval queue: only bookings the shop confirms itself (never prepaid ones).
    pending: approvalFilter(now),
    // Prepaid bookings by payment stage (confirmed automatically by verified money).
    awaitingPayment: paymentStageFilter('awaiting_payment', now),
    verifyingPayment: paymentStageFilter('verifying', now),
    paymentReviewBookings: paymentStageFilter('needs_review', now),
    // Payments in review whose hold ends soon: the shop must decide (holds never auto-extend).
    paymentHoldsEndingSoon: {
      ...paymentStageFilter('needs_review', now),
      holdExpiresAt: op({
        $gt: now,
        $lte: new Date(now.getTime() + HOLD_WARNING_MINUTES * 60_000),
      }),
    },
    pickupsToday: {
      status: op({ $in: ['confirmed', 'preparing', 'ready_for_pickup'] }),
      startAt: op({ $gte: dayStart, $lt: dayEnd }),
    },
    returnsDueToday: {
      status: op({ $in: ['active', 'overdue', 'partially_returned'] }),
      endAt: op({ $gte: dayStart, $lt: dayEnd }),
    },
  };
  const queues = [
    'preparation',
    'pickup',
    'returns',
    'overdue',
    'inspection',
    'attention',
    'settlement',
  ];

  const counts = {};
  const previews = {};
  await Promise.all([
    ...queues.map(async (queue) => {
      const filter = queueFilter(queue, now);
      const [count, items] = await Promise.all([
        Reservation.countDocuments(filter),
        Reservation.find(filter, PREVIEW_FIELDS).sort(queueSort(queue)).limit(previewSize).lean(),
      ]);
      counts[queue] = count;
      previews[queue] = items;
    }),
    ...Object.entries(extra).map(async ([name, filter]) => {
      counts[name] = await Reservation.countDocuments(filter);
    }),
    (async () => {
      counts.maintenance = await MaintenanceRecord.countDocuments({
        status: op({ $in: ACTIVE_MAINTENANCE }),
      });
    })(),
    // Phase 6: automation items that need a person.
    (async () => {
      counts.failedNotifications = await NotificationJob.countDocuments({
        status: op({ $in: ['failed', 'uncertain'] }),
      });
    })(),
    (async () => {
      counts.activeWaitlist = await WaitlistEntry.countDocuments({
        status: op({ $in: ACTIVE_WAITLIST }),
      });
    })(),
    (async () => {
      counts.missedPickups = await Reservation.countDocuments({
        attention: op({ $elemMatch: { type: 'missed_pickup', resolvedAt: null } }),
      });
    })(),
    (async () => {
      counts.automationFailures = await BusinessEvent.countDocuments({ status: 'failed' });
    })(),
    // Phase 8: units meeting the high-priority maintenance review rules.
    (async () => {
      const review = await reviewCounts(now);
      counts.highPriorityMaintenanceReviews = review.high_priority_review ?? 0;
    })(),
    // Phase 7: customer support requests waiting for the shop.
    (async () => {
      counts.openSupportIssues = await SupportIssue.countDocuments({
        status: op({ $in: ['open', 'in_progress'] }),
      });
    })(),
    // Phase 6: payment reconciliation work (verified NayaPay money).
    (async () => {
      const [review, refunds] = await Promise.all([
        IncomingPayment.countDocuments({ status: 'needs_review' }),
        IncomingPayment.countDocuments({ status: 'refund_due' }),
      ]);
      counts.paymentsNeedingReview = review;
      counts.refundsDue = refunds;
    })(),
    (async () => {
      counts.outstandingBalances = await Reservation.countDocuments({
        status: 'completed',
        'completion.financialStatus': 'outstanding',
      });
    })(),
  ]);
  return { now, counts, previews };
}
