import { z } from 'zod';
import { op } from '../../../utils/query.js';
import {
  balancesAsOf,
  financialFrom,
  ledgerTotals,
  rentalCounts,
} from '../../analytics/analytics.service.js';
import { FinancialDocument } from '../../billing/document.model.js';
import { Category } from '../../inventory/category.model.js';
import { Equipment } from '../../inventory/equipment.model.js';
import { summarizeLedger } from '../../operations/lifecycle.js';
import { LedgerEntry } from '../../operations/ledger.model.js';
import { RentalPackage } from '../../packages/package.model.js';
import { Reservation } from '../../reservations/reservation.model.js';
import {
  compareValues,
  link,
  metric,
  reservationLink,
  splitByWeights,
  VENDOR_ROUTES,
} from '../blocks.js';
import {
  clarification,
  dataText,
  LIMIT,
  notFound,
  periodFrom,
  periodSchema,
  pkt,
  pktDate,
  REFERENCE,
  resolveCategory,
  STATUS_LABELS,
  toolError,
} from '../common.js';
import { PERIOD_PARAM, periodView, resolveBusinessPeriod, withComparison } from '../periods.js';

/**
 * Batch AI-2 — revenue, payments and deposits. Definitions (docs/BATCH-AI-2-REPORT.md §5):
 *
 *   Rental revenue        rental + extension charges POSTED to the ledger in the period
 *                         (rental charges are posted at checkout, extension charges when the
 *                         extension is recorded). Same source as the dashboard's charges.
 *   Other charges         late fees + damage + missing accessories + adjustment charges
 *                         − adjustment credits.
 *   Total charges         rental revenue + other charges = "net charges assessed" (ANALYTICS.md).
 *   Cash collected        rental payments − refunds of overpayments (cash, not charges).
 *   Outstanding balance   per rental max(0, charges − payments − deposit deductions + refunds),
 *                         snapshot at the period end.
 *   Deposits              collected / refunded / applied to charges / held: NEVER revenue.
 */

const RENT_TYPES = ['rental_charge', 'extension_charge'];
const OPEN_DEPOSIT_STATUSES = [
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
];
const RETURNED_STATUSES = ['awaiting_inspection', 'completed'];

const rentFrom = (f) => f.chargesAssessed.rental + f.chargesAssessed.extensions;

/** Distinct reservations whose agreed rental charge was posted in [start, end). */
async function chargedRentals(start, end) {
  const rows = await LedgerEntry.aggregate([
    { $match: { type: 'rental_charge', createdAt: { $gte: start, $lt: end } } },
    { $group: { _id: '$reservation' } },
    { $count: 'n' },
  ]);
  return rows[0]?.n ?? 0;
}

/** All authoritative figures for one period (and its comparison period). */
export async function revenueFigures(period, now = new Date()) {
  const snapshotEnd = (end) => new Date(Math.min(end.getTime(), now.getTime()));
  const [cur, prev, snap, prevSnap, rc, prc, charged, prevCharged] = await Promise.all([
    ledgerTotals(period.start, period.end),
    ledgerTotals(period.previous.start, period.previous.end),
    balancesAsOf(snapshotEnd(period.end)),
    balancesAsOf(snapshotEnd(period.previous.end)),
    rentalCounts(period.start, period.end),
    rentalCounts(period.previous.start, period.previous.end),
    chargedRentals(period.start, period.end),
    chargedRentals(period.previous.start, period.previous.end),
  ]);
  const build = (t, counts, n) => {
    const f = financialFrom(t);
    const rentalRevenue = rentFrom(f);
    return {
      rentalRevenue,
      rentalCharges: f.chargesAssessed.rental,
      extensionCharges: f.chargesAssessed.extensions,
      otherCharges: f.chargesAssessed.net - rentalRevenue,
      lateFees: f.chargesAssessed.lateFees,
      damageAndMissing: f.chargesAssessed.damage + f.chargesAssessed.missingAccessories,
      totalCharges: f.chargesAssessed.net,
      paymentsReceived: f.collections.paymentsReceived,
      refundsPaid: f.collections.refundsPaid,
      cashCollected: f.collections.netCashCollected,
      depositsCollected: f.deposits.collected,
      depositsRefunded: f.deposits.refunded,
      depositsApplied: f.deposits.appliedToCharges,
      completedRentals: counts.completed,
      rentalsCheckedOut: n,
      averageRentalValue: n > 0 ? Math.round(f.chargesAssessed.rental / n) : null,
      cancelled: counts.cancelled,
      rejected: counts.rejected,
    };
  };
  return {
    current: {
      ...build(cur, rc, charged),
      outstanding: snap.outstandingReceivables,
      depositsHeld: snap.depositsHeld,
      rentalsWithBalance: snap.reservationsWithBalance,
    },
    previous: {
      ...build(prev, prc, prevCharged),
      outstanding: prevSnap.outstandingReceivables,
      depositsHeld: prevSnap.depositsHeld,
      rentalsWithBalance: prevSnap.reservationsWithBalance,
    },
  };
}

const DEFINITIONS =
  'Rental revenue = rental + extension charges posted in the period (posted at checkout / extension). Cash collected = payments − refunds. Deposits are refundable and never revenue. Outstanding = unpaid posted charges at the period end.';

