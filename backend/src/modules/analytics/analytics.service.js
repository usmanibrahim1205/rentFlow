import { op } from '../../utils/query.js';
import { Category } from '../inventory/category.model.js';
import { Equipment } from '../inventory/equipment.model.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { LedgerEntry } from '../operations/ledger.model.js';
import { MaintenanceRecord } from '../operations/maintenance.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { User } from '../users/user.model.js';
import { WaitlistEntry } from '../automation/automation.models.js';
import { change, datesOf, percent } from './period.js';

/**
 * Deterministic vendor analytics (Phase 8). Every figure is computed from the
 * authoritative records — ledger entries, reservations and their allocation /
 * status history, physical units, maintenance records and waitlist entries.
 * Nothing here is estimated by AI. Definitions: docs/ANALYTICS.md.
 *
 * Money: whole rupees from the append-only ledger. Charges assessed ≠ cash
 * collected ≠ outstanding balances ≠ refundable deposits; deposits are never
 * revenue, and a deposit applied to charges is a settlement, not a new charge.
 */

const HOUR = 3_600_000;
const TZ = 'Asia/Karachi';
export const CHARGE_TYPES = [
  'rental_charge',
  'extension_charge',
  'late_fee',
  'damage_charge',
  'missing_accessory_charge',
  'adjustment_charge',
];
const round1 = (n) => Math.round(n * 10) / 10;
const hours = (ms) => round1(ms / HOUR);

// ---- financial -------------------------------------------------------------------------

export async function ledgerTotals(start, end, reservationIds = null) {
  const match = {
    createdAt: { $gte: start, $lt: end },
    ...(reservationIds && { reservation: { $in: reservationIds } }),
  };
  const rows = await LedgerEntry.aggregate([
    { $match: match },
    { $group: { _id: '$type', amount: { $sum: '$amount' }, count: { $sum: 1 } } },
  ]);
  return Object.fromEntries(rows.map((r) => [r._id, r.amount]));
}

/** Balances and deposits held per reservation as of `end` (snapshot). */
export async function balancesAsOf(end) {
  const signed = {
    $switch: {
      branches: [
        { case: { $in: ['$type', CHARGE_TYPES] }, then: '$amount' },
        { case: { $eq: ['$type', 'adjustment_credit'] }, then: { $multiply: ['$amount', -1] } },
        {
          case: { $in: ['$type', ['rental_payment', 'deposit_deduction']] },
          then: { $multiply: ['$amount', -1] },
        },
        { case: { $eq: ['$type', 'refund'] }, then: '$amount' },
      ],
      default: 0,
    },
  };
  const depositSigned = {
    $switch: {
      branches: [
        { case: { $eq: ['$type', 'deposit_collected'] }, then: '$amount' },
        {
          case: { $in: ['$type', ['deposit_deduction', 'deposit_refund']] },
          then: { $multiply: ['$amount', -1] },
        },
      ],
      default: 0,
    },
  };
  const [row] = await LedgerEntry.aggregate([
    { $match: { createdAt: { $lt: end } } },
    {
      $group: { _id: '$reservation', balance: { $sum: signed }, deposit: { $sum: depositSigned } },
    },
    {
      $group: {
        _id: null,
        outstanding: { $sum: { $cond: [{ $gt: ['$balance', 0] }, '$balance', 0] } },
        reservationsWithBalance: { $sum: { $cond: [{ $gt: ['$balance', 0] }, 1, 0] } },
        customerCredit: {
          $sum: { $cond: [{ $lt: ['$balance', 0] }, { $multiply: ['$balance', -1] }, 0] },
        },
        depositsHeld: { $sum: '$deposit' },
      },
    },
  ]);
  return {
    outstandingReceivables: row?.outstanding ?? 0,
    reservationsWithBalance: row?.reservationsWithBalance ?? 0,
    customerCreditBalances: row?.customerCredit ?? 0,
    depositsHeld: row?.depositsHeld ?? 0,
  };
}

