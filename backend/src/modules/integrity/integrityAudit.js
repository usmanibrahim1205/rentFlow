import { COMPLETED_FINANCE_TYPES } from '../operations/settlementState.js';
import { BusinessEvent, NotificationJob } from '../automation/automation.models.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { LedgerEntry } from '../operations/ledger.model.js';
import { summarizeLedger } from '../operations/lifecycle.js';
import { ACTIVE_MAINTENANCE, MaintenanceRecord } from '../operations/maintenance.model.js';
import { blockingFilter } from '../reservations/availability.js';
import { Reservation, TERMINAL_STATUSES } from '../reservations/reservation.model.js';
import { User } from '../users/user.model.js';
import { op } from '../../utils/query.js';

/**
 * Phase 10A — READ-ONLY data integrity audit.
 *
 * Re-checks the stored data against the business invariants the services
 * enforce, using the same definitions (blocking statuses, ledger summary,
 * custody states). It never writes, repairs or deletes anything: every query
 * is a read (`find` / `aggregate` without `$out` / `$merge`).
 *
 * Findings carry only identifiers (reservation references, ids, asset codes)
 * — never names, emails, phone numbers or free text — and a classification:
 *   - `inconsistency`: the data contradicts an invariant the code enforces;
 *   - `review`:        possibly legitimate (legacy data, a deleted account,
 *                      a manual status change) but a person should look;
 *   - `info`:          operational state worth knowing (e.g. expired leases
 *                      the worker will recover by itself).
 */

const id = (value) => (value === null || value === undefined ? null : String(value));