function summaryMetrics(f, p, keys) {
  const all = {
    rentalRevenue: metric('rentalRevenue', 'Rental revenue', f.current.rentalRevenue, 'pkr', {
      comparison: compareValues(f.current.rentalRevenue, f.previous.rentalRevenue, 'up'),
      hint: 'Rental + extension charges posted',
    }),
    totalCharges: metric(
      'totalCharges',
      'All charges (incl. fees)',
      f.current.totalCharges,
      'pkr',
      {
        comparison: compareValues(f.current.totalCharges, f.previous.totalCharges, 'up'),
      },
    ),
    cashCollected: metric('cashCollected', 'Cash collected', f.current.cashCollected, 'pkr', {
      comparison: compareValues(f.current.cashCollected, f.previous.cashCollected, 'up'),
      hint: 'Payments − refunds',
    }),
    outstanding: metric('outstanding', 'Outstanding balances', f.current.outstanding, 'pkr', {
      comparison: compareValues(f.current.outstanding, f.previous.outstanding, 'down'),
      hint: `At ${p.endsInFuture ? 'now' : 'period end'}`,
    }),
    depositsHeld: metric(
      'depositsHeld',
      'Deposits held (refundable)',
      f.current.depositsHeld,
      'pkr',
      {
        hint: 'Not revenue',
      },
    ),
    completedRentals: metric(
      'completedRentals',
      'Completed rentals',
      f.current.completedRentals,
      'count',
      {
        comparison: compareValues(f.current.completedRentals, f.previous.completedRentals, 'up'),
      },
    ),
    averageRentalValue: metric(
      'averageRentalValue',
      'Average rental value',
      f.current.averageRentalValue,
      'pkr',
      {
        comparison:
          f.current.averageRentalValue !== null && f.previous.averageRentalValue !== null
            ? compareValues(f.current.averageRentalValue, f.previous.averageRentalValue, 'none')
            : null,
        hint: 'Rental charge per rental checked out',
      },
    ),
  };
  return keys.map((k) => all[k]);
}

const SUMMARY_KEYS = [
  'rentalRevenue',
  'cashCollected',
  'outstanding',
  'depositsHeld',
  'completedRentals',
  'averageRentalValue',
];

const compactFigures = (x) => ({
  rentalRevenue: x.rentalRevenue,
  rentalCharges: x.rentalCharges,
  extensionCharges: x.extensionCharges,
  otherCharges: x.otherCharges,
  lateFees: x.lateFees,
  damageAndMissing: x.damageAndMissing,
  totalChargesInclFees: x.totalCharges,
  paymentsReceived: x.paymentsReceived,
  refundsPaid: x.refundsPaid,
  cashCollected: x.cashCollected,
  outstandingAtEnd: x.outstanding,
  rentalsWithBalanceAtEnd: x.rentalsWithBalance,
  depositsHeldAtEnd: x.depositsHeld,
  depositsCollected: x.depositsCollected,
  depositsRefunded: x.depositsRefunded,
  depositsAppliedToCharges: x.depositsApplied,
  completedRentals: x.completedRentals,
  rentalsCheckedOut: x.rentalsCheckedOut,
  averageRentalValue: x.averageRentalValue,
  cancelledRequests: x.cancelled,
  rejectedRequests: x.rejected,
});

function changes(f) {
  const out = {};
  for (const key of [
    'rentalRevenue',
    'cashCollected',
    'totalCharges',
    'outstanding',
    'completedRentals',
  ]) {
    const c = compareValues(f.current[key], f.previous[key]);
    if (c) out[key] = { delta: c.delta, percent: c.percent, ...(c.note && { note: c.note }) };
  }
  return out;
}

// ---- revenue attribution ---------------------------------------------------------------------

/**
 * Rent posted in a period, attributed to reservation lines. Each `rental_charge` entry is split
 * over the reservation's items by their booked line charge; each `extension_charge` over the
 * extension's lines (largest remainder — the parts add up to the posted amount exactly). Late
 * fees, damage and adjustments are not attributed to equipment.
 */
export async function attributeRent(period) {
  const entries = await LedgerEntry.find(
    { type: op({ $in: RENT_TYPES }), createdAt: op({ $gte: period.start, $lt: period.end }) },
    { reservation: 1, type: 1, amount: 1, extension: 1 },
  ).lean();
  if (!entries.length) return [];
  const reservations = await Reservation.find(
    { _id: op({ $in: [...new Set(entries.map((e) => String(e.reservation)))] }) },
    { reference: 1, items: 1, extensions: 1 },
  ).lean();
  const byId = new Map(reservations.map((r) => [String(r._id), r]));
  const parts = [];
  for (const entry of entries) {
    const r = byId.get(String(entry.reservation));
    if (!r?.items?.length) {
      parts.push({
        reservation: String(entry.reservation),
        amount: entry.amount,
        equipment: null,
        item: null,
        kind: entry.type,
      });
      continue;
    }
    let lines = r.items.map((item, index) => ({ index, weight: item.pricing?.rentalCharge ?? 0 }));
    if (entry.type === 'extension_charge') {
      const ext = (r.extensions ?? []).find((x) => String(x._id) === String(entry.extension));
      const extLines = (ext?.lines ?? []).filter(
        (l) => Number.isInteger(l.itemIndex) && r.items[l.itemIndex],
      );
      if (extLines.length)
        lines = extLines.map((l) => ({ index: l.itemIndex, weight: l.charge ?? 0 }));
    }
    const split = splitByWeights(
      entry.amount,
      lines.map((l) => l.weight),
    );
    lines.forEach((l, i) => {
      const item = r.items[l.index];
      parts.push({
        reservation: String(r._id),
        kind: entry.type,
        amount: split[i],
        equipment: String(item.equipment),
        equipmentName: item.equipmentName,
        package: item.package?.package ? String(item.package.package) : null,
        packageName: item.package?.name ?? null,
        quantity: entry.type === 'rental_charge' ? item.quantity : 0,
      });
    });
  }
  return parts;
}

