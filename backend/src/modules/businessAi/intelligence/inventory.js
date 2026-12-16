import { ApiError } from '../../../utils/ApiError.js';
import { op } from '../../../utils/query.js';
import { utilizationAnalytics } from '../../analytics/analytics.service.js';
import { Equipment } from '../../inventory/equipment.model.js';
import { EquipmentUnit } from '../../inventory/unit.model.js';
import { VENDOR_ROUTES } from '../blocks.js';
import { dataText } from '../common.js';
import { periodView, resolveBusinessPeriod } from '../periods.js';
import { revenueByGroup } from '../tools/finance.js';
import { interpretFacts } from './interpret.js';
import { BusinessInsight } from './models.js';
import { capacityOutlook, maintenanceConflicts } from './shortages.js';

/**
 * Batch AI-4 — Inventory intelligence. Every figure is computed here with the Batch AI-2
 * metric definitions:
 *   utilization   = utilizationAnalytics (checked-out hours ÷ in-service hours, elapsed part);
 *   rental revenue = revenueByGroup(period, 'equipment') (rent attributed to equipment,
 *                    deposits excluded) and its share of the attributed total;
 *   current status = units now (in service / maintenance / retired) — kept SEPARATE from
 *                    historical utilization;
 *   shortages / maintenance conflicts = the shared capacity checks (next 14 days).
 *
 * Insufficient history is never read as low demand: an item with less than
 * MIN_HISTORY_DAYS of in-service time per unit in the period is "insufficient data" and is
 * excluded from the underutilized / idle labels. No forecasting, no automatic purchases,
 * price or status changes.
 */

export const MIN_HISTORY_DAYS = 14;
export const INSIGHT_PERIODS = Object.freeze([
  'last_30_days',
  'last_90_days',
  'this_month',
  'last_month',
  'this_year',
]);
const HIGH_UTILIZATION = 70;
const LOW_UTILIZATION = 10;

const round1 = (n) => Math.round(n * 10) / 10;