export function financialFrom(t) {
  const v = (type) => t[type] ?? 0;
  const gross = CHARGE_TYPES.reduce((s, type) => s + v(type), 0);
  return {
    chargesAssessed: {
      rental: v('rental_charge'),
      extensions: v('extension_charge'),
      lateFees: v('late_fee'),
      damage: v('damage_charge'),
      missingAccessories: v('missing_accessory_charge'),
      adjustmentCharges: v('adjustment_charge'),
      adjustmentCredits: v('adjustment_credit'),
      net: gross - v('adjustment_credit'),
    },
    collections: {
      paymentsReceived: v('rental_payment'),
      refundsPaid: v('refund'),
      netCashCollected: v('rental_payment') - v('refund'),
      settledFromDeposits: v('deposit_deduction'),
    },
    deposits: {
      collected: v('deposit_collected'),
      refunded: v('deposit_refund'),
      appliedToCharges: v('deposit_deduction'),
    },
  };
}

export async function financialAnalytics(period) {
  const [current, previous, snapshot, prevSnapshot, trendRows] = await Promise.all([
    ledgerTotals(period.start, period.end),
    ledgerTotals(period.previous.start, period.previous.end),
    balancesAsOf(period.end),
    balancesAsOf(period.previous.end),
    LedgerEntry.aggregate([
      { $match: { createdAt: { $gte: period.start, $lt: period.end } } },
      {
        $group: {
          _id: {
            day: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: TZ } },
            type: '$type',
          },
          amount: { $sum: '$amount' },
        },
      },
    ]),
  ]);
  const now = financialFrom(current);
  const before = financialFrom(previous);
  const byDay = new Map();
  for (const r of trendRows) {
    const day = byDay.get(r._id.day) ?? {};
    day[r._id.type] = r.amount;
    byDay.set(r._id.day, day);
  }
  return {
    ...now,
    snapshotAtPeriodEnd: snapshot,
    comparison: {
      netChargesAssessed: change(now.chargesAssessed.net, before.chargesAssessed.net),
      netCashCollected: change(
        now.collections.netCashCollected,
        before.collections.netCashCollected,
      ),
      depositsCollected: change(now.deposits.collected, before.deposits.collected),
      outstandingReceivables: change(
        snapshot.outstandingReceivables,
        prevSnapshot.outstandingReceivables,
      ),
    },
    trend: datesOf(period.from, period.to).map((date) => {
      const d = financialFrom(byDay.get(date) ?? {});
      return {
        date,
        chargesAssessed: d.chargesAssessed.net,
        cashCollected: d.collections.netCashCollected,
        depositsCollected: d.deposits.collected,
      };
    }),
  };
}

// ---- rental activity ---------------------------------------------------------------------

const OPEN_PRE = ['confirmed', 'preparing', 'ready_for_pickup'];