/** Groups attributed rent by equipment, category or package (all records, zeros included). */
export async function revenueByGroup(period, by, { categoryIds = null } = {}) {
  const parts = await attributeRent(period);
  const equipment = await Equipment.find(
    categoryIds ? { category: op({ $in: categoryIds }) } : {},
    { name: 1, category: 1, status: 1 },
  ).lean();
  const eqById = new Map(equipment.map((e) => [String(e._id), e]));
  const groups = new Map();
  const touch = (key, name, extra = {}) => {
    if (!groups.has(key))
      groups.set(key, { key, name, revenue: 0, rentals: new Set(), units: 0, ...extra });
    return groups.get(key);
  };
  if (by === 'equipment') {
    for (const e of equipment)
      touch(String(e._id), e.name, { status: e.status, id: String(e._id) });
  } else if (by === 'category') {
    const cats = await Category.find(categoryIds ? { _id: op({ $in: categoryIds }) } : {}, {
      name: 1,
      slug: 1,
    }).lean();
    for (const c of cats) touch(String(c._id), c.name, { slug: c.slug });
  } else if (by === 'package') {
    for (const p of await RentalPackage.find({}, { name: 1, status: 1 }).lean())
      touch(String(p._id), p.name, { status: p.status, id: String(p._id) });
  }
  let unattributed = 0;
  let outside = 0;
  for (const part of parts) {
    const eq = part.equipment ? eqById.get(part.equipment) : null;
    if (categoryIds && !eq) {
      outside += part.amount; // rent of equipment outside the requested categories
      continue;
    }
    let g;
    if (by === 'equipment')
      g = part.equipment
        ? touch(part.equipment, eq?.name ?? part.equipmentName, { id: part.equipment })
        : null;
    else if (by === 'category') {
      const cat = eq?.category ? String(eq.category) : null;
      g = cat
        ? (groups.get(cat) ?? touch(cat, 'Unknown category'))
        : touch('none', 'Uncategorised');
    } else
      g = part.package
        ? touch(part.package, part.packageName ?? 'Package')
        : touch('individual', 'Individual items (not in a package)', { individual: true });
    if (!g) {
      unattributed += part.amount;
      continue;
    }
    g.revenue += part.amount;
    g.rentals.add(part.reservation);
    g.units += part.quantity ?? 0;
  }
  const rows = [...groups.values()].map((g) => ({ ...g, rentals: g.rentals.size }));
  const all = parts.reduce((s, p) => s + p.amount, 0);
  return { rows, attributedTotal: all - unattributed - outside, unattributed, outside };
}

// ---- tools ---------------------------------------------------------------------------------------

const periodArg = periodSchema.optional();

/** A complete calendar month or year (inclusive YYYY-MM-DD bounds). */
function isWholeCalendarUnit({ from, to }) {
  if (!from || !to || from.slice(8) !== '01') return false;
  const end = new Date(`${to}T00:00:00Z`);
  const lastOfMonth = new Date(end.getTime() + 86_400_000).getUTCDate() === 1;
  if (from.slice(0, 7) === to.slice(0, 7)) return lastOfMonth;
  return (
    from.slice(5) === '01-01' && to.slice(5) === '12-31' && from.slice(0, 4) === to.slice(0, 4)
  );
}