export async function inventoryFacts(preset, now = new Date()) {
  if (!INSIGHT_PERIODS.includes(preset))
    throw ApiError.validation([
      { path: 'period', message: `Use one of ${INSIGHT_PERIODS.join(', ')}` },
    ]);
  const period = resolveBusinessPeriod({ preset }, now);
  const [util, revenue, equipment, units, capacity, conflicts] = await Promise.all([
    utilizationAnalytics(period, {}, now),
    revenueByGroup(period, 'equipment'),
    Equipment.find(
      { status: op({ $ne: 'archived' }) },
      { name: 1, status: 1, category: 1, pricing: 1 },
    )
      .populate('category', 'name')
      .lean(),
    EquipmentUnit.aggregate([
      {
        $group: {
          _id: '$equipment',
          total: { $sum: 1 },
          maintenance: { $sum: { $cond: [{ $eq: ['$status', 'maintenance'] }, 1, 0] } },
          retired: { $sum: { $cond: [{ $eq: ['$status', 'retired'] }, 1, 0] } },
          out: { $sum: { $cond: [{ $eq: ['$physicalState', 'checked_out'] }, 1, 0] } },
        },
      },
    ]),
    capacityOutlook({ now, days: 14 }),
    maintenanceConflicts({ now, days: 14 }),
  ]);
  const utilBy = new Map(util.byEquipment.map((r) => [r.equipment.id, r]));
  const revBy = new Map(revenue.rows.map((r) => [r.key, r]));
  const unitsBy = new Map(units.map((u) => [String(u._id), u]));
  const shortBy = new Map(capacity.rows.map((r) => [r.equipmentId, r]));
  const conflictIds = new Set(conflicts.rows.flatMap((r) => r.units.map((u) => u.equipmentId)));
  const totalRevenue = revenue.attributedTotal;
  const rows = equipment.map((e) => {
    const id = String(e._id);
    const u = utilBy.get(id);
    const rev = revBy.get(id);
    const now_ = unitsBy.get(id) ?? { total: 0, maintenance: 0, retired: 0, out: 0 };
    const inService = now_.total - now_.maintenance - now_.retired;
    const historyDays = u && u.units ? round1(u.availableServiceHours / u.units / 24) : 0;
    const sufficient = historyDays >= MIN_HISTORY_DAYS;
    const labels = [];
    if (u?.checkouts > 0 && util.frequentlyRented.some((f) => f.equipment.id === id))
      labels.push('frequently_rented');
    if (sufficient && u.utilizationPercent !== null && u.utilizationPercent >= HIGH_UTILIZATION)
      labels.push('high_utilization');
    if (sufficient && (u?.utilizationPercent ?? 0) < LOW_UTILIZATION && (u?.checkouts ?? 0) > 0)
      labels.push('underutilized');
    if (sufficient && (u?.checkouts ?? 0) === 0 && !shortBy.has(id)) labels.push('idle');
    if (!sufficient) labels.push('insufficient_history');
    const shortage = shortBy.get(id);
    if (shortage) labels.push(shortage.level);
    if (conflictIds.has(id)) labels.push('maintenance_conflict');
    return {
      key: `E${id.slice(-6)}`,
      equipmentId: id,
      name: dataText(e.name, 80),
      category: e.category?.name ?? null,
      dailyRate: e.pricing?.dailyRate ?? null,
      link: VENDOR_ROUTES.equipment(id),
      history: {
        utilizationPercent: sufficient ? (u?.utilizationPercent ?? null) : null,
        measuredUtilizationPercent: u?.utilizationPercent ?? null,
        checkouts: u?.checkouts ?? 0,
        checkedOutHours: u?.checkedOutHours ?? 0,
        inServiceDaysPerUnit: historyDays,
        sufficient,
        revenue: rev?.revenue ?? 0,
        revenueSharePercent:
          totalRevenue > 0 ? round1(((rev?.revenue ?? 0) / totalRevenue) * 100) : 0,
        rentals: rev?.rentals ?? 0,
      },
      current: {
        units: now_.total,
        inService,
        withCustomers: now_.out,
        inMaintenance: now_.maintenance,
        retired: now_.retired,
      },
      upcoming: shortage
        ? {
            level: shortage.level,
            peakDemand:
              shortage.level === 'shortage' ? shortage.committedPeak : shortage.requestedPeak,
            inService: shortage.inServiceUnits,
            peakAt: shortage.peakAt,
          }
        : null,
      labels,
    };
  });
  rows.sort(
    (a, b) =>
      b.history.revenue - a.history.revenue ||
      (b.history.utilizationPercent ?? -1) - (a.history.utilizationPercent ?? -1) ||
      a.name.localeCompare(b.name),
  );
  rows.forEach((r, i) => (r.rank = i + 1));
  const has = (label) => rows.filter((r) => r.labels.includes(label));
  return {
    period: periodView(period),
    preset,
    definitions: {
      utilization: util.methodology,
      revenue:
        'Rental charges attributed to each equipment item in the period. Refundable deposits are not revenue.',
      insufficientHistory: `Fewer than ${MIN_HISTORY_DAYS} in-service days per unit in this period: too little history to judge demand. This is not evidence of low demand.`,
      current: "Current status is today's unit snapshot, separate from historical utilization.",
    },
    limitation: util.capacityNote,
    fleet: {
      utilizationPercent: util.total.utilizationPercent,
      checkouts: util.total.checkouts,
      units: util.total.units,
      attributedRevenue: totalRevenue,
    },
    rows,
    groups: {
      frequentlyRented: has('frequently_rented').map((r) => r.key),
      highUtilization: has('high_utilization').map((r) => r.key),
      underutilized: has('underutilized').map((r) => r.key),
      idle: has('idle').map((r) => r.key),
      insufficientHistory: has('insufficient_history').map((r) => r.key),
      shortages: rows.filter((r) => r.upcoming).map((r) => r.key),
      maintenanceConflicts: has('maintenance_conflict').map((r) => r.key),
    },
    maintenanceConflicts: conflicts.rows.slice(0, 6).map((c) => ({
      reference: c.reference,
      pickup: c.pickup,
      units: c.units.map((u) => `${u.assetCode} (${u.equipment})`),
    })),
  };
}

/** Evidence-based recommendation candidates (never executed; a person decides). */
export function inventoryRecommendations(f) {
  const by = new Map(f.rows.map((r) => [r.key, r]));
  const out = [];
  const add = (key, kind, row, title, evidence) =>
    out.push({ key, kind, item: row.key, name: row.name, link: row.link, title, evidence });
  for (const k of f.groups.shortages) {
    const r = by.get(k);
    if (r.upcoming.level === 'fully_booked') continue;
    add(
      `short_${k}`,
      'shortage',
      r,
      `Check capacity for ${r.name}`,
      `${r.upcoming.peakDemand} units booked or requested at peak (${r.upcoming.peakAt}); ${r.upcoming.inService} in service.`,
    );
  }
  for (const k of f.groups.maintenanceConflicts) {
    const r = by.get(k);
    add(
      `maint_${k}`,
      'maintenance',
      r,
      `Finish maintenance or reassign units of ${r.name}`,
      `${r.current.inMaintenance} unit(s) in maintenance are assigned to upcoming bookings.`,
    );
  }
  for (const k of f.groups.highUtilization) {
    const r = by.get(k);
    add(
      `expand_${k}`,
      'expansion',
      r,
      `Consider adding units of ${r.name}`,
      `${r.history.utilizationPercent}% utilization over ${r.history.inServiceDaysPerUnit} in-service days per unit; ${r.history.checkouts} checkouts.`,
    );
  }
  for (const k of f.groups.idle) {
    const r = by.get(k);
    add(
      `idle_${k}`,
      'idle',
      r,
      `Review the listing of ${r.name}`,
      `No checkouts in ${f.period.label} across ${r.history.inServiceDaysPerUnit} in-service days per unit.`,
    );
  }
  for (const k of f.groups.underutilized) {
    const r = by.get(k);
    add(
      `low_${k}`,
      'underutilized',
      r,
      `Promote or bundle ${r.name}`,
      `${r.history.utilizationPercent}% utilization (${r.history.checkouts} checkouts) in ${f.period.label}.`,
    );
  }
  return out.slice(0, 12);
}