export async function rentalCounts(start, end) {
  const range = { $gte: start, $lt: end };
  const [created, transitions, completed, checkouts, missed, extensions, durations] =
    await Promise.all([
      Reservation.aggregate([
        { $match: { createdAt: range } },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            bookedRental: { $sum: '$pricing.rentalSubtotal' },
          },
        },
      ]),
      Reservation.aggregate([
        { $unwind: '$statusHistory' },
        {
          $match: {
            'statusHistory.at': range,
            'statusHistory.to': { $in: ['confirmed', 'rejected', 'cancelled', 'expired'] },
          },
        },
        // One reservation counts once per status (repeated transitions are not double-counted).
        {
          $group: {
            _id: { to: '$statusHistory.to', r: '$_id' },
            by: { $first: '$statusHistory.actorType' },
          },
        },
        { $group: { _id: { to: '$_id.to', by: '$by' }, count: { $sum: 1 } } },
      ]),
      Reservation.countDocuments({ 'completion.at': op(range) }),
      Reservation.aggregate([
        { $match: { 'checkout.at': range } },
        { $group: { _id: null, count: { $sum: 1 }, rental: { $sum: '$pricing.rentalSubtotal' } } },
      ]),
      Reservation.countDocuments({
        attention: op({ $elemMatch: { type: 'missed_pickup', detectedAt: range } }),
      }),
      Reservation.aggregate([
        { $unwind: '$extensions' },
        { $match: { 'extensions.at': range } },
        { $group: { _id: '$_id', n: { $sum: 1 } } },
        { $group: { _id: null, extensions: { $sum: '$n' }, reservations: { $sum: 1 } } },
      ]),
      Reservation.aggregate([
        { $match: { 'completion.at': range, 'checkout.at': { $ne: null } } },
        { $unwind: '$allocations' },
        { $match: { 'allocations.returnedAt': { $ne: null } } },
        {
          $group: {
            _id: '$_id',
            booked: { $first: { $subtract: ['$endAt', '$startAt'] } },
            actual: { $max: { $subtract: ['$allocations.returnedAt', '$checkout.at'] } },
          },
        },
        {
          $group: {
            _id: null,
            n: { $sum: 1 },
            booked: { $avg: '$booked' },
            actual: { $avg: '$actual' },
          },
        },
      ]),
    ]);
  const t = (to) => transitions.filter((x) => x._id.to === to).reduce((s, x) => s + x.count, 0);
  const cancelledBy = Object.fromEntries(
    transitions
      .filter((x) => x._id.to === 'cancelled')
      .map((x) => [x._id.by ?? 'unknown', x.count]),
  );
  return {
    created: created[0]?.count ?? 0,
    confirmed: t('confirmed'),
    rejected: t('rejected'),
    cancelled: t('cancelled'),
    cancelledBy,
    expired: t('expired'),
    checkedOut: checkouts[0]?.count ?? 0,
    completed,
    missedPickups: missed,
    extensions: extensions[0]?.extensions ?? 0,
    reservationsExtended: extensions[0]?.reservations ?? 0,
    averageBookedHours: durations[0] ? hours(durations[0].booked) : null,
    averageActualHours: durations[0] ? hours(durations[0].actual) : null,
    averageRentalChargeAtCheckout:
      checkouts[0]?.count > 0 ? Math.round(checkouts[0].rental / checkouts[0].count) : null,
  };
}

export async function rentalAnalytics(period, now = new Date()) {
  const [current, previous, createdRows, trendRows, snapshot] = await Promise.all([
    rentalCounts(period.start, period.end),
    rentalCounts(period.previous.start, period.previous.end),
    Reservation.find(
      { createdAt: op({ $gte: period.start, $lt: period.end }) },
      { status: 1, holdExpiresAt: 1, endAt: 1 },
    ).lean(),
    Reservation.aggregate([
      { $match: { createdAt: { $gte: period.start, $lt: period.end } } },
      {
        $group: {
          _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: TZ } },
          count: { $sum: 1 },
        },
      },
    ]),
    Promise.all([
      Reservation.countDocuments({
        status: 'pending_confirmation',
        holdExpiresAt: op({ $gt: now }),
      }),
      Reservation.countDocuments({ status: op({ $in: OPEN_PRE }) }),
      Reservation.countDocuments({
        status: op({ $in: ['active', 'partially_returned'] }),
        endAt: op({ $gt: now }),
      }),
      Reservation.countDocuments({
        $or: [
          { status: 'overdue' },
          { status: op({ $in: ['active', 'partially_returned'] }), endAt: op({ $lte: now }) },
        ],
      }),
      Reservation.countDocuments({ status: 'awaiting_inspection' }),
    ]),
  ]);
  // Current status of reservations CREATED in the period — mutually exclusive.
  const breakdown = {};
  for (const r of createdRows) {
    let status = r.status;
    if (status === 'pending_confirmation' && r.holdExpiresAt && r.holdExpiresAt <= now)
      status = 'expired';
    if (['active', 'partially_returned'].includes(status) && r.endAt <= now) status = 'overdue';
    breakdown[status] = (breakdown[status] ?? 0) + 1;
  }
  const trend = new Map(trendRows.map((r) => [r._id, r.count]));
  const [pending, upcoming, active, overdue, awaitingInspection] = snapshot;
  return {
    activity: current,
    comparison: Object.fromEntries(
      [
        'created',
        'confirmed',
        'cancelled',
        'completed',
        'checkedOut',
        'missedPickups',
        'extensions',
      ].map((k) => [k, change(current[k], previous[k])]),
    ),
    rates: {
      cancellationRate: percent(current.cancelled, current.created),
      rejectionRate: percent(current.rejected, current.created),
      extensionRate: percent(current.reservationsExtended, current.checkedOut),
    },
    createdStatusBreakdown: breakdown,
    snapshotNow: { pending, upcoming, active, overdue, awaitingInspection, at: now },
    trend: datesOf(period.from, period.to).map((date) => ({ date, created: trend.get(date) ?? 0 })),
  };
}

