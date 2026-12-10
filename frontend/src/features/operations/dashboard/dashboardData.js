import { BUSINESS_TIME_ZONE } from '../../../lib/time.js';

/**
 * Pure helpers for the vendor overview (Phase R1). Everything here derives
 * from real API responses — `/vendor/dashboard`, `/vendor/analytics/overview`
 * and `/vendor/reservations` — and never invents a figure.
 */

export const queueHref = (name) => `/vendor/reservations?queue=${name}&status=all`;

export const PERIODS = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
  { value: '90d', label: 'Last 90 days' },
];
// 30 days by default: a steady window with a like-for-like comparison, even early in a month.
export const DEFAULT_PERIOD = '30d';
export const periodOf = (value) =>
  PERIODS.some((p) => p.value === value) ? value : DEFAULT_PERIOD;

/** Today's business date in Karachi, "YYYY-MM-DD". */
export const businessToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE }).format(now);

const longDay = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: BUSINESS_TIME_ZONE,
});
export const formatLongDay = (date = new Date()) => longDay.format(date);

const hourOf = new Intl.DateTimeFormat('en-GB', {
  hour: 'numeric',
  hourCycle: 'h23',
  timeZone: BUSINESS_TIME_ZONE,
});

/** "Good morning" / "Good afternoon" / "Good evening" in business time. */
export function greeting(now = new Date()) {
  const hour = Number(hourOf.format(now));
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

const clock = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: BUSINESS_TIME_ZONE,
});
/** "10:00 AM" in business time. */
export const formatClock = (value) => (value ? clock.format(new Date(value)) : '—');

/**
 * "Requires attention": every alert type the dashboard API reports, shown only
 * when non-zero, with a severity that matches its actual urgency.
 *   danger  — something has already gone wrong with a customer or the system
 *   warning — at risk; act soon to prevent a problem
 *   info    — a follow-up that is waiting, not failing
 */
export function attentionItems(c) {
  if (!c) return [];
  return [
    {
      key: 'overdue',
      count: c.overdue,
      text: 'overdue rental(s)',
      description: 'Equipment was not returned by the scheduled time. Contact the customer.',
      severity: 'danger',
      to: queueHref('overdue'),
    },
    {
      key: 'attention',
      count: c.attention,
      text: 'reservation(s) at risk',
      description: 'A booked unit is unavailable for the requested period. Reassign or reschedule.',
      severity: 'warning',
      to: queueHref('attention'),
    },
    {
      key: 'missedPickups',
      count: c.missedPickups ?? 0,
      text: 'missed pickup(s)',
      description: 'The customer did not collect on time. Follow up or release the booking.',
      severity: 'warning',
      to: '/vendor/automation?tab=missed',
    },
    {
      key: 'failedNotifications',
      count: c.failedNotifications ?? 0,
      text: 'failed notification(s)',
      description: 'Customer messages could not be delivered. Review and resend.',
      severity: 'warning',
      to: '/vendor/automation?tab=delivery&status=attention',
    },
    {
      key: 'automationFailures',
      count: c.automationFailures ?? 0,
      text: 'automation error(s)',
      description: 'A background task failed and needs a person to review it.',
      severity: 'danger',
      to: '/vendor/automation',
    },
    {
      key: 'highPriorityMaintenanceReviews',
      count: c.highPriorityMaintenanceReviews ?? 0,
      text: 'high-priority maintenance review(s)',
      description: 'Usage or damage history suggests these units need a check.',
      severity: 'warning',
      to: '/vendor/maintenance?tab=health&classification=high_priority_review',
    },
    {
      key: 'openSupportIssues',
      count: c.openSupportIssues ?? 0,
      text: 'open support request(s)',
      description: 'Customers are waiting for a reply.',
      severity: 'info',
      to: '/vendor/support',
    },
    {
      key: 'outstandingBalances',
      count: c.outstandingBalances,
      text: 'closed rental(s) with a balance owed',
      description: 'Completed rentals with unpaid charges. Record the payment.',
      severity: 'info',
      to: '/vendor/reservations?status=completed',
    },
  ].filter((item) => item.count > 0);
}

const PICKUP_STATUSES = ['confirmed', 'preparing', 'ready_for_pickup'];
const RETURN_STATUSES = ['active', 'overdue', 'partially_returned'];

/**
 * Today's pickups and returns from the reservations overlapping today. Uses
 * the same rules as the dashboard API's `pickupsToday` / `returnsDueToday`
 * counts (status set + start/end inside today in business time), so the
 * schedule and the counts agree.
 */
export function scheduleFor(reservations, today) {
  const isToday = (value) => value && businessToday(new Date(value)) === today;
  const entries = [];
  for (const r of reservations ?? []) {
    if (PICKUP_STATUSES.includes(r.status) && isToday(r.startAt)) {
      entries.push({ key: `${r.id}-pickup`, kind: 'pickup', at: r.startAt, reservation: r });
    }
    if (RETURN_STATUSES.includes(r.status) && isToday(r.endAt)) {
      entries.push({ key: `${r.id}-return`, kind: 'return', at: r.endAt, reservation: r });
    }
  }
  return entries.sort((a, b) => new Date(a.at) - new Date(b.at));
}

/** "2 × Sound system" or "Sound system + 2 more". */
export function itemsSummary(items = []) {
  if (!items.length) return 'Reservation';
  const [first, ...rest] = items;
  const name = first.equipment?.name ?? first.equipmentName ?? 'Equipment';
  const head = first.quantity > 1 ? `${first.quantity} × ${name}` : name;
  return rest.length ? `${head} + ${rest.length} more` : head;
}

const dayLabel = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const dayLong = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const utcDate = (iso) => new Date(`${iso}T00:00:00Z`);

/**
 * Revenue chart buckets from the analytics daily trend (net charges assessed
 * per business day). Up to 31 days are drawn as days; longer periods are
 * grouped into 7-day weeks ending on the last day, so the newest bucket is
 * always complete-to-date and highlighted.
 */
export function revenueBuckets(trend = []) {
  const days = trend.map((d) => ({ date: d.date, value: d.chargesAssessed ?? 0 }));
  if (days.length <= 31) {
    return days.map((d) => ({
      key: d.date,
      label: dayLabel.format(utcDate(d.date)),
      tooltipLabel: dayLong.format(utcDate(d.date)),
      value: d.value,
    }));
  }
  const buckets = [];
  for (let end = days.length; end > 0; end -= 7) {
    const slice = days.slice(Math.max(0, end - 7), end);
    const from = slice[0].date;
    const to = slice.at(-1).date;
    buckets.unshift({
      key: from,
      label: dayLabel.format(utcDate(from)),
      tooltipLabel: `Week of ${dayLabel.format(utcDate(from))} – ${dayLong.format(utcDate(to))}`,
      value: slice.reduce((sum, d) => sum + d.value, 0),
    });
  }
  return buckets;
}
