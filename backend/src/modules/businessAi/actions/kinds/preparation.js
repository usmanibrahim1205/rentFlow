import { op } from '../../../../utils/query.js';
import { getLifecyclePolicy } from '../../../autopilot/policy.js';
import { EquipmentUnit } from '../../../inventory/unit.model.js';
import { unitProblem } from '../../../operations/common.js';
import { Reservation } from '../../../reservations/reservation.model.js';
import { pkt } from '../../common.js';
import {
  blocked,
  clarify,
  fingerprint,
  needs,
  reservationLink,
  resolveRental,
  statusLabel,
  text,
} from '../common.js';

/**
 * Rental preparation — executed by the SAME transactional bulk operation as the manual
 * "Mark all as prepared" button (`rentals.prepareUnits`). The last unit may mark it ready
 * automatically (lifecycle policy `preparation.autoReady`); it is never
 * checked out or active.
 */

const PREPARABLE = ['confirmed', 'preparing'];
/** Lifecycle Phase 3: preparing the last unit marks the rental ready, per shop policy. */
const autoReadyApplies = async () => {
  const policy = await getLifecyclePolicy();
  return !policy.paused && policy.preparation.autoReady;
};

const STATE_LABELS = {
  allocated: 'Not prepared',
  prepared: 'Prepared',
  checked_out: 'With the customer',
  returned: 'Returned',
  inspected: 'Inspected',
};

/** Allocation rows with their unit's current problem (if any). */
export async function preparationRows(doc) {
  const allocations = doc.allocations ?? [];
  const units = await EquipmentUnit.find(
    { _id: op({ $in: allocations.map((a) => a.unit) }) },
    { assetCode: 1, status: 1, physicalState: 1 },
  ).lean();
  return allocations.map((a) => {
    const unit = units.find((u) => String(u._id) === String(a.unit));
    return {
      unit: String(a.unit),
      assetCode: a.assetCode || unit?.assetCode || '',
      equipment: text(doc.items?.[a.itemIndex]?.equipmentName, 80),
      state: a.state,
      problem: a.state === 'allocated' ? unitProblem(unit) : null,
    };
  });
}

/** Matches "005", "SPK-005" or "spk-005" to allocated asset codes. */
function matchUnits(rows, wanted) {
  const picked = [];
  const unknown = [];
  const ambiguous = [];
  for (const raw of wanted) {
    const w = String(raw).trim().toUpperCase();
    if (!w) continue;
    const exact = rows.filter((r) => r.assetCode.toUpperCase() === w);
    const loose = exact.length
      ? exact
      : rows.filter(
          (r) =>
            r.assetCode.toUpperCase().endsWith(`-${w}`) ||
            r.assetCode.toUpperCase().endsWith(w) ||
            r.assetCode.toUpperCase().includes(w),
        );
    if (loose.length === 1) picked.push(loose[0]);
    else if (loose.length === 0) unknown.push(raw);
    else ambiguous.push({ wanted: raw, matches: loose.map((r) => r.assetCode) });
  }
  return { picked: [...new Map(picked.map((r) => [r.unit, r])).values()], unknown, ambiguous };
}

const prepState = async (reservationId, unitIds) => {
  const doc = await Reservation.findById(reservationId);
  if (!doc) return 'gone';
  const rows = await preparationRows(doc);
  return fingerprint({
    status: doc.status,
    rows: rows.filter((r) => unitIds.includes(r.unit)).map((r) => [r.unit, r.state, r.problem]),
  });
};