// ---- utilization -------------------------------------------------------------------------

/** Union of [start, end) intervals (ms) — overlapping intervals are counted once. */
export function mergeIntervals(intervals) {
  const sorted = intervals.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [a, b] of sorted) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
const clip = ([a, b], lo, hi) => [Math.max(a, lo), Math.min(b, hi)];
const total = (intervals) => intervals.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);
/** Subtracts `cut` intervals from `base` intervals. */
function subtract(base, cut) {
  let result = base;
  for (const [c0, c1] of cut) {
    result = result.flatMap(([a, b]) => {
      if (c1 <= a || c0 >= b) return [[a, b]];
      return [...(c0 > a ? [[a, c0]] : []), ...(c1 < b ? [[c1, b]] : [])];
    });
  }
  return result;
}

export async function utilizationAnalytics(
  period,
  { category, equipmentId } = {},
  now = new Date(),
) {
  const start = period.start.getTime();
  const end = period.end.getTime();
  const elapsedEnd = Math.min(end, now.getTime());
  const futureStart = Math.max(start, now.getTime());

  const equipmentFilter = equipmentId ? { _id: equipmentId } : {};
  if (category) {
    const cat = await Category.findOne({ slug: category }, { _id: 1 }).lean();
    equipmentFilter.category = cat?._id ?? null;
  }
  const equipment = await Equipment.find(equipmentFilter, { name: 1, slug: 1, category: 1 })
    .populate('category', 'name slug')
    .limit(2000)
    .lean();
  const equipmentIds = equipment.map((e) => e._id);
  const units = await EquipmentUnit.find(
    {
      equipment: op({ $in: equipmentIds }),
      createdAt: op({ $lt: period.end }),
      $or: [{ retiredAt: null }, { retiredAt: op({ $gt: period.start }) }],
    },
    { equipment: 1, createdAt: 1, retiredAt: 1, status: 1 },
  )
    .limit(5000)
    .lean();
  const unitIds = units.map((u) => u._id);

  const [rentals, scheduled, maintenance] = await Promise.all([
    Reservation.find(
      {
        allocations: op({
          $elemMatch: {
            unit: { $in: unitIds },
            checkedOutAt: { $ne: null, $lt: period.end },
            $or: [{ returnedAt: null }, { returnedAt: { $gte: period.start } }],
          },
        }),
      },
      { 'allocations.unit': 1, 'allocations.checkedOutAt': 1, 'allocations.returnedAt': 1 },
    ).lean(),
    end > now.getTime()
      ? Reservation.find(
          {
            status: op({ $in: OPEN_PRE }),
            allocatedUnits: op({ $in: unitIds }),
            startAt: op({ $lt: period.end }),
            endAt: op({ $gt: new Date(futureStart) }),
          },
          { allocatedUnits: 1, startAt: 1, endAt: 1 },
        ).lean()
      : [],
    MaintenanceRecord.find(
      {
        unit: op({ $in: unitIds }),
        openedAt: op({ $lt: period.end }),
        $or: [{ completedAt: null }, { completedAt: op({ $gt: period.start }) }],
      },
      { unit: 1, openedAt: 1, completedAt: 1 },
    ).lean(),
  ]);

  const byUnit = new Map(
    units.map((u) => [String(u._id), { out: [], scheduled: [], maint: [], checkouts: 0 }]),
  );
  for (const r of rentals) {
    for (const a of r.allocations) {
      const slot = byUnit.get(String(a.unit));
      if (!slot || !a.checkedOutAt) continue;
      const a0 = a.checkedOutAt.getTime();
      // Still out (possibly overdue): counted up to now.
      const a1 = a.returnedAt ? a.returnedAt.getTime() : now.getTime();
      if (a1 > start && a0 < end) {
        slot.out.push(clip([a0, a1], start, elapsedEnd));
        if (a0 >= start && a0 < end) slot.checkouts += 1;
      }
    }
  }
  for (const r of scheduled) {
    for (const unit of r.allocatedUnits) {
      const slot = byUnit.get(String(unit));
      if (slot)
        slot.scheduled.push(clip([r.startAt.getTime(), r.endAt.getTime()], futureStart, end));
    }
  }
  for (const m of maintenance) {
    const slot = byUnit.get(String(m.unit));
    const m1 = m.completedAt ? m.completedAt.getTime() : now.getTime();
    if (slot) slot.maint.push(clip([m.openedAt.getTime(), m1], start, elapsedEnd));
  }

  const eqById = new Map(equipment.map((e) => [String(e._id), e]));
  const rows = units.map((u) => {
    const slot = byUnit.get(String(u._id));
    const life = [
      Math.max(start, u.createdAt.getTime()),
      Math.min(end, u.retiredAt ? u.retiredAt.getTime() : end),
    ];
    const elapsedLife = mergeIntervals([clip(life, start, elapsedEnd)]);
    const futureLife = mergeIntervals([clip(life, futureStart, end)]);
    const maint = mergeIntervals(slot.maint);
    const service = subtract(elapsedLife, maint); // capacity minus maintenance downtime
    const out = mergeIntervals(slot.out);
    return {
      unit: u,
      capacityMs: total(elapsedLife),
      maintenanceMs: total(maint),
      serviceMs: total(service),
      outMs: total(mergeIntervals(out.map((i) => clip(i, ...(elapsedLife[0] ?? [0, 0]))))),
      futureCapacityMs: total(futureLife),
      scheduledMs: total(mergeIntervals(slot.scheduled)),
      checkouts: slot.checkouts,
    };
  });

  const summarize = (list) => {
    const s = list.reduce(
      (acc, r) => ({
        capacityMs: acc.capacityMs + r.capacityMs,
        maintenanceMs: acc.maintenanceMs + r.maintenanceMs,
        serviceMs: acc.serviceMs + r.serviceMs,
        outMs: acc.outMs + r.outMs,
        futureCapacityMs: acc.futureCapacityMs + r.futureCapacityMs,
        scheduledMs: acc.scheduledMs + r.scheduledMs,
        checkouts: acc.checkouts + r.checkouts,
      }),
      {
        capacityMs: 0,
        maintenanceMs: 0,
        serviceMs: 0,
        outMs: 0,
        futureCapacityMs: 0,
        scheduledMs: 0,
        checkouts: 0,
      },
    );
    return {
      units: list.length,
      capacityHours: hours(s.capacityMs),
      maintenanceDowntimeHours: hours(s.maintenanceMs),
      availableServiceHours: hours(s.serviceMs),
      checkedOutHours: hours(s.outMs),
      utilizationPercent: percent(s.outMs, s.serviceMs),
      scheduledFutureHours: hours(s.scheduledMs),
      scheduledOccupancyPercent: percent(s.scheduledMs, s.futureCapacityMs),
      checkouts: s.checkouts,
    };
  };

  const byEquipment = new Map();
  for (const row of rows) {
    const key = String(row.unit.equipment);
    byEquipment.set(key, [...(byEquipment.get(key) ?? []), row]);
  }
  const equipmentRows = [...byEquipment].map(([id, list]) => {
    const e = eqById.get(id);
    return {
      equipment: { id, name: e?.name ?? 'Unknown', slug: e?.slug ?? null },
      category: e?.category ? { name: e.category.name, slug: e.category.slug } : null,
      ...summarize(list),
    };
  });
  const byCategory = new Map();
  for (const row of rows) {
    const e = eqById.get(String(row.unit.equipment));
    const key = e?.category?.slug ?? 'uncategorised';
    byCategory.set(key, {
      name: e?.category?.name ?? 'Uncategorised',
      rows: [...(byCategory.get(key)?.rows ?? []), row],
    });
  }
  return {
    methodology:
      'Utilization = hours units were checked out ÷ hours they were in service (existing in RentFlow, not retired, minus recorded maintenance) during the elapsed part of the period. Scheduled occupancy covers confirmed future bookings in the remaining part. Overlapping intervals are merged per unit.',
    capacityIsEstimate: true,
    capacityNote:
      'Service capacity starts when a unit was added to RentFlow; status changes made without a maintenance record cannot be reconstructed.',
    total: summarize(rows),
    byCategory: [...byCategory].map(([slug, v]) => ({
      category: { slug, name: v.name },
      ...summarize(v.rows),
    })),
    byEquipment: equipmentRows.sort(
      (a, b) => (b.utilizationPercent ?? -1) - (a.utilizationPercent ?? -1),
    ),
    frequentlyRented: [...equipmentRows]
      .filter((r) => r.checkouts > 0)
      .sort((a, b) => b.checkouts - a.checkouts)
      .slice(0, 5),
    underutilized: equipmentRows
      .filter((r) => r.availableServiceHours > 0 && (r.utilizationPercent ?? 0) < 10)
      .sort((a, b) => (a.utilizationPercent ?? 0) - (b.utilizationPercent ?? 0))
      .slice(0, 10),
  };
}

