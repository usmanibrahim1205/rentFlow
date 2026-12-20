import { createHash } from 'node:crypto';
import { op } from '../../utils/query.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { IncomingPayment } from '../payments/incomingPayment.model.js';
import { getLifecyclePolicy } from '../autopilot/policy.js';
import { TERMS_VERSION } from '../autopilot/terms.js';
import { financialSummary, ledgerFor } from './common.js';
import { summarizeLedger } from './lifecycle.js';

/**
 * Phase 4 — the pickup handover, prepared by the server from what is already known:
 *
 * - per unit: condition from the unit record, accessories verified at preparation;
 * - money: what was already paid and verified (online or at the counter) and only what
 *   is still due — the rental charge balance and the deposit still to collect;
 * - the configured handover requirements and whether they are met;
 * - a fingerprint (`snapshotHash`) of exactly what the customer acknowledges.
 *
 * Staff then confirm the physical handover and record only real discrepancies.
 */

export function hashSnapshot(snapshot) {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

/** Money still to settle before / at pickup, from the ledger (never typed by staff). */
export function pickupMoney(doc, summary) {
  const rentalPosted = summary.rentalChargePosted;
  // Before checkout the agreed rental charge is not posted yet (expectedBalance adds it).
  const rentalDue = Math.max(0, rentalPosted ? summary.balance : summary.expectedBalance);
  const depositDue = Math.max(0, summary.depositRequired - summary.totals.deposit_collected);
  return {
    currency: 'PKR',
    rentalCharge: doc.pricing.rentalSubtotal,
    paid: summary.totals.rental_payment,
    rentalDue,
    depositRequired: summary.depositRequired,
    depositCollected: summary.totals.deposit_collected,
    depositDue,
    totalDue: rentalDue + depositDue,
  };
}

/** Builds the draft (vendor shape; `customerHandoverView` strips staff-only fields). */
export async function checkoutDraft(doc, { session = null, now = new Date() } = {}) {
  const policy = await getLifecyclePolicy(session);
  const units = await EquipmentUnit.find(
    { _id: op({ $in: (doc.allocations ?? []).map((a) => a.unit) }) },
    { assetCode: 1, conditionGrade: 1, conditionNotes: 1, status: 1, physicalState: 1 },
  )
    .session(session)
    .lean();
  const byId = new Map(units.map((u) => [String(u._id), u]));
  const entries = await ledgerFor(doc._id, session);
  const summary = summarizeLedger(entries, doc);
  const money = pickupMoney(doc, summary);
  const online = entries.filter((e) => e.method === 'nayapay' && e.incomingPayment);
  const onlineIds = online.map((e) => e.incomingPayment);
  const incoming = onlineIds.length
    ? await IncomingPayment.find(
        { _id: op({ $in: onlineIds }) },
        { amount: 1, providerTxnId: 1, transactionAt: 1, senderAccountTitle: 1 },
      )
        .session(session)
        .lean()
    : [];

  const lines = (doc.allocations ?? []).map((a) => {
    const unit = byId.get(String(a.unit));
    return {
      unit: String(a.unit),
      allocation: String(a._id),
      assetCode: a.assetCode,
      itemIndex: a.itemIndex,
      equipmentName: doc.items[a.itemIndex]?.equipmentName ?? '',
      state: a.state,
      conditionGrade: unit?.conditionGrade ?? 'good',
      conditionNotes: a.preparationNotes || unit?.conditionNotes || '',
      accessories: [...(a.accessoriesVerified ?? [])],
    };
  });

  const requirements = {
    rentalPaid: {
      required: policy.handover.requireRentalPaid,
      met: money.rentalDue === 0,
    },
    depositCollected: {
      required: policy.handover.requireDepositCollected,
      met: money.depositDue === 0,
    },
  };
  const blockers = [];
  if (doc.status !== 'ready_for_pickup') blockers.push('not_ready');
  if (lines.some((l) => l.state !== 'prepared')) blockers.push('preparation_incomplete');
  const unmet = Object.entries(requirements)
    .filter(([, r]) => r.required && !r.met)
    .map(([k]) => k);

  const snapshot = {
    reference: doc.reference,
    termsVersion: TERMS_VERSION,
    units: lines.map((l) => ({
      allocation: l.allocation,
      equipmentName: l.equipmentName,
      conditionGrade: l.conditionGrade,
      conditionNotes: l.conditionNotes,
      accessories: l.accessories,
    })),
    money: {
      rentalCharge: money.rentalCharge,
      rentalDue: money.rentalDue,
      depositRequired: money.depositRequired,
      depositDue: money.depositDue,
    },
    period: { startAt: doc.startAt, endAt: doc.endAt },
    lateFee: doc.policy?.lateFee
      ? {
          graceMinutes: doc.policy.lateFee.graceMinutes,
          hourlyFeePerUnit: doc.policy.lateFee.hourlyFeePerUnit,
        }
      : null,
  };
  const snapshotHash = hashSnapshot(snapshot);
  const acknowledgement =
    [...(doc.acknowledgements ?? [])]
      .reverse()
      .find((ack) => ack.stage === 'pickup' && !ack.usedAt) ?? null;

  return {
    reference: doc.reference,
    status: doc.status,
    units: lines,
    money,
    onlinePayments: online.map((e) => {
      const i = incoming.find((x) => String(x._id) === String(e.incomingPayment));
      return {
        type: e.type,
        amount: e.amount,
        reference: e.reference,
        at: i?.transactionAt ?? e.createdAt,
      };
    }),
    requirements,
    unmetRequirements: unmet,
    blockers,
    termsVersion: TERMS_VERSION,
    snapshot,
    snapshotHash,
    acknowledgement: acknowledgement
      ? {
          at: acknowledgement.at,
          version: acknowledgement.version,
          current: acknowledgement.snapshotHash === snapshotHash,
        }
      : null,
    digitalAcknowledgement: policy.handover.digitalAcknowledgement,
    now,
  };
}

/** Customer-safe handover review: no asset codes, unit ids or internal notes. */
export function customerHandoverView(draft) {
  return {
    reference: draft.reference,
    status: draft.status,
    available: draft.status === 'ready_for_pickup' && draft.digitalAcknowledgement,
    items: draft.snapshot.units.map((u, index) => ({
      position: index + 1,
      equipmentName: u.equipmentName,
      conditionGrade: u.conditionGrade,
      conditionNotes: u.conditionNotes,
      accessories: u.accessories,
    })),
    money: draft.snapshot.money,
    period: draft.snapshot.period,
    lateFee: draft.snapshot.lateFee,
    termsVersion: draft.termsVersion,
    snapshotHash: draft.snapshotHash,
    acknowledgement: draft.acknowledgement,
  };
}

/** Summary used by checkout, recomputed inside its transaction. */
export async function liveMoney(doc, session) {
  return pickupMoney(doc, await financialSummary(doc, session));
}
