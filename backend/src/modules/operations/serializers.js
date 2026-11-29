import { evidenceUrl } from '../reservations/serializers.js';

const id = (value) => (value ? String(value._id ?? value) : null);

export function vendorEntry(e) {
  return {
    id: id(e._id),
    type: e.type,
    amount: e.amount,
    method: e.method ?? null,
    reference: e.reference ?? '',
    reason: e.reason ?? '',
    allocation: id(e.allocation),
    inspection: id(e.inspection),
    extension: id(e.extension),
    relatedEntry: id(e.relatedEntry),
    calculation: e.calculation ?? null,
    actorType: e.actorType,
    actor: id(e.actor),
    at: e.createdAt,
  };
}

/** What the customer sees of the ledger: no staff ids, keys or internal links. */
export function customerEntry(e) {
  return {
    type: e.type,
    amount: e.amount,
    method: e.method ?? null,
    reference: e.reference ?? '',
    reason: e.reason ?? '',
    calculation:
      e.type === 'late_fee' && e.calculation
        ? {
            expectedReturnAt: e.calculation.expectedReturnAt,
            returnedAt: e.calculation.returnedAt ?? e.calculation.chargedUntil ?? null,
            overdueMinutes: e.calculation.overdueMinutes,
            graceMinutes: e.calculation.graceMinutes,
            billableHours: e.calculation.billableHours,
            hourlyFeePerUnit: e.calculation.hourlyFeePerUnit,
          }
        : null,
    at: e.createdAt,
  };
}

export function vendorSummary(s) {
  return s;
}

export function customerSummary(s) {
  const t = s.totals;
  return {
    currency: 'PKR',
    charges: {
      rental: t.rental_charge,
      extensions: t.extension_charge,
      lateFees: t.late_fee,
      damage: t.damage_charge,
      missingAccessories: t.missing_accessory_charge,
      adjustments: t.adjustment_charge - t.adjustment_credit,
      total: s.charges,
    },
    paid: t.rental_payment,
    paidFromDeposit: t.deposit_deduction,
    refunded: t.refund,
    balance: s.balance,
    expectedBalance: s.expectedBalance,
    deposit: {
      required: s.depositRequired,
      collected: t.deposit_collected,
      deducted: t.deposit_deduction,
      refunded: t.deposit_refund,
      held: s.depositHeld,
    },
  };
}

export function vendorInspection(i) {
  return {
    id: id(i._id),
    reservation: id(i.reservation),
    allocation: id(i.allocation),
    unit: id(i.unit),
    inspector: id(i.inspector),
    outgoing: i.outgoing ?? null,
    returnRecord: i.returnRecord ?? null,
    conditionGrade: i.conditionGrade,
    checklist: (i.checklist ?? []).map((c) => ({
      item: c.item,
      passed: c.passed,
      note: c.note ?? '',
    })),
    missingAccessories: [...(i.missingAccessories ?? [])],
    damageDescription: i.damageDescription,
    faultDescription: i.faultDescription,
    notes: i.notes,
    beforePhotos: (i.beforePhotos ?? []).map((key) => ({ key, url: evidenceUrl(key) })),
    afterPhotos: (i.afterPhotos ?? []).map((key) => ({ key, url: evidenceUrl(key) })),
    result: i.result,
    recommendedAction: i.recommendedAction,
    maintenance: id(i.maintenance),
    chargeDecision: i.chargeDecision?.decision
      ? {
          decision: i.chargeDecision.decision,
          decidedBy: id(i.chargeDecision.decidedBy),
          decidedAt: i.chargeDecision.decidedAt,
          reason: i.chargeDecision.reason,
        }
      : null,
    needsChargeDecision:
      !i.chargeDecision?.decision &&
      (i.result === 'fail' ||
        (i.missingAccessories ?? []).length > 0 ||
        Boolean(i.damageDescription)),
    createdAt: i.createdAt,
  };
}

export function vendorMaintenance(r) {
  const unit = r.unit && r.unit.assetCode !== undefined ? r.unit : null;
  const equipment = r.equipment && r.equipment.name !== undefined ? r.equipment : null;
  return {
    id: id(r._id),
    unit: unit
      ? {
          id: id(unit._id),
          assetCode: unit.assetCode,
          status: unit.status,
          conditionGrade: unit.conditionGrade,
          physicalState: unit.physicalState ?? 'in_stock',
        }
      : { id: id(r.unit) },
    equipment: equipment
      ? { id: id(equipment._id), name: equipment.name, slug: equipment.slug }
      : { id: id(r.equipment) },
    source: {
      type: r.source?.type,
      reservation: id(r.source?.reservation),
      inspection: id(r.source?.inspection),
    },
    fault: r.fault,
    status: r.status,
    notes: (r.notes ?? []).map((n) => ({ text: n.text, by: id(n.by), at: n.at })),
    estimatedCost: r.estimatedCost ?? null,
    actualCost: r.actualCost ?? null,
    openedAt: r.openedAt,
    openedBy: id(r.openedBy),
    startedAt: r.startedAt ?? null,
    completedAt: r.completedAt ?? null,
    completedBy: id(r.completedBy),
    verification: r.verification?.verifiedAt
      ? {
          conditionGrade: r.verification.conditionGrade,
          notes: r.verification.notes,
          verifiedAt: r.verification.verifiedAt,
        }
      : null,
    outcome: r.outcome ?? null,
  };
}

export function settingsView(s) {
  return {
    version: s.version,
    turnaroundMinutes: s.turnaroundMinutes,
    lateFee: { graceMinutes: s.lateFee.graceMinutes, hourlyFeePerUnit: s.lateFee.hourlyFeePerUnit },
    updatedAt: s.updatedAt ?? null,
    history: (s.history ?? [])
      .slice(-20)
      .reverse()
      .map((h) => ({
        version: h.version,
        turnaroundMinutes: h.turnaroundMinutes,
        lateFee: h.lateFee,
        changedBy: id(h.changedBy),
        changedAt: h.changedAt,
      })),
  };
}

/** Extension quotation as shown to customers / vendors (no unit ids). */
export function extensionQuoteView(q) {
  return {
    fromEndAt: q.fromEndAt,
    toEndAt: q.toEndAt,
    additionalHours: q.additionalHours,
    lines: q.lines.map((l) => ({
      equipment: { name: l.equipmentName },
      quantity: l.quantity,
      unitCharge: l.unitCharge,
      charge: l.charge,
    })),
    totalCharge: q.totalCharge,
    // Phase 10B: overdue extensions separate accrued late fees (elapsed time,
    // deductible grace) from prospective rent, which starts at `rentFrom`.
    overdue: q.overdue ?? false,
    rentFrom: q.rentFrom ?? q.fromEndAt,
    lateFees: q.lateFees
      ? {
          perUnit: q.lateFees.perUnit,
          units: q.lateFees.units,
          total: q.lateFees.total,
          overdueMinutes: q.lateFees.overdueMinutes,
          billableHours: q.lateFees.billableHours,
          withinGrace: q.lateFees.withinGrace,
          graceMinutes: q.lateFees.graceMinutes,
          hourlyFeePerUnit: q.lateFees.hourlyFeePerUnit,
        }
      : null,
    totalDue: q.totalDue ?? q.totalCharge,
    available: q.available ?? null,
    quoteVersion: q.quoteVersion,
  };
}
