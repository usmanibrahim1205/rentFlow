import { ApiError } from '../../../utils/ApiError.js';
import { op } from '../../../utils/query.js';
import { balancesAsOf } from '../../analytics/analytics.service.js';
import { Reservation } from '../../reservations/reservation.model.js';
import { VENDOR_ROUTES } from '../blocks.js';
import { dataText, itemsSummary, pkt, preparationProgress } from '../common.js';
import { addDays, dayBounds, karachiToday } from '../periods.js';
import { createRequestContext } from '../service.js';
import { executeBusinessTool } from '../tools/index.js';
import { interpretFacts } from './interpret.js';
import { BusinessInsight } from './models.js';
import { capacityOutlook, maintenanceConflicts } from './shortages.js';

/**
 * Batch AI-4 — the AI Daily Business Briefing.
 *
 * Facts are deterministic: the `needsAttention` business tool (= the vendor dashboard's own
 * queue counts), today's pickups/returns for the Asia/Karachi calendar day, the analytics
 * service's outstanding balances, and the shared capacity / maintenance checks. Prioritised
 * recommendations are derived from those facts by fixed rules. Gemini only re-orders and
 * explains those recommendations and writes a short summary (validated, grounded figures);
 * if it is unavailable the deterministic briefing is shown as is. The result is cached per
 * Karachi day; a refresh recomputes it under a short lease (no duplicate model calls).
 */

export const BRIEFING_LEASE_MS = 60_000;
export const REFRESH_COOLDOWN_MS = 60_000;
const PICKUP_STATUSES = ['confirmed', 'preparing', 'ready_for_pickup'];
const OUT_STATUSES = ['active', 'overdue', 'partially_returned'];

const row = (r) => ({
  reference: r.reference,
  customer: dataText(r.customerSnapshot?.fullName, 50),
  equipment: itemsSummary(r, 3),
  status: r.status,
  time: pkt(
    r.status === 'pending_confirmation' || PICKUP_STATUSES.includes(r.status) ? r.startAt : r.endAt,
  ),
  link: VENDOR_ROUTES.reservation(String(r._id)),
});