export async function runIntegrityAudit({ now = new Date() } = {}) {
  const findings = [];
  const add = (check, classification, details) =>
    findings.push({ check, classification, ...details });

  const reservations = await Reservation.find(
    {},
    {
      reference: 1,
      customer: 1,
      status: 1,
      startAt: 1,
      endAt: 1,
      holdExpiresAt: 1,
      items: 1,
      allocatedUnits: 1,
      allocations: 1,
      statusHistory: { $slice: -1 },
      completion: 1,
      pricing: 1,
    },
  ).lean();
  const byId = new Map(reservations.map((r) => [id(r._id), r]));
  const units = await EquipmentUnit.find(
    {},
    { assetCode: 1, equipment: 1, status: 1, physicalState: 1, custodyReservation: 1 },
  ).lean();
  const unitById = new Map(units.map((u) => [id(u._id), u]));

  // ---- 1. overlapping blocking allocations (double booking) ----------------------------
  const blockingIds = new Set(
    (await Reservation.find(blockingFilter(now), { _id: 1 }).lean()).map((r) => id(r._id)),
  );
  const holdsByUnit = new Map();
  for (const r of reservations) {
    if (!blockingIds.has(id(r._id))) continue;
    for (const unit of r.allocatedUnits ?? []) {
      const list = holdsByUnit.get(id(unit)) ?? [];
      list.push(r);
      holdsByUnit.set(id(unit), list);
    }
  }
  for (const [unit, list] of holdsByUnit) {
    list.sort((a, b) => a.startAt - b.startAt);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length && list[j].startAt < list[i].endAt; j += 1) {
        add('overlapping_allocation', 'inconsistency', {
          unit,
          assetCode: unitById.get(unit)?.assetCode ?? null,
          reservations: [list[i].reference, list[j].reference],
        });
      }
    }
  }

  // ---- 2. invalid allocations -----------------------------------------------------------
  for (const r of reservations) {
    const equipmentOfItem = (r.items ?? []).map((item) => id(item.equipment));
    const allocated = r.allocatedUnits ?? [];
    if (new Set(allocated.map(id)).size !== allocated.length) {
      add('duplicate_unit_in_reservation', 'inconsistency', { reservation: r.reference });
    }
    for (const unitId of allocated) {
      const unit = unitById.get(id(unitId));
      if (!unit) {
        add('missing_unit', 'inconsistency', { reservation: r.reference, unit: id(unitId) });
        continue;
      }
      if (!equipmentOfItem.includes(id(unit.equipment))) {
        add('unit_of_other_equipment', 'inconsistency', {
          reservation: r.reference,
          unit: id(unitId),
          assetCode: unit.assetCode,
        });
      }
      const preCheckout = ['pending_confirmation', 'confirmed', 'preparing', 'ready_for_pickup'];
      if (blockingIds.has(id(r._id)) && preCheckout.includes(r.status) && r.endAt > now) {
        if (unit.status === 'retired') {
          add('retired_unit_allocated', 'inconsistency', {
            reservation: r.reference,
            unit: id(unitId),
            assetCode: unit.assetCode,
          });
        } else if (unit.status === 'maintenance') {
          add('maintenance_unit_allocated', 'review', {
            reservation: r.reference,
            unit: id(unitId),
            assetCode: unit.assetCode,
          });
        }
      }
    }
    for (const allocation of r.allocations ?? []) {
      if (!unitById.has(id(allocation.unit))) {
        add('missing_unit', 'inconsistency', {
          reservation: r.reference,
          unit: id(allocation.unit),
        });
      }
    }
  }

  // ---- 3. physical custody ----------------------------------------------------------------
  const custodyClaims = new Map(); // unit → references whose allocation says it is out
  for (const r of reservations) {
    for (const allocation of r.allocations ?? []) {
      if (allocation.state === 'checked_out' || allocation.state === 'returned') {
        const list = custodyClaims.get(id(allocation.unit)) ?? [];
        list.push({ reservation: r, state: allocation.state });
        custodyClaims.set(id(allocation.unit), list);
      }
    }
  }
  for (const [unitId, claims] of custodyClaims) {
    const unit = unitById.get(unitId);
    if (claims.length > 1) {
      add('conflicting_custody', 'inconsistency', {
        unit: unitId,
        assetCode: unit?.assetCode ?? null,
        reservations: claims.map((c) => c.reservation.reference),
      });
    }
    for (const claim of claims) {
      const expected = claim.state === 'checked_out' ? 'checked_out' : 'awaiting_inspection';
      if (
        unit &&
        (unit.physicalState !== expected ||
          id(unit.custodyReservation) !== id(claim.reservation._id))
      ) {
        add('custody_mismatch', 'inconsistency', {
          unit: unitId,
          assetCode: unit.assetCode,
          reservation: claim.reservation.reference,
          allocationState: claim.state,
          unitPhysicalState: unit.physicalState,
        });
      }
    }
  }
  for (const unit of units) {
    if ((unit.physicalState ?? 'in_stock') === 'in_stock') continue;
    const holder = byId.get(id(unit.custodyReservation));
    const claimed = holder?.allocations?.some(
      (a) => id(a.unit) === id(unit._id) && ['checked_out', 'returned'].includes(a.state),
    );
    if (!claimed) {
      add('orphaned_custody', 'inconsistency', {
        unit: id(unit._id),
        assetCode: unit.assetCode,
        physicalState: unit.physicalState,
        reservation: holder?.reference ?? id(unit.custodyReservation),
      });
    }
  }

  // ---- 4. maintenance ------------------------------------------------------------------------
  const activeMaintenance = await MaintenanceRecord.aggregate([
    { $match: { status: { $in: ACTIVE_MAINTENANCE } } },
    { $group: { _id: '$unit', count: { $sum: 1 }, records: { $push: '$_id' } } },
  ]);
  const unitsWithActiveRecord = new Set();
  for (const row of activeMaintenance) {
    unitsWithActiveRecord.add(id(row._id));
    if (row.count > 1) {
      add('duplicate_active_maintenance', 'inconsistency', {
        unit: id(row._id),
        records: row.records.map(id),
      });
    }
    const unit = unitById.get(id(row._id));
    if (!unit) add('maintenance_missing_unit', 'inconsistency', { unit: id(row._id) });
    else if (unit.status === 'available') {
      add('active_maintenance_on_available_unit', 'inconsistency', {
        unit: id(unit._id),
        assetCode: unit.assetCode,
      });
    }
  }
  for (const unit of units) {
    if (unit.status === 'maintenance' && !unitsWithActiveRecord.has(id(unit._id))) {
      // The legacy status endpoint can set maintenance without a record.
      add('maintenance_without_record', 'review', {
        unit: id(unit._id),
        assetCode: unit.assetCode,
      });
    }
  }

  // ---- 5. financial ledger --------------------------------------------------------------------
  const entries = await LedgerEntry.find(
    {},
    { reservation: 1, type: 1, amount: 1, createdAt: 1, idempotencyKey: 1 },
  ).lean();
  const entriesByReservation = new Map();
  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.amount) || entry.amount < 1) {
      add('invalid_ledger_amount', 'inconsistency', { entry: id(entry._id) });
    }
    const owner = byId.get(id(entry.reservation));
    if (!owner) {
      add('ledger_missing_reservation', 'inconsistency', {
        entry: id(entry._id),
        reservation: id(entry.reservation),
      });
      continue;
    }
    const list = entriesByReservation.get(id(owner._id)) ?? [];
    list.push(entry);
    entriesByReservation.set(id(owner._id), list);
  }
  for (const r of reservations) {
    const list = entriesByReservation.get(id(r._id)) ?? [];
    if (list.length && ['pending_confirmation', 'rejected', 'expired'].includes(r.status)) {
      add('ledger_on_unfinanced_reservation', 'review', {
        reservation: r.reference,
        status: r.status,
        entries: list.length,
      });
    }
    if (r.status !== 'completed') continue;
    const summary = summarizeLedger(list, r);
    const recorded = r.completion?.financialStatus;
    // Phase 7: a completed rental may legitimately owe the customer a refund (tracked by a
    // refund task) while `refund_due`; only a mismatch with the ledger is inconsistent.
    if (summary.depositHeld !== 0 && recorded !== 'refund_due') {
      add('completed_with_deposit_held', 'inconsistency', {
        reservation: r.reference,
        depositHeld: summary.depositHeld,
      });
    }
    if (summary.balance < 0 && recorded !== 'refund_due') {
      add('completed_with_overpayment', 'inconsistency', {
        reservation: r.reference,
        balance: summary.balance,
      });
    }
    if (recorded === 'settled' && summary.balance > 0) {
      add('completed_settled_but_owing', 'inconsistency', {
        reservation: r.reference,
        balance: summary.balance,
      });
    }
    // Settlement after completion (payments, refunds, credits, deposit settlement) is
    // allowed; charges posted after completion are not.
    const after = list.filter(
      (e) =>
        r.completion?.at &&
        e.createdAt > r.completion.at &&
        !COMPLETED_FINANCE_TYPES.includes(e.type),
    );
    if (after.length > 0) {
      add('ledger_after_completion', 'inconsistency', {
        reservation: r.reference,
        entries: after.map((e) => id(e._id)),
      });
    }
  }

  // ---- 6. terminal and lifecycle states ---------------------------------------------------------
  for (const r of reservations) {
    const allocations = r.allocations ?? [];
    if (r.status === 'completed' && allocations.some((a) => !['inspected', 'lost'].includes(a.state))) {
      add('completed_with_uninspected_units', 'inconsistency', { reservation: r.reference });
    }
    if (
      ['cancelled', 'rejected', 'expired'].includes(r.status) &&
      allocations.some((a) => ['checked_out', 'returned', 'inspected'].includes(a.state))
    ) {
      add('closed_before_checkout_with_custody', 'inconsistency', { reservation: r.reference });
    }
    if (TERMINAL_STATUSES.includes(r.status) || r.status === 'awaiting_inspection') {
      // fine
    } else if (
      ['active', 'overdue', 'partially_returned'].includes(r.status) &&
      !allocations.some((a) => a.state === 'checked_out')
    ) {
      add('rental_status_without_custody', 'inconsistency', {
        reservation: r.reference,
        status: r.status,
      });
    }
    const last = r.statusHistory?.[0];
    if (last && last.to !== r.status) {
      add('status_history_mismatch', 'inconsistency', {
        reservation: r.reference,
        status: r.status,
        lastHistory: last.to,
      });
    }
    if (r.status === 'pending_confirmation' && !r.holdExpiresAt) {
      add('pending_without_hold_expiry', 'inconsistency', { reservation: r.reference });
    }
    if (r.status === 'pending_confirmation' && r.holdExpiresAt <= now) {
      add('elapsed_hold_not_swept', 'info', { reservation: r.reference });
    }
  }
  const customerIds = [...new Set(reservations.map((r) => id(r.customer)))];
  const existingCustomers = new Set(
    (await User.find({ _id: op({ $in: customerIds }) }, { _id: 1 }).lean()).map((u) => id(u._id)),
  );
  for (const r of reservations) {
    if (!existingCustomers.has(id(r.customer))) {
      add('reservation_customer_missing', 'review', { reservation: r.reference });
    }
  }

  // ---- 7. outbox ----------------------------------------------------------------------------------
  const jobs = await NotificationJob.find(
    {},
    { reservation: 1, recipient: 1, status: 1, leaseUntil: 1 },
  ).lean();
  const recipients = new Set(
    (
      await User.find(
        { _id: op({ $in: [...new Set(jobs.map((j) => id(j.recipient)))] }) },
        { _id: 1 },
      ).lean()
    ).map((u) => id(u._id)),
  );
  for (const job of jobs) {
    if (job.reservation && !byId.has(id(job.reservation))) {
      add('job_missing_reservation', 'review', { job: id(job._id) });
    }
    if (!recipients.has(id(job.recipient))) {
      add('job_missing_recipient', 'review', { job: id(job._id) });
    }
    if (job.status === 'processing' && job.leaseUntil && job.leaseUntil < now) {
      add('job_lease_expired', 'info', { job: id(job._id) });
    }
    if (job.status === 'uncertain') add('job_uncertain', 'info', { job: id(job._id) });
  }
  const failedEvents = await BusinessEvent.countDocuments({ status: 'failed' });
  if (failedEvents > 0) add('failed_events', 'info', { count: failedEvents });

  const summary = { inconsistency: 0, review: 0, info: 0 };
  for (const f of findings) summary[f.classification] += 1;
  return {
    checkedAt: now,
    scanned: {
      reservations: reservations.length,
      units: units.length,
      ledgerEntries: entries.length,
      notificationJobs: jobs.length,
    },
    summary,
    findings,
  };
}