export const prepareUnitsKind = {
  kind: 'prepare_units',
  label: 'Mark units as prepared',
  confirmLabel: 'Mark as prepared',
  async prepare({ reference, search, day, units, all }, ctx) {
    const resolved = await resolveRental(
      { reference, search, day, statuses: reference ? undefined : PREPARABLE },
      ctx.now,
    );
    if (!resolved.doc) return resolved;
    const doc = resolved.doc;
    if (!PREPARABLE.includes(doc.status)) {
      return blocked(
        'NOT_PREPARABLE',
        doc.status === 'pending_confirmation'
          ? `${doc.reference} is still awaiting approval; approve it before preparing units.`
          : doc.status === 'ready_for_pickup'
            ? `${doc.reference} is already ready for pickup: every unit is prepared.`
            : `Units of ${doc.reference} cannot be prepared: it is "${statusLabel(doc.status)}".`,
      );
    }
    if (doc.endAt <= ctx.now)
      return blocked('RESERVATION_ENDED', `The rental period of ${doc.reference} has ended.`);
    const rows = await preparationRows(doc);
    if (rows.length === 0)
      return blocked('NO_UNITS', `${doc.reference} has no assigned units to prepare.`);
    let selected = rows;
    if (!all && units?.length) {
      const m = matchUnits(rows, units);
      if (m.ambiguous.length)
        return clarify(
          'unit',
          m.ambiguous.flatMap((a) => a.matches.map((code) => ({ assetCode: code }))),
          `"${text(m.ambiguous[0].wanted, 40)}" matches several units of ${doc.reference}. Ask which one.`,
        );
      if (m.unknown.length)
        return needs(
          'units',
          `${m.unknown.map((u) => text(u, 40)).join(', ')} is not assigned to ${doc.reference}. Assigned units: ${rows.map((r) => r.assetCode).join(', ')}.`,
        );
      selected = m.picked;
    } else if (!all) {
      return needs('units', 'Ask whether to prepare every unit or which units (asset codes).');
    }
    const toPrepare = selected.filter((r) => r.state === 'allocated' && !r.problem);
    const ineligible = selected.filter(
      (r) => (r.state === 'allocated' && r.problem) || !['allocated', 'prepared'].includes(r.state),
    );
    const preparedNow = rows.filter((r) => r.state === 'prepared').length;
    if (toPrepare.length === 0) {
      return blocked(
        'NOTHING_TO_PREPARE',
        ineligible.length
          ? `No selected unit can be prepared: ${ineligible.map((r) => `${r.assetCode} ${r.problem ?? STATE_LABELS[r.state]}`).join('; ')}.`
          : `Every selected unit of ${doc.reference} is already prepared (${preparedNow} of ${rows.length}).`,
        { progress: { prepared: preparedNow, total: rows.length } },
      );
    }
    const unitIds = toPrepare.map((r) => r.unit);
    const startPreparation = doc.status === 'confirmed';
    const autoReady = await autoReadyApplies();
    return {
      ready: {
        subject: `reservation:${doc._id}:preparation`,
        target: {
          type: 'reservation',
          id: String(doc._id),
          reference: doc.reference,
          label: `${doc.reference} · ${text(doc.customerSnapshot?.fullName, 60)}`,
        },
        params: { reservationId: String(doc._id), unitIds, startPreparation },
        preview: {
          title: `Prepare ${toPrepare.length} unit${toPrepare.length === 1 ? '' : 's'} for ${doc.reference}`,
          facts: [
            { label: 'Rental', value: doc.reference },
            { label: 'Customer', value: text(doc.customerSnapshot?.fullName, 80) },
            { label: 'Pickup', value: pkt(doc.startAt) },
            { label: 'Status', value: statusLabel(doc.status) },
          ],
          progress: {
            label: 'Prepared units',
            current: preparedNow,
            proposed: preparedNow + toPrepare.length,
            total: rows.length,
          },
          items: {
            title: 'Units',
            rows: selected.map((r) => ({
              label: `${r.assetCode} · ${r.equipment}`,
              current: STATE_LABELS[r.state],
              proposed:
                r.state === 'allocated' && !r.problem
                  ? 'Prepared'
                  : r.state === 'prepared'
                    ? 'Unchanged (already prepared)'
                    : `Not prepared: ${r.problem ?? 'past preparation'}`,
              tone:
                r.state === 'allocated' && !r.problem
                  ? 'positive'
                  : r.problem
                    ? 'warning'
                    : 'neutral',
            })),
          },
          warnings: ineligible.map(
            (r) =>
              `${r.assetCode} ${r.problem ?? STATE_LABELS[r.state]} — it will not be prepared.`,
          ),
          effects: [
            ...(startPreparation
              ? ['Preparation of the rental starts (status "Being prepared").']
              : []),
            'Only the listed eligible units are marked prepared; already prepared units stay unchanged.',
            autoReady
              ? 'When every unit is prepared, the rental is marked ready for pickup automatically (shop policy) and the customer is told. It is NOT handed over or started.'
              : 'The rental is NOT marked ready, handed over or started: do that on the rental page as usual.',
          ],
          links: [reservationLink(doc)],
        },
        baseline: await prepState(String(doc._id), unitIds),
      },
    };
  },
  state: (proposal) => prepState(proposal.params.reservationId, proposal.params.unitIds),
  async execute(proposal, ctx) {
    const r = await ctx.services.rentals.prepareUnits(proposal.params.reservationId, ctx.user, {
      units: proposal.params.unitIds,
      startPreparation: proposal.params.startPreparation,
    });
    const n = r.prepared.length;
    return {
      message: `${n} unit${n === 1 ? '' : 's'} marked prepared on ${r.reservation.reference} (${r.progress.prepared} of ${r.progress.total} prepared).${
        r.skipped.length
          ? ` Not prepared: ${r.skipped.map((s) => `${s.assetCode} ${s.reason}`).join('; ')}.`
          : ''
      }`,
      prepared: r.prepared.map((p) => p.assetCode),
      skipped: r.skipped.map((s) => `${s.assetCode}: ${s.reason}`),
      progress: r.progress,
      links: [reservationLink(r.reservation)],
    };
  },
  async recover(proposal, ctx) {
    const doc = await Reservation.findById(proposal.params.reservationId).lean();
    if (!doc) return null;
    const mine = (doc.allocations ?? []).filter((a) =>
      proposal.params.unitIds.includes(String(a.unit)),
    );
    if (mine.every((a) => a.state === 'allocated')) return { applied: false };
    if (
      mine.every(
        (a) =>
          a.state === 'prepared' &&
          String(a.preparedBy) === String(ctx.user._id) &&
          a.preparedAt >= proposal.claimedAt,
      )
    ) {
      const all = doc.allocations ?? [];
      return {
        applied: true,
        result: {
          message: `${mine.length} unit(s) marked prepared on ${doc.reference}.`,
          progress: {
            prepared: all.filter((a) => a.state === 'prepared').length,
            total: all.length,
          },
          links: [reservationLink(doc)],
        },
      };
    }
    return null;
  },
};
