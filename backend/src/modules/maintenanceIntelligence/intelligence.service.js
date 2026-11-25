import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { Equipment } from '../inventory/equipment.model.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { Inspection } from '../operations/inspection.model.js';
import { ACTIVE_MAINTENANCE, MaintenanceRecord } from '../operations/maintenance.model.js';
import { Reservation } from '../reservations/reservation.model.js';

/**
 * Evidence-based maintenance intelligence (Phase 8). NOT a predictive model:
 * RentFlow has no validated failure history, so it computes transparent
 * indicators from actual records and applies configurable OPERATIONAL REVIEW
 * RULES. Classifications never take a unit out of service — the existing
 * maintenance and availability rules stay authoritative.
 */

export const CLASSIFICATIONS = Object.freeze([
  'maintenance_required',
  'high_priority_review',
  'review_recommended',
  'normal',
]);

/** Operational review rules (defaults; vendors can change them). */
export const DEFAULT_THRESHOLDS = Object.freeze({
  recentWindowDays: 90,
  failedInspectionsForReview: 1,
  failedInspectionsForHighPriority: 2,
  maintenanceIncidentsForReview: 2,
  maintenanceIncidentsForHighPriority: 3,
  conditionIssuesForReview: 2,
  rentalsSinceMaintenanceForReview: 15,
  rentalHoursSinceMaintenanceForReview: 500,
});

const thresholdsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'maintenance_review' },
    ...Object.fromEntries(
      Object.keys(DEFAULT_THRESHOLDS).map((k) => [
        k,
        { type: Number, required: true, min: 1, max: 100_000 },
      ]),
    ),
    version: { type: Number, default: 1 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
export const MaintenanceReviewSettings =
  mongoose.models.MaintenanceReviewSettings ??
  mongoose.model('MaintenanceReviewSettings', thresholdsSchema);

export async function getThresholds() {
  const doc = await MaintenanceReviewSettings.findById('maintenance_review').lean();
  return doc
    ? { ...DEFAULT_THRESHOLDS, ...pickThresholds(doc), version: doc.version }
    : { ...DEFAULT_THRESHOLDS, version: 0 };
}
const pickThresholds = (doc) =>
  Object.fromEntries(Object.keys(DEFAULT_THRESHOLDS).map((k) => [k, doc[k]]));

export async function updateThresholds(vendor, { version, ...values }) {
  const current = await getThresholds();
  if (current.version !== version) {
    throw new ApiError(
      409,
      'SETTINGS_CHANGED',
      'The review thresholds were changed by someone else. Reload and try again.',
    );
  }
  const next = { ...pickThresholds(current), ...values };
  const filter =
    current.version === 0 ? { _id: 'maintenance_review' } : { _id: 'maintenance_review', version };
  try {
    await MaintenanceReviewSettings.findOneAndUpdate(
      filter,
      { $set: { ...next, updatedBy: vendor._id }, $inc: { version: 1 } },
      { upsert: current.version === 0, returnDocument: 'after' },
    );
  } catch (error) {
    if (error?.code === 11000) throw new ApiError(409, 'SETTINGS_CHANGED', 'Reload and try again.');
    throw error;
  }
  const after = await getThresholds();
  if (after.version !== version + 1)
    throw new ApiError(409, 'SETTINGS_CHANGED', 'Reload and try again.');
  return after;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;
const round1 = (n) => Math.round(n * 10) / 10;

/** Indicators for each unit, from actual records only. */
export async function computeIndicators(unitIds, now = new Date()) {
  const ids = unitIds.map((id) => new mongoose.Types.ObjectId(String(id)));
  const [units, reservations, inspections, maintenance, upcoming] = await Promise.all([
    EquipmentUnit.find(
      { _id: op({ $in: ids }) },
      {
        assetCode: 1,
        equipment: 1,
        status: 1,
        createdAt: 1,
        acquiredOn: 1,
        retiredAt: 1,
        conditionGrade: 1,
      },
    ).lean(),
    Reservation.find(
      { allocations: op({ $elemMatch: { unit: { $in: ids }, checkedOutAt: { $ne: null } } }) },
      { 'allocations.unit': 1, 'allocations.checkedOutAt': 1, 'allocations.returnedAt': 1 },
    ).lean(),
    Inspection.find(
      { unit: op({ $in: ids }) },
      {
        unit: 1,
        result: 1,
        conditionGrade: 1,
        damageDescription: 1,
        faultDescription: 1,
        recommendedAction: 1,
        createdAt: 1,
        reservation: 1,
      },
    )
      .sort({ createdAt: -1 })
      .lean(),
    MaintenanceRecord.find(
      { unit: op({ $in: ids }) },
      { unit: 1, status: 1, fault: 1, openedAt: 1, completedAt: 1, outcome: 1, source: 1 },
    )
      .sort({ openedAt: -1 })
      .lean(),
    Reservation.find(
      {
        allocatedUnits: op({ $in: ids }),
        status: op({ $in: ['pending_confirmation', 'confirmed', 'preparing', 'ready_for_pickup'] }),
        startAt: op({ $gt: now }),
      },
      { reference: 1, startAt: 1, allocatedUnits: 1, status: 1 },
    )
      .sort({ startAt: 1 })
      .limit(500)
      .lean(),
  ]);

  return units.map((unit) => {
    const key = String(unit._id);
    const rentals = reservations.flatMap((r) =>
      r.allocations.filter((a) => String(a.unit) === key && a.checkedOutAt),
    );
    const unitInspections = inspections.filter((i) => String(i.unit) === key);
    const unitMaintenance = maintenance.filter((m) => String(m.unit) === key);
    const lastCompleted = unitMaintenance.find((m) => m.status === 'completed' && m.completedAt);
    const since = lastCompleted?.completedAt ?? null;
    const rentalMs = (a) => (a.returnedAt ?? now).getTime() - a.checkedOutAt.getTime();
    const sinceRentals = since ? rentals.filter((a) => a.checkedOutAt >= since) : rentals;
    const active = unitMaintenance.find((m) => ACTIVE_MAINTENANCE.includes(m.status)) ?? null;
    return {
      unit,
      rentalCount: rentals.length,
      recordedRentalHours: round1(rentals.reduce((s, a) => s + rentalMs(a), 0) / HOUR),
      lastCompletedMaintenanceAt: since,
      daysSinceLastMaintenance: since ? Math.floor((now - since) / DAY) : null,
      rentalsSinceLastMaintenance: sinceRentals.length,
      rentalHoursSinceLastMaintenance: round1(
        sinceRentals.reduce((s, a) => s + rentalMs(a), 0) / HOUR,
      ),
      // Without a completed maintenance record the "since" figures cover the unit's whole recorded history.
      sinceBasis: since ? 'last_completed_maintenance' : 'all_recorded_history',
      inspections: unitInspections,
      maintenance: unitMaintenance,
      activeMaintenance: active,
      maintenanceDowntimeHours: round1(
        unitMaintenance.reduce(
          (s, m) => s + ((m.completedAt ?? now).getTime() - m.openedAt.getTime()),
          0,
        ) / HOUR,
      ),
      upcoming: upcoming.filter((r) => r.allocatedUnits.some((u) => String(u) === key)),
    };
  });
}

/** Classification with the deterministic reasons that triggered it. */
export function classify(ind, t, now = new Date()) {
  const windowStart = new Date(now.getTime() - t.recentWindowDays * DAY);
  const recentFailures = ind.inspections.filter(
    (i) => i.result === 'fail' && i.createdAt >= windowStart,
  ).length;
  const totalFailures = ind.inspections.filter((i) => i.result === 'fail').length;
  const recentIncidents = ind.maintenance.filter((m) => m.openedAt >= windowStart).length;
  const conditionIssues = ind.inspections.filter(
    (i) =>
      i.createdAt >= windowStart &&
      (i.damageDescription || ['fair', 'poor'].includes(i.conditionGrade)),
  ).length;
  const reasons = [];
  const add = (code, level, text, values) => reasons.push({ code, level, text, values });

  if (ind.unit.status === 'maintenance' || ind.activeMaintenance) {
    add(
      'maintenance_hold',
      'maintenance_required',
      'The unit is already in maintenance / has an open maintenance record.',
      {
        unitStatus: ind.unit.status,
        openMaintenance: Boolean(ind.activeMaintenance),
      },
    );
  }
  if (recentFailures >= t.failedInspectionsForHighPriority) {
    add(
      'repeated_failed_inspections',
      'high_priority_review',
      `${recentFailures} failed inspections in the last ${t.recentWindowDays} days.`,
      {
        recentFailures,
        threshold: t.failedInspectionsForHighPriority,
        windowDays: t.recentWindowDays,
      },
    );
  } else if (recentFailures >= t.failedInspectionsForReview) {
    add(
      'recent_failed_inspection',
      'review_recommended',
      `${recentFailures} failed inspection(s) in the last ${t.recentWindowDays} days.`,
      { recentFailures, threshold: t.failedInspectionsForReview, windowDays: t.recentWindowDays },
    );
  }
  if (recentIncidents >= t.maintenanceIncidentsForHighPriority) {
    add(
      'frequent_maintenance',
      'high_priority_review',
      `${recentIncidents} maintenance incidents in the last ${t.recentWindowDays} days.`,
      {
        recentIncidents,
        threshold: t.maintenanceIncidentsForHighPriority,
        windowDays: t.recentWindowDays,
      },
    );
  } else if (recentIncidents >= t.maintenanceIncidentsForReview) {
    add(
      'multiple_maintenance_incidents',
      'review_recommended',
      `${recentIncidents} maintenance incidents in the last ${t.recentWindowDays} days.`,
      {
        recentIncidents,
        threshold: t.maintenanceIncidentsForReview,
        windowDays: t.recentWindowDays,
      },
    );
  }
  if (conditionIssues >= t.conditionIssuesForReview) {
    add(
      'repeated_condition_issues',
      'review_recommended',
      `${conditionIssues} inspections recorded damage or a fair/poor condition in the last ${t.recentWindowDays} days.`,
      { conditionIssues, threshold: t.conditionIssuesForReview, windowDays: t.recentWindowDays },
    );
  }
  if (ind.rentalsSinceLastMaintenance >= t.rentalsSinceMaintenanceForReview) {
    add(
      'high_usage_rentals',
      'review_recommended',
      `${ind.rentalsSinceLastMaintenance} rentals ${ind.sinceBasis === 'last_completed_maintenance' ? 'since the last completed maintenance' : 'recorded with no completed maintenance on record'}.`,
      { rentals: ind.rentalsSinceLastMaintenance, threshold: t.rentalsSinceMaintenanceForReview },
    );
  }
  if (ind.rentalHoursSinceLastMaintenance >= t.rentalHoursSinceMaintenanceForReview) {
    add(
      'high_usage_hours',
      'review_recommended',
      `${ind.rentalHoursSinceLastMaintenance} rental hours ${ind.sinceBasis === 'last_completed_maintenance' ? 'since the last completed maintenance' : 'recorded with no completed maintenance on record'}.`,
      {
        hours: ind.rentalHoursSinceLastMaintenance,
        threshold: t.rentalHoursSinceMaintenanceForReview,
      },
    );
  }
  const order = (level) => CLASSIFICATIONS.indexOf(level);
  const classification = reasons.length
    ? reasons.map((r) => r.level).sort((a, b) => order(a) - order(b))[0]
    : 'normal';
  const dataSufficiency =
    ind.rentalCount === 0 && ind.inspections.length === 0 && ind.maintenance.length === 0
      ? 'insufficient'
      : ind.rentalCount < 3 && ind.inspections.length < 2
        ? 'limited'
        : 'adequate';
  return {
    classification,
    reasons,
    recentFailures,
    totalFailures,
    recentIncidents,
    conditionIssues,
    dataSufficiency,
  };
}

const id = (v) => (v ? String(v) : null);

/** Serializable vendor view of one unit's intelligence (no customer data). */
export function unitIntelligenceView(ind, result, equipment) {
  return {
    unit: {
      id: id(ind.unit._id),
      assetCode: ind.unit.assetCode,
      status: ind.unit.status,
      conditionGrade: ind.unit.conditionGrade ?? null,
      addedAt: ind.unit.createdAt,
      acquiredOn: ind.unit.acquiredOn ?? null,
    },
    equipment: equipment
      ? { id: id(equipment._id), name: equipment.name, slug: equipment.slug }
      : null,
    classification: result.classification,
    reasons: result.reasons,
    dataSufficiency: result.dataSufficiency,
    indicators: {
      rentalCount: ind.rentalCount,
      recordedRentalHours: ind.recordedRentalHours,
      lastCompletedMaintenanceAt: ind.lastCompletedMaintenanceAt,
      daysSinceLastMaintenance: ind.daysSinceLastMaintenance,
      rentalsSinceLastMaintenance: ind.rentalsSinceLastMaintenance,
      rentalHoursSinceLastMaintenance: ind.rentalHoursSinceLastMaintenance,
      sinceBasis: ind.sinceBasis,
      inspectionCount: ind.inspections.length,
      failedInspections: result.totalFailures,
      recentFailedInspections: result.recentFailures,
      repeatedConditionIssues: result.conditionIssues,
      maintenanceIncidents: ind.maintenance.length,
      recentMaintenanceIncidents: result.recentIncidents,
      maintenanceDowntimeHours: ind.maintenanceDowntimeHours,
      // Fault categories are free text in RentFlow: no structured categories are recorded.
      maintenanceCategories: 'not_recorded',
      outstandingMaintenance: ind.activeMaintenance
        ? {
            id: id(ind.activeMaintenance._id),
            status: ind.activeMaintenance.status,
            openedAt: ind.activeMaintenance.openedAt,
          }
        : null,
      upcomingReservations: ind.upcoming.slice(0, 10).map((r) => ({
        id: id(r._id),
        reference: r.reference,
        startAt: r.startAt,
        status: r.status,
      })),
    },
    history: {
      inspections: ind.inspections.slice(0, 10).map((i) => ({
        id: id(i._id),
        at: i.createdAt,
        result: i.result,
        conditionGrade: i.conditionGrade,
        damage: (i.damageDescription ?? '').slice(0, 300),
        fault: (i.faultDescription ?? '').slice(0, 300),
        recommendedAction: i.recommendedAction,
      })),
      maintenance: ind.maintenance.slice(0, 10).map((m) => ({
        id: id(m._id),
        status: m.status,
        fault: (m.fault ?? '').slice(0, 300),
        openedAt: m.openedAt,
        completedAt: m.completedAt,
        outcome: m.outcome,
      })),
    },
  };
}

/** Overview of every in-service or maintenance unit (retired units excluded). */
export async function intelligenceOverview(
  { classification, equipment, limit = 100 } = {},
  now = new Date(),
) {
  const t = await getThresholds();
  const units = await EquipmentUnit.find(
    {
      status: op({ $in: ['available', 'maintenance'] }),
      ...(equipment && { equipment: new mongoose.Types.ObjectId(equipment) }),
    },
    { _id: 1, equipment: 1 },
  )
    .limit(2000)
    .lean();
  const indicators = await computeIndicators(
    units.map((u) => u._id),
    now,
  );
  const eq = await Equipment.find(
    { _id: op({ $in: units.map((u) => u.equipment) }) },
    { name: 1, slug: 1 },
  ).lean();
  const eqById = new Map(eq.map((e) => [String(e._id), e]));
  const views = indicators.map((ind) =>
    unitIntelligenceView(ind, classify(ind, t, now), eqById.get(String(ind.unit.equipment))),
  );
  const counts = Object.fromEntries(
    CLASSIFICATIONS.map((c) => [c, views.filter((v) => v.classification === c).length]),
  );
  const order = (c) => CLASSIFICATIONS.indexOf(c);
  const filtered = views
    .filter((v) => !classification || v.classification === classification)
    .sort(
      (a, b) =>
        order(a.classification) - order(b.classification) || b.reasons.length - a.reasons.length,
    )
    .slice(0, limit);
  return { thresholds: t, counts, units: filtered, total: views.length };
}

export async function unitIntelligence(unitId, now = new Date()) {
  if (!mongoose.isValidObjectId(unitId)) throw ApiError.notFound('Unit not found');
  const t = await getThresholds();
  const [ind] = await computeIndicators([unitId], now);
  if (!ind) throw ApiError.notFound('Unit not found');
  const equipment = await Equipment.findById(ind.unit.equipment, { name: 1, slug: 1 }).lean();
  return { thresholds: t, view: unitIntelligenceView(ind, classify(ind, t, now), equipment) };
}

/** Counts for the vendor dashboard. */
export async function reviewCounts(now = new Date()) {
  const { counts } = await intelligenceOverview({ limit: 0 }, now);
  return counts;
}