/** Every deterministic figure of the briefing for one Karachi day. */
export async function briefingFacts(now = new Date()) {
  const day = karachiToday(now);
  const [start, end] = dayBounds(day);
  const ctx = createRequestContext({ user: null, env: {}, now });
  const attention = await executeBusinessTool({ name: 'needsAttention', args: {} }, ctx);
  if (!attention.ok) throw new Error('needsAttention failed');
  const c = attention.data.counts;
  const fields = {
    reference: 1,
    customerSnapshot: 1,
    items: 1,
    status: 1,
    startAt: 1,
    endAt: 1,
    allocations: 1,
  };
  const [pickups, returns, toPrepare, balances, capacity, conflicts] = await Promise.all([
    Reservation.find(
      { status: op({ $in: PICKUP_STATUSES }), startAt: op({ $gte: start, $lt: end }) },
      fields,
    )
      .sort({ startAt: 1 })
      .limit(8)
      .lean(),
    Reservation.find(
      { status: op({ $in: OUT_STATUSES }), endAt: op({ $gte: start, $lt: end }) },
      fields,
    )
      .sort({ endAt: 1 })
      .limit(8)
      .lean(),
    Reservation.find(
      {
        status: op({ $in: ['confirmed', 'preparing'] }),
        startAt: op({ $lt: dayBounds(addDays(day, 2))[0] }),
      },
      fields,
    )
      .sort({ startAt: 1 })
      .limit(8)
      .lean(),
    balancesAsOf(now),
    capacityOutlook({ now, days: 7 }),
    maintenanceConflicts({ now, days: 7 }),
  ]);
  return {
    day,
    asOf: pkt(now),
    timeZone: 'Asia/Karachi',
    counts: {
      pickupsToday: c.pickupsToday,
      returnsDueToday: c.returnsDueToday,
      pickupsTomorrow: c.pickupsTomorrow,
      rentalsToPrepare: c.rentalsToPrepare,
      readyForPickup: c.readyForPickup,
      pendingRequests: c.pendingRequests,
      paymentsNeedingReview: c.paymentsNeedingReview ?? 0,
      refundsDue: c.refundsDue ?? 0,
      pendingExtensionRequests: c.pendingExtensionRequests,
      overdueRentals: c.overdueRentals,
      returnsToInspect: c.returnsToInspect,
      openMaintenance: c.openMaintenance,
      notificationsNeedingReview: c.notificationsNeedingReview,
    },
    money: {
      outstandingReceivables: balances.outstandingReceivables,
      rentalsWithBalance: balances.reservationsWithBalance,
      completedWithUnpaidBalance: c.completedWithUnpaidBalance,
    },
    pickups: pickups.map(row),
    returns: returns.map(row),
    preparation: toPrepare.map((r) => ({
      ...row(r),
      time: pkt(r.startAt),
      progress: preparationProgress(r),
    })),
    pending: (attention.data.pending ?? []).slice(0, 5),
    overdue: (attention.data.overdue ?? []).slice(0, 5),
    shortages: capacity.rows.filter((r) => r.level !== 'fully_booked').slice(0, 6),
    fullyBooked: capacity.rows.filter((r) => r.level === 'fully_booked').slice(0, 6),
    maintenanceConflicts: conflicts.rows.slice(0, 6),
  };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const rs = (n) => `Rs ${Number(n).toLocaleString('en-US')}`;

/** Fixed-rule recommendations, most urgent first. Only issues present in the facts. */
export function briefingRecommendations(f) {
  const out = [];
  const add = (key, priority, title, detail, link) =>
    out.push({ key, priority, title, detail, link });
  const c = f.counts;
  if (c.overdueRentals > 0)
    add(
      'overdue',
      'high',
      `Follow up ${plural(c.overdueRentals, 'overdue rental')}`,
      'Contact the customers and arrange the returns; overdue equipment blocks later bookings.',
      VENDOR_ROUTES.reservations('queue=overdue'),
    );
  if (f.maintenanceConflicts.length)
    add(
      'maintenance_conflicts',
      'high',
      `Resolve ${plural(f.maintenanceConflicts.length, 'booking')} holding units in maintenance`,
      `${f.maintenanceConflicts.map((r) => r.reference).join(', ')}: reassign a unit or finish the repair before pickup.`,
      VENDOR_ROUTES.maintenance(),
    );
  const short = f.shortages.filter((s) => s.level === 'shortage');
  if (short.length)
    add(
      'shortages',
      'high',
      `Confirmed bookings exceed stock for ${plural(short.length, 'item')}`,
      short
        .map((s) => `${s.equipment}: ${s.committedPeak} needed, ${s.inServiceUnits} in service`)
        .join('; '),
      VENDOR_ROUTES.inventory(),
    );
  const unprepared = f.preparation.filter(
    (p) => (p.progress?.prepared ?? 0) < (p.progress?.total ?? 0),
  );
  if (c.rentalsToPrepare > 0)
    add(
      'preparation',
      c.pickupsToday > 0 ? 'high' : 'medium',
      `Prepare ${plural(c.rentalsToPrepare, 'rental')} before pickup`,
      unprepared.length
        ? `Next: ${unprepared
            .slice(0, 3)
            .map((p) => `${p.reference} (${p.time})`)
            .join(', ')}.`
        : 'Mark the assigned units as prepared.',
      VENDOR_ROUTES.reservations('queue=preparation'),
    );
  if (c.pendingRequests > 0)
    add(
      'pending',
      'medium',
      `Decide ${plural(c.pendingRequests, 'pending request')}`,
      'Requests are held only until their hold expires.',
      VENDOR_ROUTES.reservations('payment=approval'),
    );
  // Prepaid bookings confirm themselves; only payments a person must decide are listed.
  if (c.paymentsNeedingReview > 0)
    add(
      'payments',
      'medium',
      `Review ${plural(c.paymentsNeedingReview, 'payment')}`,
      'Verified NayaPay money that could not be matched to a booking automatically.',
      VENDOR_ROUTES.payments('review'),
    );
  if (c.refundsDue > 0)
    add(
      'refunds',
      'medium',
      `Send ${plural(c.refundsDue, 'refund')}`,
      'Payments marked to be returned to the customer. Record each refund once it is sent.',
      VENDOR_ROUTES.payments('refunds'),
    );
  if (c.pendingExtensionRequests > 0)
    add(
      'extensions',
      'medium',
      `Decide ${plural(c.pendingExtensionRequests, 'extension request')}`,
      'Customers are waiting for an answer before their return time.',
      VENDOR_ROUTES.reservations(),
    );
  const potential = f.shortages.filter((s) => s.level === 'potential_shortage');
  if (potential.length)
    add(
      'potential_shortages',
      'medium',
      `Check stock before approving requests for ${plural(potential.length, 'item')}`,
      potential
        .map((s) => `${s.equipment}: ${s.requestedPeak} requested, ${s.inServiceUnits} in service`)
        .join('; '),
      VENDOR_ROUTES.inventory(),
    );
  if (c.returnsDueToday > 0)
    add(
      'returns',
      'medium',
      `Expect ${plural(c.returnsDueToday, 'return')} today`,
      'Have inspection ready so units can go back into service.',
      VENDOR_ROUTES.reservations('queue=returns'),
    );
  if (c.returnsToInspect > 0)
    add(
      'inspection',
      'medium',
      `Inspect ${plural(c.returnsToInspect, 'returned rental')}`,
      'Inspected units become available again.',
      VENDOR_ROUTES.reservations('queue=inspection'),
    );
  if (f.money.outstandingReceivables > 0)
    add(
      'outstanding',
      'low',
      `Collect ${rs(f.money.outstandingReceivables)} outstanding`,
      `${plural(f.money.rentalsWithBalance, 'rental')} have an unpaid balance (deposits are not included).`,
      VENDOR_ROUTES.reservations(),
    );
  if (c.notificationsNeedingReview > 0)
    add(
      'notifications',
      'low',
      `Review ${plural(c.notificationsNeedingReview, 'notification')} that failed`,
      'Customers may not have received them.',
      VENDOR_ROUTES.automation(),
    );
  const counts = {
    overdue: c.overdueRentals,
    maintenance_conflicts: f.maintenanceConflicts.length,
    shortages: short.length,
    preparation: c.rentalsToPrepare,
    pending: c.pendingRequests,
    payments: c.paymentsNeedingReview,
    refunds: c.refundsDue,
    extensions: c.pendingExtensionRequests,
    potential_shortages: potential.length,
    returns: c.returnsDueToday,
    inspection: c.returnsToInspect,
    outstanding: f.money.rentalsWithBalance,
    notifications: c.notificationsNeedingReview,
  };
  return out.map((r) => ({ ...r, count: counts[r.key] ?? 0 }));
}

/** Deterministic text used when the AI interpretation is unavailable. */
export function fallbackSummary(f, recs) {
  const c = f.counts;
  const headline = recs.length
    ? `${plural(recs.filter((r) => r.priority === 'high').length, 'urgent item')} and ${plural(recs.length, 'action')} today.`
    : 'Nothing needs attention right now.';
  const summary = `Today: ${plural(c.pickupsToday, 'pickup')}, ${plural(c.returnsDueToday, 'return')}, ${plural(c.pendingRequests, 'pending request')}, ${plural(c.overdueRentals, 'overdue rental')}.`;
  return { headline, summary };
}

const SYSTEM =
  "You write the morning operations briefing for staff of an equipment rental shop in Pakistan. Use ONLY the facts provided. Order the candidate recommendation keys by urgency for today (overdue equipment, bookings at risk and today's pickups first) and give each a one-sentence reason grounded in the facts. Never invent issues, figures, customers or equipment; never claim anything was done; no forecasts. Plain, concise English. Call publish_insight once.";

/** The view returned to the dashboard and Flo (facts + merged interpretation). */
export function briefingView(doc, now = new Date()) {
  if (!doc?.facts) return null;
  const f = doc.facts;
  const recs = briefingRecommendations(f);
  const ai = doc.interpretation;
  const fb = fallbackSummary(f, recs);
  let ordered = recs;
  if (ai?.priorities?.length) {
    const byKey = new Map(recs.map((r) => [r.key, r]));
    const chosen = ai.priorities
      .filter((p) => byKey.has(p.key))
      .map((p) => ({ ...byKey.get(p.key), reason: p.reason }));
    ordered = [...chosen, ...recs.filter((r) => !chosen.some((x) => x.key === r.key))];
  }
  return {
    day: f.day,
    generatedAt: doc.generatedAt,
    source: doc.source,
    fallbackReason: doc.fallbackReason ?? null,
    stale: f.day !== karachiToday(now),
    headline: ai?.headline ?? fb.headline,
    summary: ai?.summary ?? fb.summary,
    recommendations: ordered,
    facts: f,
  };
}

export function createBriefingService({ env, provider }) {
  /** Generates (or returns the cached) briefing for today. */
  async function get(user, { refresh = false, trigger = 'visit', now = new Date() } = {}) {
    const key = karachiToday(now);
    const cached = await BusinessInsight.findOne({ kind: 'briefing', key }).lean();
    if (cached?.generatedAt && !refresh)
      return { briefing: briefingView(cached, now), cached: true };
    if (cached?.generatedAt && refresh && now - cached.generatedAt < REFRESH_COOLDOWN_MS)
      return { briefing: briefingView(cached, now), cached: true, throttled: true };
    // Lease: exactly one generation at a time per day (dashboard visits and refresh clicks).
    const leased = await BusinessInsight.findOneAndUpdate(
      {
        kind: 'briefing',
        key,
        $or: [{ busyUntil: null }, { busyUntil: op({ $lte: now }) }],
      },
      { $set: { busyUntil: new Date(now.getTime() + BRIEFING_LEASE_MS) }, $inc: { generation: 1 } },
      { upsert: true, returnDocument: 'after' },
    )
      .lean()
      .catch((error) => (error?.code === 11000 ? null : Promise.reject(error)));
    if (!leased) {
      if (cached?.generatedAt)
        return { briefing: briefingView(cached, now), cached: true, inProgress: true };
      throw new ApiError(
        409,
        'BRIEFING_IN_PROGRESS',
        'The briefing is being prepared. Try again in a moment.',
      );
    }
    try {
      const facts = await briefingFacts(now);
      const recs = briefingRecommendations(facts);
      const ai = await interpretFacts({
        provider,
        env,
        user,
        feature: 'business_briefing',
        system: SYSTEM,
        facts: {
          ...facts,
          recommendations: recs.map(({ key, priority, title, detail }) => ({
            key,
            priority,
            title,
            detail,
          })),
        },
        candidateKeys: recs.map((r) => r.key),
      });
      const doc = await BusinessInsight.findOneAndUpdate(
        { _id: leased._id, generation: leased.generation },
        {
          $set: {
            facts,
            interpretation: ai.interpretation,
            source: ai.source,
            fallbackReason: ai.fallbackReason,
            model: ai.model ?? null,
            generatedAt: new Date(),
            generatedBy: user?._id ?? null,
            trigger,
            busyUntil: null,
          },
        },
        { returnDocument: 'after' },
      ).lean();
      return {
        briefing: briefingView(
          doc ?? {
            ...leased,
            facts,
            interpretation: ai.interpretation,
            source: ai.source,
            generatedAt: new Date(),
          },
          now,
        ),
        cached: false,
      };
    } catch (error) {
      await BusinessInsight.updateOne(
        { _id: leased._id, generation: leased.generation },
        { $set: { busyUntil: null } },
      );
      throw error;
    }
  }

  return { get };
}