// ---- demand and customers ------------------------------------------------------------------

export async function demandAnalytics(period) {
  const range = { $gte: period.start, $lt: period.end };
  const [created, outcomes, active, byEquipment, requested, newCustomers, renters] =
    await Promise.all([
      WaitlistEntry.countDocuments({ createdAt: op(range) }),
      WaitlistEntry.aggregate([
        { $unwind: '$history' },
        {
          $match: {
            'history.at': range,
            'history.status': { $in: ['fulfilled', 'expired', 'cancelled'] },
          },
        },
        { $group: { _id: { s: '$history.status', e: '$_id' } } },
        { $group: { _id: '$_id.s', count: { $sum: 1 } } },
      ]),
      WaitlistEntry.countDocuments({ status: op({ $in: ['waiting', 'notified'] }) }),
      WaitlistEntry.aggregate([
        { $match: { createdAt: range } },
        { $unwind: '$demand' },
        {
          $group: {
            _id: '$demand.equipment',
            name: { $first: '$demand.name' },
            entries: { $sum: 1 },
            units: { $sum: '$demand.quantity' },
            unfulfilled: {
              $sum: { $cond: [{ $in: ['$status', ['expired', 'waiting', 'notified']] }, 1, 0] },
            },
            notifications: { $sum: '$notifyCount' },
          },
        },
        { $sort: { entries: -1 } },
        { $limit: 10 },
      ]),
      Reservation.aggregate([
        { $match: { createdAt: range } },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.equipmentSlug',
            name: { $first: '$items.equipmentName' },
            reservations: { $sum: 1 },
            units: { $sum: '$items.quantity' },
          },
        },
        { $sort: { reservations: -1 } },
        { $limit: 10 },
      ]),
      User.countDocuments({ role: 'customer', createdAt: op(range) }),
      Reservation.aggregate([
        { $match: { createdAt: range } },
        { $group: { _id: '$customer', inPeriod: { $sum: 1 } } },
        {
          $lookup: {
            from: 'reservations',
            let: { c: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [{ $eq: ['$customer', '$$c'] }, { $lt: ['$createdAt', period.start] }],
                  },
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'before',
          },
        },
        {
          $group: {
            _id: null,
            customers: { $sum: 1 },
            returning: { $sum: { $cond: [{ $gt: [{ $size: '$before' }, 0] }, 1, 0] } },
            repeatInPeriod: { $sum: { $cond: [{ $gte: ['$inPeriod', 2] }, 1, 0] } },
          },
        },
      ]),
    ]);
  const outcome = Object.fromEntries(outcomes.map((o) => [o._id, o.count]));
  const r = renters[0] ?? { customers: 0, returning: 0, repeatInPeriod: 0 };
  return {
    waitlist: {
      entriesCreated: created,
      activeNow: active,
      fulfilled: outcome.fulfilled ?? 0,
      expired: outcome.expired ?? 0,
      cancelled: outcome.cancelled ?? 0,
      fulfilmentRate: percent(
        outcome.fulfilled ?? 0,
        (outcome.fulfilled ?? 0) + (outcome.expired ?? 0),
      ),
      byEquipment: byEquipment.map((e) => ({
        equipment: { id: String(e._id), name: e.name },
        entries: e.entries,
        unitsRequested: e.units,
        unfulfilledEntries: e.unfulfilled,
        notificationsSent: e.notifications,
      })),
      note: 'A waitlist notification is not a rental; only reservations count as bookings.',
    },
    mostRequested: requested.map((x) => ({
      equipment: { slug: x._id, name: x.name },
      reservations: x.reservations,
      units: x.units,
    })),
    customers: {
      newAccounts: newCustomers,
      rentingCustomers: r.customers,
      firstTimeRenters: r.customers - r.returning,
      returningRenters: r.returning,
      customersWithRepeatBookings: r.repeatInPeriod,
    },
  };
}