export const financeTools = [
  {
    name: 'revenueSummary',
    domain: 'revenue',
    description:
      'Rental revenue, all charges, cash collected, outstanding balances, deposits held, completed rentals and average rental value for a period, compared with its previous period (or compareWith). Use for "how is my business doing", revenue and comparisons. Omit compareWith for "same days of last month" / like-for-like comparisons: the previous period is then chosen automatically.',
    parameters: {
      type: 'object',
      properties: { period: PERIOD_PARAM, compareWith: PERIOD_PARAM },
    },
    schema: z.strictObject({ period: periodArg, compareWith: periodArg }),
    async run(args, ctx) {
      const a = periodFrom(args.period, 'this_month', ctx.now);
      if (a.error) return a.error;
      let p = a.period;
      if (args.compareWith) {
        const b = periodFrom(args.compareWith, 'last_month', ctx.now);
        if (b.error) return b.error;
        // Batch AI-3 (AI-2 correction): an unequal comparison must be a deliberate whole unit,
        // never an accidental mismatch ("1–15 Dec vs 1–1 Nov").
        if (b.period.days !== p.days && !isWholeCalendarUnit(b.period))
          return toolError(
            'UNEQUAL_COMPARISON',
            `compareWith covers ${b.period.days} day(s) (${b.period.label}) but the period covers ${p.days} (${p.label}). For a like-for-like comparison omit compareWith (it uses ${p.previous?.label ?? 'the same number of days before'}), or compare with a whole month or year only when the vendor asked for it.`,
          );
        p = withComparison(p, b.period);
      }
      const f = await revenueFigures(p, ctx.now);
      ctx.remember({ topic: 'revenue', period: p });
      ctx.blocks.add({
        type: 'metrics',
        title: 'Business performance',
        period: periodView(p),
        items: summaryMetrics(f, p, SUMMARY_KEYS),
        note: DEFINITIONS,
        links: [link('Financial analytics', VENDOR_ROUTES.analytics('financial'))],
      });
      return {
        ok: true,
        data: {
          period: periodView(p),
          current: compactFigures(f.current),
          previous: compactFigures(f.previous),
          change: changes(f),
          definitions: DEFINITIONS,
        },
      };
    },
  },
  {
    name: 'revenueTrend',
    domain: 'revenue',
    description:
      'Rental revenue and cash collected over time (daily, weekly or monthly buckets) for a trend chart.',
    parameters: {
      type: 'object',
      properties: {
        period: PERIOD_PARAM,
        granularity: { type: 'string', enum: ['day', 'week', 'month'] },
      },
    },
    schema: z.strictObject({
      period: periodArg,
      granularity: z.enum(['day', 'week', 'month']).optional(),
    }),
    async run(args, ctx) {
      const a = periodFrom(args.period, 'last_30_days', ctx.now);
      if (a.error) return a.error;
      const p = a.period;
      const granularity =
        args.granularity ?? (p.days > 120 ? 'month' : p.days > 45 ? 'week' : 'day');
      const rows = await LedgerEntry.aggregate([
        {
          $match: {
            createdAt: { $gte: p.start, $lt: p.end },
            type: { $in: [...RENT_TYPES, 'rental_payment', 'refund'] },
          },
        },
        {
          $group: {
            _id: {
              day: {
                $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: 'Asia/Karachi' },
              },
              type: '$type',
            },
            amount: { $sum: '$amount' },
          },
        },
      ]);
      const bucketOf = (day) => {
        if (granularity === 'day') return day;
        if (granularity === 'month') return day.slice(0, 7);
        const d = new Date(`${day}T00:00:00Z`);
        const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000);
        const iso = monday.toISOString().slice(0, 10);
        return iso < p.from ? p.from : iso;
      };
      const buckets = new Map();
      for (let d = p.from; d <= p.to;) {
        const key = bucketOf(d);
        if (!buckets.has(key)) buckets.set(key, { key, rentalRevenue: 0, cashCollected: 0 });
        const next = new Date(`${d}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        d = next.toISOString().slice(0, 10);
      }
      for (const r of rows) {
        const b = buckets.get(bucketOf(r._id.day));
        if (!b) continue;
        if (RENT_TYPES.includes(r._id.type)) b.rentalRevenue += r.amount;
        else if (r._id.type === 'rental_payment') b.cashCollected += r.amount;
        else b.cashCollected -= r.amount;
      }
      const label = (key) =>
        granularity === 'month'
          ? new Intl.DateTimeFormat('en-GB', {
              month: 'short',
              year: 'numeric',
              timeZone: 'UTC',
            }).format(new Date(`${key}-01T00:00:00Z`))
          : `${granularity === 'week' ? 'Week of ' : ''}${pktDate(new Date(`${key}T07:00:00Z`))}`;
      const series = [...buckets.values()].map((b) => ({ label: label(b.key), ...b }));
      const totals = series.reduce(
        (s, b) => ({
          rentalRevenue: s.rentalRevenue + b.rentalRevenue,
          cashCollected: s.cashCollected + b.cashCollected,
        }),
        { rentalRevenue: 0, cashCollected: 0 },
      );
      ctx.remember({ topic: 'revenue trend', period: p });
      ctx.blocks.add({
        type: 'chart',
        title: 'Revenue trend',
        period: periodView(p),
        chart: 'line',
        allowed: ['line', 'bar'],
        format: 'pkr',
        series: [
          { key: 'rentalRevenue', label: 'Rental revenue' },
          { key: 'cashCollected', label: 'Cash collected' },
        ],
        data: series.map(({ label, rentalRevenue, cashCollected }) => ({
          label,
          rentalRevenue,
          cashCollected,
        })),
        note: `Totals: rental revenue ${totals.rentalRevenue}, cash collected ${totals.cashCollected}.`,
      });
      const best = series.reduce(
        (m, b) => (b.rentalRevenue > (m?.rentalRevenue ?? -1) ? b : m),
        null,
      );
      return {
        ok: true,
        data: {
          period: periodView(p),
          granularity,
          totals,
          highestBucket:
            best && best.rentalRevenue > 0
              ? { label: best.label, rentalRevenue: best.rentalRevenue }
              : null,
          buckets: series.length,
          series: series.slice(-31).map((b) => ({
            label: b.label,
            rentalRevenue: b.rentalRevenue,
            cashCollected: b.cashCollected,
          })),
        },
      };
    },
  },
  {
    name: 'revenueBreakdown',
    domain: 'revenue',
    description:
      'Rental revenue attributed to equipment, categories or packages for a period, ranked (top or bottom). Bottom includes records that earned nothing. Optional categories filter (names) to compare categories.',
    parameters: {
      type: 'object',
      properties: {
        period: PERIOD_PARAM,
        by: { type: 'string', enum: ['equipment', 'category', 'package'] },
        order: { type: 'string', enum: ['top', 'bottom'] },
        limit: { type: 'integer' },
        categories: { type: 'array', items: { type: 'string' } },
      },
      required: ['by'],
    },
    schema: z.strictObject({
      period: periodArg,
      by: z.enum(['equipment', 'category', 'package']),
      order: z.enum(['top', 'bottom']).default('top'),
      limit: LIMIT(15, 5),
      categories: z.array(z.string().trim().min(2).max(60)).max(4).optional(),
    }),
    async run(args, ctx) {
      const a = periodFrom(args.period, 'this_month', ctx.now);
      if (a.error) return a.error;
      const p = a.period;
      let categoryIds = null;
      const categoryNames = [];
      if (args.categories?.length) {
        categoryIds = [];
        for (const name of args.categories) {
          const found = await resolveCategory(name);
          if (found.matches) return clarification('category', found.matches);
          if (!found.match) return notFound('category', name);
          categoryIds.push(found.match._id);
          categoryNames.push(found.match.name);
        }
      }
      const { rows, attributedTotal, unattributed, outside } = await revenueByGroup(p, args.by, {
        categoryIds,
      });
      const totals = await ledgerTotals(p.start, p.end);
      const f = financialFrom(totals);
      const sorted = rows
        .filter((r) => (args.order === 'top' ? r.revenue > 0 : !r.individual))
        .sort(
          (x, y) =>
            (args.order === 'top' ? y.revenue - x.revenue : x.revenue - y.revenue) ||
            x.name.localeCompare(y.name),
        );
      const shown = sorted.slice(0, args.limit);
      const noun = { equipment: 'Equipment', category: 'Category', package: 'Package' }[args.by];
      ctx.remember({
        topic: `revenue by ${args.by}`,
        period: p,
        filters: { by: args.by, ...(categoryNames.length && { categories: categoryNames }) },
      });
      const rowLink = (r) =>
        args.by === 'equipment' && r.id
          ? link(r.name, VENDOR_ROUTES.equipment(r.id))
          : args.by === 'package'
            ? link('Packages', VENDOR_ROUTES.packages())
            : null;
      if (shown.length) {
        if (shown.some((r) => r.revenue > 0) && args.order === 'top') {
          ctx.blocks.add({
            type: 'chart',
            title: `Rental revenue by ${args.by}`,
            period: periodView(p),
            chart: args.by === 'category' && shown.length <= 6 ? 'donut' : 'hbar',
            allowed: shown.length <= 6 ? ['hbar', 'bar', 'donut'] : ['hbar', 'bar'],
            format: 'pkr',
            series: [{ key: 'revenue', label: 'Rental revenue' }],
            data: shown.map((r) => ({ label: r.name, revenue: r.revenue })),
          });
        }
        ctx.blocks.add({
          type: 'table',
          title: `${args.order === 'top' ? 'Highest' : 'Lowest'} earning ${args.by === 'equipment' ? 'equipment' : `${args.by === 'category' ? 'categories' : 'packages'}`}`,
          period: periodView(p),
          columns: [
            { key: 'name', label: noun },
            { key: 'revenue', label: 'Rental revenue', format: 'pkr', align: 'end' },
            { key: 'rentals', label: 'Rentals', format: 'count', align: 'end' },
            { key: 'share', label: 'Share', format: 'percent', align: 'end' },
          ],
          rows: shown.map((r) => ({
            cells: {
              name: r.name,
              revenue: r.revenue,
              rentals: r.rentals,
              share:
                attributedTotal > 0 ? Math.round((r.revenue / attributedTotal) * 1000) / 10 : null,
            },
            link: rowLink(r),
          })),
          truncated:
            sorted.length > shown.length ? { shown: shown.length, total: sorted.length } : null,
        });
      }
      return {
        ok: true,
        data: {
          period: periodView(p),
          by: args.by,
          order: args.order,
          ...(categoryNames.length && { categories: categoryNames }),
          rows: shown.map((r) => ({
            name: dataText(r.name, 80),
            rentalRevenue: r.revenue,
            rentals: r.rentals,
            ...(args.by !== 'category' && r.status === 'archived' && { archived: true }),
            sharePercent:
              attributedTotal > 0 ? Math.round((r.revenue / attributedTotal) * 1000) / 10 : null,
          })),
          recordsWithRevenue: rows.filter((r) => r.revenue > 0 && !r.individual).length,
          recordsTotal: rows.filter((r) => !r.individual).length,
          attributedRentalRevenue: attributedTotal,
          periodRentalRevenue: rentFrom(f),
          notAttributed: {
            otherCharges: f.chargesAssessed.net - rentFrom(f),
            note: 'Late fees, damage and adjustments are not attributed to equipment.',
          },
          ...(outside > 0 && { rentOfOtherCategories: outside }),
          ...(unattributed > 0 && { rentWithoutEquipmentRecord: unattributed }),
          ...(args.by === 'package' && {
            note: 'Package revenue is the rent of package lines; the same rent also counts under its equipment. Never add equipment and package figures together.',
          }),
        },
      };
    },
  },
  {
    name: 'payments',
    domain: 'payments',
    description:
      'Payments and balances. view: received (payments in the period), outstanding_rentals or outstanding_customers (unpaid posted charges now), deposits (held now, collected/refunded in the period, still to collect, still to refund).',
    parameters: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['received', 'outstanding_rentals', 'outstanding_customers', 'deposits'],
        },
        period: PERIOD_PARAM,
        limit: { type: 'integer' },
      },
      required: ['view'],
    },
    schema: z.strictObject({
      view: z.enum(['received', 'outstanding_rentals', 'outstanding_customers', 'deposits']),
      period: periodArg,
      limit: LIMIT(20, 10),
    }),
    async run(args, ctx) {
      if (args.view === 'received') return paymentsReceived(args, ctx);
      if (args.view === 'deposits') return deposits(args, ctx);
      return outstanding(args, ctx);
    },
  },
  {
    name: 'rentalFinancials',
    domain: 'payments',
    description:
      'Financial summary of ONE rental by reference (charges, payments, balance, deposit, invoices and receipts).',
    parameters: {
      type: 'object',
      properties: { reference: { type: 'string' } },
      required: ['reference'],
    },
    schema: z.strictObject({ reference: REFERENCE }),
    async run(args, ctx) {
      const r = await Reservation.findOne({ reference: args.reference });
      if (!r) return toolError('NOT_FOUND', `No rental ${args.reference}.`);
      const entries = await LedgerEntry.find({ reservation: r._id }).sort({ createdAt: 1 }).lean();
      const s = summarizeLedger(entries, r);
      const docs = await FinancialDocument.find(
        { reservation: r._id },
        { number: 1, type: 1, total: 1, issuedAt: 1 },
      )
        .sort({ issuedAt: 1 })
        .limit(10)
        .lean();
      ctx.remember({ topic: 'rental finances', references: [r.reference] });
      const t = s.totals;
      ctx.blocks.add({
        type: 'metrics',
        title: `${r.reference} — money`,
        items: [
          metric('charges', 'Charges posted', s.charges, 'pkr'),
          metric('paid', 'Paid (incl. from deposit)', s.paid, 'pkr'),
          metric(
            'balance',
            s.expectedBalance >= 0 ? 'Balance owed' : 'Credit due to customer',
            Math.abs(s.expectedBalance),
            'pkr',
          ),
          metric('depositHeld', 'Deposit held', s.depositHeld, 'pkr', {
            hint: `Required ${s.depositRequired}`,
          }),
        ],
        links: [reservationLink(r)].filter(Boolean),
      });
      if (docs.length) {
        ctx.blocks.add({
          type: 'table',
          title: 'Invoices and receipts',
          columns: [
            { key: 'number', label: 'Document' },
            { key: 'type', label: 'Type' },
            { key: 'total', label: 'Total', format: 'pkr', align: 'end' },
            { key: 'issued', label: 'Issued', format: 'date' },
          ],
          rows: docs.map((d) => ({
            cells: {
              number: d.number,
              type: d.type.replace(/_/g, ' '),
              total: d.total,
              issued: pktDate(d.issuedAt),
            },
            link: reservationLink(r),
          })),
        });
      }
      return {
        ok: true,
        data: {
          reference: r.reference,
          status: STATUS_LABELS[r.status],
          customer: dataText(r.customerSnapshot?.fullName, 60),
          agreedRent: r.pricing.rentalSubtotal,
          depositRequired: r.pricing.depositTotal,
          charges: {
            rental: t.rental_charge,
            extensions: t.extension_charge,
            lateFees: t.late_fee,
            damage: t.damage_charge,
            missingAccessories: t.missing_accessory_charge,
            adjustments: t.adjustment_charge - t.adjustment_credit,
            total: s.charges,
          },
          paymentsReceived: t.rental_payment,
          paidFromDeposit: t.deposit_deduction,
          refunded: t.refund,
          balance: s.expectedBalance,
          rentalChargePosted: s.rentalChargePosted,
          ...(!s.rentalChargePosted &&
            s.expectedBalance !== s.balance && {
              agreedRentPendingPosting: s.expectedBalance - s.balance,
            }),
          deposit: {
            collected: t.deposit_collected,
            applied: t.deposit_deduction,
            refunded: t.deposit_refund,
            held: s.depositHeld,
          },
          documents: docs.map((d) => ({
            number: d.number,
            type: d.type,
            total: d.total,
            issued: pktDate(d.issuedAt),
          })),
          onlinePayments:
            'RentFlow records payments staff entered; it has no online payment records.',
        },
      };
    },
  },
];

// ---- payments views ---------------------------------------------------------------------------------

async function paymentsReceived(args, ctx) {
  const a = periodFrom(args.period, 'this_month', ctx.now);
  if (a.error) return a.error;
  const p = a.period;
  const range = { $gte: p.start, $lt: p.end };
  const [byMethod, latest, refunds] = await Promise.all([
    LedgerEntry.aggregate([
      { $match: { type: 'rental_payment', createdAt: range } },
      { $group: { _id: '$method', amount: { $sum: '$amount' }, count: { $sum: 1 } } },
      { $sort: { amount: -1 } },
    ]),
    LedgerEntry.find(
      { type: 'rental_payment', createdAt: op(range) },
      { reservation: 1, amount: 1, method: 1, createdAt: 1 },
    )
      .sort({ createdAt: -1 })
      .limit(args.limit)
      .lean(),
    LedgerEntry.aggregate([
      { $match: { type: 'refund', createdAt: range } },
      { $group: { _id: null, amount: { $sum: '$amount' } } },
    ]),
  ]);
  const total = byMethod.reduce((s, m) => s + m.amount, 0);
  const count = byMethod.reduce((s, m) => s + m.count, 0);
  const rs = await Reservation.find(
    { _id: op({ $in: latest.map((e) => e.reservation) }) },
    { reference: 1, customerSnapshot: 1 },
  ).lean();
  const rById = new Map(rs.map((r) => [String(r._id), r]));
  ctx.remember({ topic: 'payments received', period: p });
  ctx.blocks.add({
    type: 'metrics',
    title: 'Payments received',
    period: periodView(p),
    items: [
      metric('paymentsReceived', 'Payments received', total, 'pkr'),
      metric('payments', 'Payments', count, 'count'),
      metric('refundsPaid', 'Refunds paid', refunds[0]?.amount ?? 0, 'pkr'),
      metric('cashCollected', 'Cash collected (net)', total - (refunds[0]?.amount ?? 0), 'pkr'),
    ],
    note: 'Deposits are recorded separately and are not included.',
  });
  if (latest.length) {
    ctx.blocks.add({
      type: 'table',
      title: 'Latest payments',
      period: periodView(p),
      columns: [
        { key: 'reference', label: 'Rental' },
        { key: 'customer', label: 'Customer' },
        { key: 'method', label: 'Method' },
        { key: 'amount', label: 'Amount', format: 'pkr', align: 'end' },
        { key: 'at', label: 'Recorded', format: 'date' },
      ],
      rows: latest.map((e) => {
        const r = rById.get(String(e.reservation));
        return {
          cells: {
            reference: r?.reference ?? '—',
            customer: dataText(r?.customerSnapshot?.fullName, 60) || '—',
            method: (e.method ?? 'other').replace(/_/g, ' '),
            amount: e.amount,
            at: pktDate(e.createdAt),
          },
          link: reservationLink(r),
        };
      }),
      truncated: count > latest.length ? { shown: latest.length, total: count } : null,
    });
  }
  return {
    ok: true,
    data: {
      period: periodView(p),
      paymentsReceived: total,
      payments: count,
      refundsPaid: refunds[0]?.amount ?? 0,
      cashCollected: total - (refunds[0]?.amount ?? 0),
      byMethod: byMethod.map((m) => ({
        method: m._id ?? 'other',
        amount: m.amount,
        count: m.count,
      })),
      note: 'Only payments recorded by staff in RentFlow exist; there are no online payment records. Deposits are separate.',
    },
  };
}

/** Per-reservation signed balance and deposit held, as of `at` (same rules as balancesAsOf). */
async function balancesByReservation(at) {
  return LedgerEntry.aggregate([
    { $match: { createdAt: { $lt: at } } },
    {
      $group: {
        _id: '$reservation',
        balance: {
          $sum: {
            $switch: {
              branches: [
                {
                  case: {
                    $in: [
                      '$type',
                      [
                        'rental_charge',
                        'extension_charge',
                        'late_fee',
                        'damage_charge',
                        'missing_accessory_charge',
                        'adjustment_charge',
                      ],
                    ],
                  },
                  then: '$amount',
                },
                {
                  case: {
                    $in: ['$type', ['adjustment_credit', 'rental_payment', 'deposit_deduction']],
                  },
                  then: { $multiply: ['$amount', -1] },
                },
                { case: { $eq: ['$type', 'refund'] }, then: '$amount' },
              ],
              default: 0,
            },
          },
        },
        deposit: {
          $sum: {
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
          },
        },
      },
    },
  ]);
}

async function outstanding(args, ctx) {
  const rows = (await balancesByReservation(ctx.now)).filter((r) => r.balance > 0);
  const total = rows.reduce((s, r) => s + r.balance, 0);
  const rs = await Reservation.find(
    { _id: op({ $in: rows.map((r) => r._id) }) },
    { reference: 1, customer: 1, customerSnapshot: 1, status: 1, endAt: 1 },
  ).lean();
  const rById = new Map(rs.map((r) => [String(r._id), r]));
  ctx.remember({
    topic:
      args.view === 'outstanding_customers'
        ? 'customers with outstanding balances'
        : 'outstanding balances',
  });
  const byCustomer = new Map();
  for (const row of rows) {
    const r = rById.get(String(row._id));
    const key = r ? String(r.customer) : 'unknown';
    const c = byCustomer.get(key) ?? {
      name: dataText(r?.customerSnapshot?.fullName, 60) || 'Unknown',
      balance: 0,
      rentals: [],
    };
    c.balance += row.balance;
    if (r) c.rentals.push(r.reference);
    byCustomer.set(key, c);
  }
  const customers = [...byCustomer.values()].sort((a, b) => b.balance - a.balance);
  const rentals = rows
    .map((row) => ({ row, r: rById.get(String(row._id)) }))
    .sort((a, b) => b.row.balance - a.row.balance);
  ctx.blocks.add({
    type: 'metrics',
    title: 'Outstanding balances',
    items: [
      metric('outstanding', 'Outstanding now', total, 'pkr'),
      metric('rentals', 'Rentals with a balance', rows.length, 'count'),
      metric('customers', 'Customers who owe', customers.length, 'count'),
    ],
    note: 'Unpaid posted charges. Rent is posted at checkout, so upcoming bookings are not included.',
    links: [link('Rentals to settle', VENDOR_ROUTES.reservations('queue=settlement'))],
  });
  if (args.view === 'outstanding_customers' && customers.length) {
    ctx.blocks.add({
      type: 'table',
      title: 'Customers with outstanding balances',
      columns: [
        { key: 'customer', label: 'Customer' },
        { key: 'rentals', label: 'Rentals' },
        { key: 'balance', label: 'Owed', format: 'pkr', align: 'end' },
      ],
      rows: customers.slice(0, args.limit).map((c) => ({
        cells: {
          customer: c.name,
          rentals: c.rentals.slice(0, 4).join(', '),
          balance: c.balance,
        },
      })),
      truncated:
        customers.length > args.limit ? { shown: args.limit, total: customers.length } : null,
    });
  } else if (rentals.length) {
    ctx.blocks.add({
      type: 'table',
      title: 'Rentals with outstanding balances',
      columns: [
        { key: 'reference', label: 'Rental' },
        { key: 'customer', label: 'Customer' },
        { key: 'status', label: 'Status' },
        { key: 'balance', label: 'Owed', format: 'pkr', align: 'end' },
      ],
      rows: rentals.slice(0, args.limit).map(({ row, r }) => ({
        cells: {
          reference: r?.reference ?? '—',
          customer: dataText(r?.customerSnapshot?.fullName, 60) || '—',
          status: STATUS_LABELS[r?.status] ?? '—',
          balance: row.balance,
        },
        link: reservationLink(r),
      })),
      truncated: rentals.length > args.limit ? { shown: args.limit, total: rentals.length } : null,
    });
  }
  return {
    ok: true,
    data: {
      asOf: pkt(ctx.now),
      outstandingTotal: total,
      rentalsWithBalance: rows.length,
      customersWithBalance: customers.length,
      ...(args.view === 'outstanding_customers'
        ? {
            customers: customers
              .slice(0, args.limit)
              .map((c) => ({ name: c.name, owed: c.balance, rentals: c.rentals.length })),
          }
        : {
            rentals: rentals.slice(0, args.limit).map(({ row, r }) => ({
              reference: r?.reference,
              customer: dataText(r?.customerSnapshot?.fullName, 60),
              status: STATUS_LABELS[r?.status],
              owed: row.balance,
            })),
          }),
      note: 'Rent is posted at checkout; approved bookings not yet picked up owe nothing yet.',
    },
  };
}

async function deposits(args, ctx) {
  const a = periodFrom(args.period, 'this_month', ctx.now);
  if (a.error) return a.error;
  const p = a.period;
  const [held, t] = await Promise.all([
    balancesByReservation(ctx.now),
    ledgerTotals(p.start, p.end),
  ]);
  const heldRows = held.filter((r) => r.deposit !== 0);
  const heldTotal = held.reduce((s, r) => s + r.deposit, 0);
  const rs = await Reservation.find(
    {
      $or: [
        { _id: op({ $in: heldRows.map((r) => r._id) }) },
        { status: op({ $in: OPEN_DEPOSIT_STATUSES }), 'pricing.depositTotal': op({ $gt: 0 }) },
      ],
    },
    { reference: 1, status: 1, customerSnapshot: 1, pricing: 1, startAt: 1 },
  ).lean();
  const heldById = new Map(held.map((r) => [String(r._id), r.deposit]));
  const toCollect = rs
    .filter((r) => OPEN_DEPOSIT_STATUSES.includes(r.status))
    .map((r) => ({
      r,
      missing: Math.max(0, r.pricing.depositTotal - Math.max(0, heldById.get(String(r._id)) ?? 0)),
    }))
    .filter((x) => x.missing > 0);
  const toRefund = rs
    .filter((r) => RETURNED_STATUSES.includes(r.status) && (heldById.get(String(r._id)) ?? 0) > 0)
    .map((r) => ({ r, held: heldById.get(String(r._id)) }));
  const f = financialFrom(t);
  ctx.remember({ topic: 'deposits', period: p });
  ctx.blocks.add({
    type: 'metrics',
    title: 'Refundable deposits',
    period: periodView(p),
    items: [
      metric('depositsHeld', 'Held now', heldTotal, 'pkr', {
        hint: 'Owed back unless applied to charges',
      }),
      metric('depositsCollected', 'Collected in period', f.deposits.collected, 'pkr'),
      metric('depositsRefunded', 'Refunded in period', f.deposits.refunded, 'pkr'),
      metric('depositsApplied', 'Applied to charges in period', f.deposits.appliedToCharges, 'pkr'),
      metric(
        'toRefund',
        'Held on returned rentals',
        toRefund.reduce((s, x) => s + x.held, 0),
        'pkr',
      ),
      metric(
        'toCollect',
        'Still to collect',
        toCollect.reduce((s, x) => s + x.missing, 0),
        'pkr',
      ),
    ],
    note: 'Deposits are refundable and never counted as revenue.',
  });
  const list = [
    ...toRefund.map((x) => ({ ...x, kind: 'refund' })),
    ...toCollect.map((x) => ({ ...x, kind: 'collect' })),
  ];
  if (list.length) {
    ctx.blocks.add({
      type: 'table',
      title: 'Pending deposit obligations',
      columns: [
        { key: 'reference', label: 'Rental' },
        { key: 'customer', label: 'Customer' },
        { key: 'status', label: 'Status' },
        { key: 'obligation', label: 'Obligation' },
        { key: 'amount', label: 'Amount', format: 'pkr', align: 'end' },
      ],
      rows: list.slice(0, args.limit).map((x) => ({
        cells: {
          reference: x.r.reference,
          customer: dataText(x.r.customerSnapshot?.fullName, 60),
          status: STATUS_LABELS[x.r.status],
          obligation: x.kind === 'refund' ? 'Refund or apply' : 'Collect at pickup',
          amount: x.kind === 'refund' ? x.held : x.missing,
        },
        link: reservationLink(x.r),
      })),
      truncated: list.length > args.limit ? { shown: args.limit, total: list.length } : null,
    });
  }
  return {
    ok: true,
    data: {
      period: periodView(p),
      heldNow: heldTotal,
      rentalsHoldingDeposits: heldRows.filter((r) => r.deposit > 0).length,
      collectedInPeriod: f.deposits.collected,
      refundedInPeriod: f.deposits.refunded,
      appliedToChargesInPeriod: f.deposits.appliedToCharges,
      heldOnReturnedRentals: {
        count: toRefund.length,
        amount: toRefund.reduce((s, x) => s + x.held, 0),
      },
      stillToCollect: {
        count: toCollect.length,
        amount: toCollect.reduce((s, x) => s + x.missing, 0),
      },
      note: 'Deposits are refundable and never revenue.',
    },
  };
}

export { resolveBusinessPeriod };