const SYSTEM =
  'You explain inventory performance for an equipment rental shop. Use ONLY the facts. Utilization history and current unit status are different things; items marked insufficient_history have too little data to judge demand and must never be called low-demand. Order the candidate recommendation keys by business impact with a one-sentence evidence-based reason, and optionally explain up to 8 item keys in one sentence each. No forecasts, no purchases or price changes as done facts, no invented figures. Call publish_insight once.';

export function inventoryView(doc) {
  if (!doc?.facts) return null;
  const recs = inventoryRecommendations(doc.facts);
  const ai = doc.interpretation;
  const reasons = new Map(
    (ai?.priorities ?? []).map((p, i) => [p.key, { reason: p.reason, order: i }]),
  );
  const ordered = [...recs].sort(
    (a, b) => (reasons.get(a.key)?.order ?? 99) - (reasons.get(b.key)?.order ?? 99),
  );
  const notes = new Map((ai?.items ?? []).map((i) => [i.key, i.text]));
  const f = doc.facts;
  return {
    period: f.period,
    preset: f.preset,
    generatedAt: doc.generatedAt,
    source: doc.source,
    fallbackReason: doc.fallbackReason ?? null,
    headline:
      ai?.headline ??
      (recs.length
        ? `${recs.length} evidence-based suggestion(s) for ${f.period.label}.`
        : `No inventory issues found for ${f.period.label}.`),
    summary:
      ai?.summary ??
      `Fleet utilization ${f.fleet.utilizationPercent ?? '—'}% over ${f.fleet.units} units; ${f.groups.insufficientHistory.length} item(s) have too little history to judge.`,
    recommendations: ordered.map((r) => ({ ...r, reason: reasons.get(r.key)?.reason ?? null })),
    rows: f.rows.map((r) => ({ ...r, note: notes.get(r.key) ?? null })),
    groups: f.groups,
    fleet: f.fleet,
    definitions: f.definitions,
    limitation: f.limitation,
    maintenanceConflicts: f.maintenanceConflicts,
  };
}

export function createInventoryInsightService({ env, provider }) {
  async function get(
    user,
    { preset = 'last_30_days', refresh = false, trigger = 'visit', now = new Date() } = {},
  ) {
    if (!INSIGHT_PERIODS.includes(preset))
      throw ApiError.validation([
        { path: 'period', message: `Use one of ${INSIGHT_PERIODS.join(', ')}` },
      ]);
    // One cache entry per preset and Karachi day (figures change daily, not per visit).
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now);
    const key = `${preset}:${day}`;
    const cached = await BusinessInsight.findOne({ kind: 'inventory', key }).lean();
    if (cached?.generatedAt && !refresh) return { insights: inventoryView(cached), cached: true };
    if (cached?.generatedAt && refresh && now - cached.generatedAt < 60_000)
      return { insights: inventoryView(cached), cached: true, throttled: true };
    const leased = await BusinessInsight.findOneAndUpdate(
      { kind: 'inventory', key, $or: [{ busyUntil: null }, { busyUntil: op({ $lte: now }) }] },
      { $set: { busyUntil: new Date(now.getTime() + 60_000) }, $inc: { generation: 1 } },
      { upsert: true, returnDocument: 'after' },
    )
      .lean()
      .catch((error) => (error?.code === 11000 ? null : Promise.reject(error)));
    if (!leased) {
      if (cached?.generatedAt)
        return { insights: inventoryView(cached), cached: true, inProgress: true };
      throw new ApiError(
        409,
        'INSIGHTS_IN_PROGRESS',
        'The insights are being prepared. Try again in a moment.',
      );
    }
    try {
      const facts = await inventoryFacts(preset, now);
      const recs = inventoryRecommendations(facts);
      const compact = {
        period: facts.period,
        definitions: facts.definitions,
        fleet: facts.fleet,
        items: facts.rows.slice(0, 25).map((r) => ({
          key: r.key,
          name: r.name,
          rank: r.rank,
          history: r.history,
          current: r.current,
          upcoming: r.upcoming,
          labels: r.labels,
        })),
        recommendations: recs.map(({ key, kind, name, title, evidence }) => ({
          key,
          kind,
          name,
          title,
          evidence,
        })),
      };
      const ai = await interpretFacts({
        provider,
        env,
        user,
        feature: 'inventory_insights',
        system: SYSTEM,
        facts: compact,
        candidateKeys: recs.map((r) => r.key),
        itemKeys: compact.items.map((i) => i.key),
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
        insights: inventoryView(
          doc ?? {
            facts,
            interpretation: ai.interpretation,
            source: ai.source,
            generatedAt: new Date(),
          },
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