// ---- overview ------------------------------------------------------------------------------

export async function overviewAnalytics(period, opts = {}, now = new Date()) {
  const [financial, rentals, utilization, demand] = await Promise.all([
    financialAnalytics(period),
    rentalAnalytics(period, now),
    utilizationAnalytics(period, opts, now),
    demandAnalytics(period),
  ]);
  return {
    period: {
      from: period.from,
      to: period.to,
      days: period.days,
      previous: { from: period.previous.from, to: period.previous.to },
    },
    kpis: {
      netChargesAssessed: {
        value: financial.chargesAssessed.net,
        comparison: financial.comparison.netChargesAssessed,
      },
      netCashCollected: {
        value: financial.collections.netCashCollected,
        comparison: financial.comparison.netCashCollected,
      },
      outstandingReceivables: {
        value: financial.snapshotAtPeriodEnd.outstandingReceivables,
        comparison: financial.comparison.outstandingReceivables,
      },
      depositsHeld: { value: financial.snapshotAtPeriodEnd.depositsHeld, comparison: null },
      reservationsCreated: {
        value: rentals.activity.created,
        comparison: rentals.comparison.created,
      },
      completedRentals: {
        value: rentals.activity.completed,
        comparison: rentals.comparison.completed,
      },
      utilizationPercent: { value: utilization.total.utilizationPercent, comparison: null },
      activeWaitlist: { value: demand.waitlist.activeNow, comparison: null },
    },
    financial,
    rentals,
    utilization,
    demand,
  };
}
