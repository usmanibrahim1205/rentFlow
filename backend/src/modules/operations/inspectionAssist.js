import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { Equipment } from '../inventory/equipment.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { allocationForUnit } from './common.js';
import { ensureAllocations } from './lifecycle.js';

/**
 * Phase 6 — inspection assistance. Everything here PREPARES staff work; nothing records an
 * inspection on its own:
 *
 * - `inspectionDraft` pre-fills the form: outgoing grade, missing accessories priced from
 *   the shop's approved price list, and the findings staff accepted or edited in the AI
 *   photo analysis (so they are not typed twice). Pending / dismissed findings are never
 *   copied. The suggested result is only "pass" when nothing at all was found.
 * - `streamlinedCandidates` lists returned units that are eligible for the one-step
 *   "passed, unchanged" confirmation: everything came back, the customer reported nothing,
 *   and no open AI finding exists. Staff still confirm condition, function and safety.
 */

const OPEN_DECISIONS = new Set(['pending', 'accepted', 'edited']);

/** Price of each missing accessory from the equipment's approved list. */
export function priceMissingAccessories(equipment, missing) {
  const prices = new Map(
    (equipment?.accessoryReplacementPrices ?? []).map((p) => [p.name.toLowerCase(), p.price]),
  );
  const priced = [];
  const unpriced = [];
  for (const name of missing) {
    const price = prices.get(name.toLowerCase());
    if (price == null) unpriced.push(name);
    else priced.push({ name, price });
  }
  return {
    priced,
    unpriced,
    total: priced.reduce((sum, p) => sum + p.price, 0),
    complete: missing.length > 0 && unpriced.length === 0,
  };
}

async function latestAnalysis(allocation) {
  const Analysis = mongoose.models.InspectionAnalysis;
  if (!Analysis) return null;
  return Analysis.findOne({ allocation: allocation._id, status: 'completed' })
    .sort({ createdAt: -1 })
    .lean();
}

const reviewed = (finding) => ({
  category: finding.review?.category ?? finding.original?.category,
  area: finding.review?.area ?? finding.original?.area,
  description: finding.review?.description ?? finding.original?.description,
  decision: finding.review?.decision ?? 'pending',
});

export async function inspectionDraft(reservationId, unitId) {
  if (!mongoose.isValidObjectId(reservationId)) throw ApiError.notFound('Reservation not found');
  const doc = await Reservation.findById(reservationId);
  if (!doc) throw ApiError.notFound('Reservation not found');
  ensureAllocations(doc);
  const allocation = allocationForUnit(doc, unitId);
  const equipment = await Equipment.findById(allocation.equipment, {
    accessoryReplacementPrices: 1,
    name: 1,
  }).lean();
  const missing = allocation.missingAccessories ?? [];
  const pricing = priceMissingAccessories(equipment, missing);
  const analysis = await latestAnalysis(allocation);
  const findings = (analysis?.findings ?? []).map(reviewed);
  const accepted = findings.filter((f) => ['accepted', 'edited'].includes(f.decision));
  const pending = findings.filter((f) => f.decision === 'pending');
  const damageDescription = accepted
    .map((f) => `${f.area ? `${f.area}: ` : ''}${f.description}`)
    .join('\n')
    .slice(0, 2000);
  const nothingFound =
    missing.length === 0 &&
    !allocation.customerReportedIssues &&
    accepted.length === 0 &&
    pending.length === 0;
  return {
    reservation: doc,
    allocation,
    draft: {
      unit: String(allocation.unit),
      state: allocation.state,
      conditionGrade: allocation.outgoingCondition?.grade ?? 'good',
      outgoingNotes: allocation.outgoingCondition?.notes ?? '',
      missingAccessories: missing,
      customerReportedIssues: allocation.customerReportedIssues ?? '',
      returnNotes: allocation.returnNotes ?? '',
      missingAccessoryCharge: pricing,
      ai: analysis
        ? {
            analysis: String(analysis._id),
            summary: analysis.summary ?? '',
            checklist: analysis.checklist ?? [],
            accepted: accepted.length,
            pending: pending.length,
            dismissed: findings.filter((f) => f.decision === 'dismissed').length,
          }
        : null,
      damageDescription,
      // A suggestion only; staff choose the result after the physical check.
      suggestedResult: nothingFound ? 'pass' : null,
      streamlinedEligible: allocation.state === 'returned' && nothingFound,
    },
  };
}

/** Returned units eligible for the one-step "passed, unchanged" confirmation. */
export async function streamlinedCandidates(doc) {
  const out = [];
  for (const allocation of doc.allocations ?? []) {
    if (allocation.state !== 'returned') continue;
    if ((allocation.missingAccessories ?? []).length > 0) continue;
    if (allocation.customerReportedIssues) continue;
    const analysis = await latestAnalysis(allocation);
    const open = (analysis?.findings ?? []).some((f) =>
      OPEN_DECISIONS.has(f.review?.decision ?? 'pending'),
    );
    if (open) continue;
    out.push(allocation);
  }
  return out;
}
