import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { recountUnits } from '../inventory/units.service.js';
import { busyUnitIds, freeUnits } from '../reservations/availability.js';
import { Reservation } from '../reservations/reservation.model.js';
import { refreshAttention } from './attention.js';
import {
  allocationForUnit,
  bumpUnits,
  ensurePolicy,
  financialSummary,
  loadReservation,
  persist,
  postEntry,
  toId,
  unitProblem,
} from './common.js';
import { Inspection, needsChargeDecision } from './inspection.model.js';
import {
  computeLateFee,
  effectiveStatus,
  ensureAllocations,
  setStatus,
  syncRentalStatus,
} from './lifecycle.js';
import { consumeInTx as consumeHandover } from './handover.service.js';
import { openMaintenanceInTx } from './maintenance.service.js';
import { getOperationalSettings } from './settings.model.js';
import { reservationEvent } from '../automation/events.js';

/** Units may be handed over at most this long before the booked start. */
export const EARLY_PICKUP_MS = 2 * 60 * 60 * 1000;

const vendorCtx = (vendor, now, reason = '') => ({
  actorType: 'vendor',
  actor: vendor._id,
  reason,
  now,
});

const wrongStatus = (doc, action, now = new Date()) =>
  new ApiError(
    409,
    'INVALID_STATUS_TRANSITION',
    `Cannot ${action}: this reservation is ${effectiveStatus(doc, now).replaceAll('_', ' ')}`,
  );

async function bufferMs(session) {
  const { turnaroundMinutes } = await getOperationalSettings(session);
  return turnaroundMinutes * 60_000;
}

/** Every listed unit must belong to the reservation, once. Returns the allocations. */
function allocationsFor(doc, units) {
  const seen = new Set();
  return units.map((entry, index) => {
    const key = String(entry.unit);
    if (seen.has(key)) {
      throw ApiError.validation([
        { location: 'body', path: `units.${index}.unit`, message: 'Listed twice' },
      ]);
    }
    seen.add(key);
    return allocationForUnit(doc, entry.unit);
  });
}

/** Refreshes the open flags of reservations whose flags were caused by `doc`. */
async function refreshFlagsSourcedFrom(doc, { now, session }) {
  const dependants = await Reservation.find({
    attention: op({ $elemMatch: { sourceReservation: doc._id, resolvedAt: null } }),
  }).session(session);
  const buffer = await bufferMs(session);
  for (const other of dependants) {
    if (await refreshAttention(other, { now, session, bufferMs: buffer })) {
      await persist(other, session);
    }
  }
}

export function createRentalService() {
  const byId = (id) => ({ _id: toId(id) });

  // ---- preparation ------------------------------------------------------------

  /** confirmed → preparing, inside the caller's transaction (no save). */
  async function startPreparationInTx(doc, vendor, session, now) {
    if (doc.status !== 'confirmed') throw wrongStatus(doc, 'start preparation', now);
    if (doc.endAt <= now) {
      throw new ApiError(409, 'RESERVATION_ENDED', 'This rental period has already ended');
    }
    ensureAllocations(doc);
    await ensurePolicy(doc, session, now);
    setStatus(doc, 'preparing', vendorCtx(vendor, now, 'Preparation started'));
    doc.preparation.startedAt = now;
    doc.preparation.startedBy = vendor._id;
    await bumpUnits(doc.allocatedUnits, session);
    await reservationEvent(session, 'rental.preparing', doc, {
      actorType: 'vendor',
      actor: vendor._id,
      data: {},
    });
  }

  function startPreparation(id, vendor) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      await startPreparationInTx(doc, vendor, session, now);
      return persist(doc, session);
    });
  }

  /**
   * Batch AI-3 — marks several allocated units as prepared in ONE transaction (the manual
   * "Mark all as prepared" button and Flo for Business share it).
   *
   * - `units`: unit ids to prepare, or null for every allocated unit of the reservation.
   * - Units already prepared stay unchanged (their notes, time and staff are kept).
   * - Units that are not ready on the shelf (maintenance, retired, still out, awaiting
   *   inspection, gone) are NOT prepared; they are reported in `skipped` with the reason.
   * - Units past preparation are never touched; a listed unit that is not part of the
   *   reservation is refused (404), as for the single-unit operation.
   * - `startPreparation: true` first moves a confirmed rental to `preparing` in the same
   *   transaction. Nothing ever moves the rental to ready, checked out, active or completed.
   *
   * The reservation write is versioned (`persist`), so a concurrent change retries on fresh
   * data and a repeated submission finds nothing left to prepare (it changes nothing).
   */
  function prepareUnits(
    id,
    vendor,
    { units = null, notes = '', accessoriesVerified = [], startPreparation: start = false } = {},
  ) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      let started = false;
      if (start && doc.status === 'confirmed') {
        await startPreparationInTx(doc, vendor, session, now);
        started = true;
      }
      if (doc.status !== 'preparing') throw wrongStatus(doc, 'prepare units', now);
      ensureAllocations(doc);
      const targets = units
        ? allocationsFor(
            doc,
            units.map((unit) => ({ unit })),
          )
        : doc.allocations;
      const alreadyPrepared = [];
      const skipped = [];
      const candidates = [];
      for (const allocation of targets) {
        if (allocation.state === 'prepared') alreadyPrepared.push(allocation);
        else if (allocation.state !== 'allocated')
          skipped.push({ allocation, reason: 'is past preparation' });
        else candidates.push(allocation);
      }
      const unitDocs = candidates.length
        ? await EquipmentUnit.find({ _id: op({ $in: candidates.map((a) => a.unit) }) }).session(
            session,
          )
        : [];
      const prepared = [];
      for (const allocation of candidates) {
        const problem = unitProblem(
          unitDocs.find((u) => String(u._id) === String(allocation.unit)),
        );
        if (problem) {
          skipped.push({ allocation, reason: problem });
          continue;
        }
        allocation.state = 'prepared';
        allocation.preparedAt = now;
        allocation.preparedBy = vendor._id;
        allocation.preparationNotes = notes;
        allocation.accessoriesVerified = accessoriesVerified;
        prepared.push(allocation);
      }
      if (prepared.length > 0)
        await bumpUnits(
          prepared.map((a) => a.unit),
          session,
        );
      if (prepared.length > 0 || started) await persist(doc, session);
      const code = (a) => ({ unit: String(a.unit), assetCode: a.assetCode });
      const all = doc.allocations;
      return {
        reservation: doc,
        started,
        prepared: prepared.map(code),
        alreadyPrepared: alreadyPrepared.map(code),
        skipped: skipped.map(({ allocation, reason }) => ({ ...code(allocation), reason })),
        progress: {
          prepared: all.filter((a) => a.state === 'prepared').length,
          total: all.length,
        },
      };
    });
  }

  /** Marks one allocated unit as prepared after checking it is really on the shelf. */
  function prepareUnit(id, unitId, vendor, { notes, accessoriesVerified }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (doc.status !== 'preparing') throw wrongStatus(doc, 'prepare units', now);
      ensureAllocations(doc);
      const allocation = allocationForUnit(doc, unitId);
      if (!['allocated', 'prepared'].includes(allocation.state)) {
        throw new ApiError(409, 'INVALID_ALLOCATION_STATE', 'This unit is past preparation');
      }
      const unit = await EquipmentUnit.findById(allocation.unit).session(session);
      const problem = unitProblem(unit);
      if (problem) {
        throw new ApiError(
          409,
          'UNIT_NOT_READY',
          `Unit ${allocation.assetCode} ${problem}. Choose a replacement unit.`,
        );
      }
      allocation.state = 'prepared';
      allocation.preparedAt = now;
      allocation.preparedBy = vendor._id;
      allocation.preparationNotes = notes;
      allocation.accessoriesVerified = accessoriesVerified;
      await bumpUnits([allocation.unit], session);
      return persist(doc, session);
    });
  }

  /** Every unit prepared and still in service → ready for pickup. */
  function markReady(id, vendor) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (doc.status !== 'preparing') throw wrongStatus(doc, 'mark ready', now);
      ensureAllocations(doc);
      const unprepared = doc.allocations.filter((a) => a.state !== 'prepared');
      if (unprepared.length > 0) {
        throw new ApiError(
          409,
          'PREPARATION_INCOMPLETE',
          `${unprepared.length} unit(s) are not prepared yet`,
          unprepared.map((a) => ({ unit: String(a.unit), assetCode: a.assetCode })),
        );
      }
      const units = await EquipmentUnit.find({
        _id: op({ $in: doc.allocations.map((a) => a.unit) }),
      }).session(session);
      for (const allocation of doc.allocations) {
        const problem = unitProblem(units.find((u) => String(u._id) === String(allocation.unit)));
        if (problem) {
          throw new ApiError(409, 'UNIT_NOT_READY', `Unit ${allocation.assetCode} ${problem}`);
        }
      }
      setStatus(doc, 'ready_for_pickup', vendorCtx(vendor, now, 'All units prepared'));
      doc.preparation.readyAt = now;
      doc.preparation.readyBy = vendor._id;
      await bumpUnits(doc.allocatedUnits, session);
      await reservationEvent(session, 'rental.ready', doc, {
        actorType: 'vendor',
        actor: vendor._id,
        data: {},
      });
      return persist(doc, session);
    });
  }

  // ---- checkout -----------------------------------------------------------------

  /**
   * Hands every unit to the customer in ONE transaction: all units move to
   * `checked_out` (conditional on being available, on the shelf and in no one
   * else's custody), or nothing changes. The agreed rental charge is posted
   * to the ledger; an optional payment and deposit are recorded with it.
   */
  function checkout(id, vendor, input, { idempotencyKey }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (doc.checkout?.at && doc.checkout.idempotencyKey === idempotencyKey) {
        return { reservation: doc, replayed: true };
      }
      if (doc.status !== 'ready_for_pickup') throw wrongStatus(doc, 'check out', now);
      if (doc.endAt <= now) {
        throw new ApiError(409, 'RESERVATION_ENDED', 'This rental period has already ended');
      }
      if (doc.startAt.getTime() - now.getTime() > EARLY_PICKUP_MS) {
        throw new ApiError(
          409,
          'TOO_EARLY_FOR_PICKUP',
          'Pickup is possible from two hours before the booked start time',
        );
      }
      ensureAllocations(doc);
      const policy = await ensurePolicy(doc, session, now);

      const listed = allocationsFor(doc, input.units);
      if (listed.length !== doc.allocations.length) {
        throw ApiError.validation([
          {
            location: 'body',
            path: 'units',
            message: 'Record the outgoing condition of every unit in the reservation',
          },
        ]);
      }
      if (listed.some((a) => a.state !== 'prepared')) {
        throw new ApiError(409, 'PREPARATION_INCOMPLETE', 'Every unit must be prepared first');
      }
      // Batch B: a scanned / entered pickup credential is consumed with this checkout.
      if (input.handover) {
        await consumeHandover(session, doc, 'pickup', input.handover, { actor: vendor._id, now });
      }

      // Early pickup must not take units another booking needs before our start.
      if (doc.startAt > now) {
        const busy = await busyUnitIds({
          unitIds: doc.allocatedUnits,
          startAt: now,
          endAt: doc.startAt,
          now,
          session,
          excludeReservationId: doc._id,
          bufferMs: policy.turnaroundMinutes * 60_000,
        });
        if (busy.size > 0) {
          throw new ApiError(
            409,
            'TOO_EARLY_FOR_PICKUP',
            'Some units are booked by someone else until the start time',
          );
        }
      }

      const unitIds = listed.map((a) => a.unit);
      const moved = await EquipmentUnit.updateMany(
        {
          _id: op({ $in: unitIds }),
          status: 'available',
          physicalState: 'in_stock',
          custodyReservation: null,
        },
        {
          $set: { physicalState: 'checked_out', custodyReservation: doc._id },
          $inc: { allocationRevision: 1 },
        },
        { session },
      );
      if (moved.matchedCount !== unitIds.length) {
        throw new ApiError(
          409,
          'UNIT_NOT_READY',
          'A unit is no longer available or on the shelf. Reload the reservation.',
        );
      }

      input.units.forEach((entry, index) => {
        const allocation = listed[index];
        allocation.state = 'checked_out';
        allocation.checkedOutAt = now;
        allocation.checkedOutBy = vendor._id;
        allocation.outgoingCondition = {
          grade: entry.conditionGrade,
          notes: entry.conditionNotes,
          accessories: entry.accessories,
        };
      });
      doc.checkout = {
        at: now,
        by: vendor._id,
        customerAcknowledged: true,
        notes: input.notes,
        idempotencyKey,
      };
      setStatus(doc, 'active', vendorCtx(vendor, now, 'Checked out to customer'));

      if (doc.pricing.rentalSubtotal > 0) {
        await postEntry(session, doc, {
          type: 'rental_charge',
          amount: doc.pricing.rentalSubtotal,
          reason: 'Agreed rental charge',
          actorType: 'system',
          actor: vendor._id,
          idempotencyKey: 'rental_charge',
        });
      }
      const summary = await financialSummary(doc, session);
      if (input.payment) {
        if (input.payment.amount > Math.max(0, summary.balance)) {
          throw ApiError.validation([
            {
              location: 'body',
              path: 'payment.amount',
              message: `At most Rs ${Math.max(0, summary.balance)} is owed`,
            },
          ]);
        }
        await postEntry(session, doc, {
          type: 'rental_payment',
          amount: input.payment.amount,
          method: input.payment.method,
          reference: input.payment.reference,
          reason: 'Payment at checkout',
          actorType: 'vendor',
          actor: vendor._id,
          idempotencyKey: `checkout:${idempotencyKey}:payment`,
        });
      }
      if (input.deposit) {
        const remaining = summary.depositRequired - summary.totals.deposit_collected;
        if (input.deposit.amount > remaining) {
          throw ApiError.validation([
            {
              location: 'body',
              path: 'deposit.amount',
              message: `At most Rs ${Math.max(0, remaining)} deposit remains to collect`,
            },
          ]);
        }
        await postEntry(session, doc, {
          type: 'deposit_collected',
          amount: input.deposit.amount,
          method: input.deposit.method,
          reference: input.deposit.reference,
          reason: 'Security deposit at checkout',
          actorType: 'vendor',
          actor: vendor._id,
          idempotencyKey: `checkout:${idempotencyKey}:deposit`,
        });
      }
      await refreshAttention(doc, { now, session, bufferMs: policy.turnaroundMinutes * 60_000 });
      await reservationEvent(session, 'rental.checked_out', doc, {
        actorType: 'vendor',
        actor: vendor._id,
        data: {},
      });
      if (input.payment) {
        await reservationEvent(session, 'payment.recorded', doc, {
          actorType: 'vendor',
          actor: vendor._id,
          data: { amount: input.payment.amount },
        });
      }
      await persist(doc, session);
      return { reservation: doc, replayed: false };
    });
  }

  // ---- returns ------------------------------------------------------------------

  /**
   * Records the return of some or all outstanding units. The return time is
   * the server's clock. Late fees are calculated per unit from the policy
   * snapshot and finalised now. Returned units go to `awaiting_inspection`.
   */
  function recordReturn(id, vendor, input, { idempotencyKey }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      ensureAllocations(doc);
      const listed = allocationsFor(doc, input.units);

      if (listed.every((a) => a.returnKey === idempotencyKey && a.state !== 'checked_out')) {
        return { reservation: doc, replayed: true };
      }
      if (!['active', 'overdue', 'partially_returned'].includes(doc.status)) {
        throw wrongStatus(doc, 'record a return', now);
      }
      const notOut = listed.filter((a) => a.state !== 'checked_out');
      if (notOut.length > 0) {
        throw new ApiError(
          409,
          'ALREADY_RETURNED',
          `Already returned: ${notOut.map((a) => a.assetCode).join(', ')}`,
        );
      }
      const policy = await ensurePolicy(doc, session, now);
      // Batch B: a scanned / entered return credential is consumed with this return.
      if (input.handover) {
        await consumeHandover(session, doc, 'return', input.handover, { actor: vendor._id, now });
      }

      const unitIds = listed.map((a) => a.unit);
      const moved = await EquipmentUnit.updateMany(
        { _id: op({ $in: unitIds }), physicalState: 'checked_out', custodyReservation: doc._id },
        { $set: { physicalState: 'awaiting_inspection' }, $inc: { allocationRevision: 1 } },
        { session },
      );
      if (moved.matchedCount !== unitIds.length) {
        throw new ApiError(409, 'CUSTODY_MISMATCH', 'Unit custody does not match this rental');
      }

      for (const [index, entry] of input.units.entries()) {
        const allocation = listed[index];
        const outgoing = allocation.outgoingCondition?.accessories ?? [];
        const returned = entry.returnedAccessories;
        allocation.state = 'returned';
        allocation.returnedAt = now;
        allocation.returnedBy = vendor._id;
        allocation.returnedAccessories = returned;
        // Derived by the server: anything handed out and not handed back.
        allocation.missingAccessories = outgoing.filter((item) => !returned.includes(item));
        allocation.customerReportedIssues = entry.customerReportedIssues;
        allocation.returnNotes = entry.notes;
        allocation.returnKey = idempotencyKey;

        const fee = computeLateFee(doc.endAt, now, policy.lateFee);
        if (fee.overdueMinutes > 0 && !allocation.overdueSince) allocation.overdueSince = doc.endAt;
        allocation.lateFee = {
          overdueMinutes: fee.overdueMinutes,
          billableMinutes: fee.billableMinutes,
          billableHours: fee.billableHours,
          method: fee.method,
          amount: fee.amount,
          finalizedAt: now,
        };
        if (fee.amount > 0) {
          await postEntry(session, doc, {
            type: 'late_fee',
            amount: fee.amount,
            // Customer-visible: equipment name only (asset codes are staff-only; the
            // allocation link identifies the unit for vendors).
            reason: `Late return: ${doc.items[allocation.itemIndex].equipmentName}`,
            allocation: allocation._id,
            calculation: {
              expectedReturnAt: doc.endAt,
              returnedAt: now,
              overdueMinutes: fee.overdueMinutes,
              graceMinutes: policy.lateFee.graceMinutes,
              billableMinutes: fee.billableMinutes,
              billableHours: fee.billableHours,
              method: fee.method,
              hourlyFeePerUnit: policy.lateFee.hourlyFeePerUnit,
              policyVersion: policy.version,
            },
            actorType: 'system',
            actor: vendor._id,
            idempotencyKey: `late_fee:${allocation._id}:return`,
          });
        }
      }

      // Returned units stop holding the schedule; the physical state keeps
      // them unbookable until inspected.
      const returnedIds = new Set(unitIds.map(String));
      doc.allocatedUnits = doc.allocatedUnits.filter((u) => !returnedIds.has(String(u)));
      syncRentalStatus(doc, vendorCtx(vendor, now, 'Units returned'));
      await refreshFlagsSourcedFrom(doc, { now, session });
      {
        const out = doc.allocations.filter((a) => a.state === 'checked_out').length;
        const lateFees = listed.reduce((sum, a) => sum + (a.lateFee?.amount ?? 0), 0);
        await reservationEvent(
          session,
          out === 0 ? 'rental.returned' : 'rental.unit_returned',
          doc,
          {
            actorType: 'vendor',
            actor: vendor._id,
            data: { unitsReturned: listed.length, unitsOut: out, allReturned: out === 0, lateFees },
          },
        );
      }
      await persist(doc, session);
      return { reservation: doc, replayed: false };
    });
  }

  // ---- inspection ---------------------------------------------------------------

  /**
   * Inspects one returned unit. Pass → back on the shelf. Fail → unit goes on
   * maintenance hold with a maintenance record, and upcoming reservations that
   * hold it are flagged for the vendor.
   */
  async function inspect(id, unitId, vendor, input) {
    const result = await runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      ensureAllocations(doc);
      const allocation = allocationForUnit(doc, unitId);
      if (allocation.state === 'inspected') {
        throw new ApiError(409, 'ALREADY_INSPECTED', 'This unit has already been inspected');
      }
      if (allocation.state !== 'returned') {
        throw new ApiError(409, 'NOT_RETURNED', 'Only returned units can be inspected');
      }
      const unit = await EquipmentUnit.findById(allocation.unit).session(session);
      if (
        !unit ||
        unit.physicalState !== 'awaiting_inspection' ||
        String(unit.custodyReservation) !== String(doc._id)
      ) {
        throw new ApiError(409, 'CUSTODY_MISMATCH', 'Unit custody does not match this rental');
      }

      const photos = (stage) =>
        allocation.evidence.filter((e) => e.stage === stage).map((e) => e.key);
      let inspection;
      try {
        [inspection] = await Inspection.create(
          [
            {
              reservation: doc._id,
              allocation: allocation._id,
              unit: unit._id,
              equipment: allocation.equipment,
              customer: doc.customer,
              inspector: vendor._id,
              outgoing: {
                at: allocation.checkedOutAt,
                grade: allocation.outgoingCondition?.grade ?? null,
                notes: allocation.outgoingCondition?.notes ?? '',
                accessories: allocation.outgoingCondition?.accessories ?? [],
              },
              returnRecord: {
                at: allocation.returnedAt,
                returnedAccessories: allocation.returnedAccessories,
                missingAccessories: allocation.missingAccessories,
                customerReportedIssues: allocation.customerReportedIssues,
                notes: allocation.returnNotes,
              },
              conditionGrade: input.conditionGrade,
              checklist: input.checklist,
              missingAccessories: allocation.missingAccessories,
              damageDescription: input.damageDescription,
              faultDescription: input.faultDescription,
              notes: input.notes,
              beforePhotos: photos('checkout'),
              afterPhotos: [...photos('return'), ...photos('inspection')],
              result: input.result,
              recommendedAction: input.recommendedAction,
            },
          ],
          { session },
        );
      } catch (error) {
        if (error?.code === 11000) {
          throw new ApiError(409, 'ALREADY_INSPECTED', 'This unit has already been inspected');
        }
        throw error;
      }

      // The unit is back in the shop either way; custody ends.
      await EquipmentUnit.updateOne(
        { _id: unit._id, physicalState: 'awaiting_inspection', custodyReservation: doc._id },
        {
          $set: {
            physicalState: 'in_stock',
            custodyReservation: null,
            conditionGrade: input.conditionGrade,
          },
          $inc: { allocationRevision: 1, __v: 1 },
        },
        { session },
      );

      let affected = [];
      if (input.result === 'fail') {
        unit.status = (
          await EquipmentUnit.findById(unit._id, { status: 1 }).session(session)
        ).status;
        if (unit.status !== 'retired') {
          const opened = await openMaintenanceInTx(session, unit, {
            fault: input.faultDescription,
            source: { type: 'inspection', reservation: doc._id, inspection: inspection._id },
            actor: vendor._id,
            now,
          }).catch((error) => {
            // A record may already be open for this unit; link the inspection to it instead.
            if (error?.code === 'MAINTENANCE_ALREADY_OPEN') return null;
            throw error;
          });
          if (opened) {
            inspection.maintenance = opened.record._id;
            await inspection.save({ session });
            affected = opened.affected;
          }
        }
      }

      allocation.state = 'inspected';
      allocation.inspection = inspection._id;
      allocation.inspectionResult = input.result;
      await reservationEvent(
        session,
        input.result === 'pass' ? 'inspection.passed' : 'inspection.failed',
        doc,
        {
          actorType: 'vendor',
          actor: vendor._id,
          data: {
            equipment: [String(allocation.equipment)],
            equipmentName: doc.items[allocation.itemIndex].equipmentName,
            affected: affected.length,
          },
        },
      );
      await persist(doc, session);
      return { reservation: doc, inspection, affected, equipment: unit.equipment };
    });
    if (input.result === 'fail') await recountUnits(result.equipment);
    return result;
  }

  /**
   * Records the vendor's decision on damage / missing-accessory charges for one
   * inspection. Charges need an inspection finding that justifies them and a
   * reason; they are posted to the ledger once (deterministic keys).
   */
  function decideCharges(id, inspectionId, vendor, input) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (['completed', 'cancelled', 'rejected', 'expired'].includes(doc.status)) {
        throw wrongStatus(doc, 'change charges', now);
      }
      const inspection = await Inspection.findOne({
        _id: toId(inspectionId),
        reservation: doc._id,
      }).session(session);
      if (!inspection) throw ApiError.notFound('Inspection not found');
      if (inspection.chargeDecision?.decision) {
        throw new ApiError(409, 'ALREADY_DECIDED', 'A charge decision was already recorded');
      }
      if (!needsChargeDecision(inspection)) {
        throw new ApiError(
          409,
          'NO_CHARGEABLE_FINDINGS',
          'This inspection found nothing to charge',
        );
      }

      const problems = [];
      if (input.decision === 'charged') {
        const damage = input.damageAmount ?? 0;
        const missing = input.missingAccessoryAmount ?? 0;
        if (damage > 0 && inspection.result !== 'fail' && !inspection.damageDescription) {
          problems.push({ path: 'damageAmount', message: 'The inspection recorded no damage' });
        }
        if (missing > 0 && inspection.missingAccessories.length === 0) {
          problems.push({
            path: 'missingAccessoryAmount',
            message: 'The inspection recorded no missing accessories',
          });
        }
        if (damage + missing === 0) {
          problems.push({ path: 'damageAmount', message: 'Enter the amount to charge' });
        }
        if (problems.length) {
          throw ApiError.validation(problems.map((p) => ({ location: 'body', ...p })));
        }
        const base = {
          inspection: inspection._id,
          allocation: inspection.allocation,
          reason: input.reason,
          actorType: 'vendor',
          actor: vendor._id,
        };
        if (damage > 0) {
          await postEntry(session, doc, {
            ...base,
            type: 'damage_charge',
            amount: damage,
            idempotencyKey: `damage:${inspection._id}`,
          });
        }
        if (missing > 0) {
          await postEntry(session, doc, {
            ...base,
            type: 'missing_accessory_charge',
            amount: missing,
            idempotencyKey: `missing:${inspection._id}`,
          });
        }
      }
      inspection.chargeDecision = {
        decision: input.decision,
        decidedBy: vendor._id,
        decidedAt: now,
        reason: input.reason,
      };
      await inspection.save({ session });
      if (input.decision === 'charged') {
        const amount = (input.damageAmount ?? 0) + (input.missingAccessoryAmount ?? 0);
        await reservationEvent(session, 'charges.approved', doc, {
          actorType: 'vendor',
          actor: vendor._id,
          data: { amount, reason: input.reason },
        });
      }
      await persist(doc, session);
      return { reservation: doc, inspection };
    });
  }

  // ---- completion -----------------------------------------------------------------

  /**
   * Closes the rental. Requires every unit returned and inspected, late fees
   * finalised, damage decisions recorded and the deposit fully accounted for
   * (deducted or refunded). An overpayment must be refunded first; an unpaid
   * balance can only be closed as "outstanding" with an explicit note.
   */
  function complete(id, vendor, { note, acknowledgeOutstanding }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (doc.status === 'completed') {
        throw new ApiError(409, 'ALREADY_COMPLETED', 'This rental is already completed');
      }
      if (doc.status !== 'awaiting_inspection') throw wrongStatus(doc, 'complete', now);
      const pending = doc.allocations.filter((a) => a.state !== 'inspected');
      if (pending.length > 0) {
        throw new ApiError(
          409,
          'INSPECTION_PENDING',
          `${pending.length} unit(s) still need inspection`,
        );
      }
      if (doc.allocations.some((a) => !a.lateFee?.finalizedAt)) {
        throw new ApiError(409, 'LATE_FEES_NOT_FINAL', 'Late fees are not finalised');
      }
      const inspections = await Inspection.find({ reservation: doc._id }).session(session);
      const undecided = inspections.filter(
        (i) => needsChargeDecision(i) && !i.chargeDecision?.decision,
      );
      if (undecided.length > 0) {
        throw new ApiError(
          409,
          'CHARGE_DECISION_PENDING',
          'Decide whether to charge for the damage or missing items found at inspection',
        );
      }
      const summary = await financialSummary(doc, session);
      if (summary.depositHeld > 0) {
        throw new ApiError(
          409,
          'DEPOSIT_UNSETTLED',
          `Rs ${summary.depositHeld} of deposit is still held. Deduct or refund it first.`,
        );
      }
      if (summary.balance < 0) {
        throw new ApiError(
          409,
          'REFUND_DUE',
          `The customer has overpaid by Rs ${-summary.balance}. Record the refund first.`,
        );
      }
      if (summary.balance > 0 && !(acknowledgeOutstanding && note.length >= 3)) {
        throw new ApiError(
          409,
          'BALANCE_OUTSTANDING',
          `Rs ${summary.balance} is unpaid. Collect it, or acknowledge the outstanding balance with a note.`,
        );
      }
      setStatus(doc, 'completed', vendorCtx(vendor, now, note || 'Rental completed'));
      doc.completion = {
        at: now,
        by: vendor._id,
        financialStatus: summary.balance > 0 ? 'outstanding' : 'settled',
        note,
      };
      await reservationEvent(session, 'rental.completed', doc, {
        actorType: 'vendor',
        actor: vendor._id,
        data: { outstanding: Math.max(0, summary.balance) },
      });
      return persist(doc, session);
    });
  }

  // ---- replacement ------------------------------------------------------------------

  const REPLACEABLE = ['confirmed', 'preparing', 'ready_for_pickup'];

  async function replacementCandidates(id, unitId) {
    const now = new Date();
    const doc = await Reservation.findById(id);
    if (!doc) throw ApiError.notFound('Reservation not found');
    if (!REPLACEABLE.includes(doc.status)) throw wrongStatus(doc, 'replace units', now);
    ensureAllocations(doc);
    const allocation = allocationForUnit(doc, unitId);
    const free = await freeUnits({
      equipmentId: allocation.equipment,
      startAt: doc.startAt > now ? doc.startAt : now,
      endAt: doc.endAt,
      now,
      bufferMs: await bufferMs(),
      excludeReservationId: doc._id,
    });
    const own = new Set(doc.allocatedUnits.map(String));
    const candidates = free.filter((u) => !own.has(String(u._id)));
    const details = await EquipmentUnit.find(
      { _id: op({ $in: candidates.map((u) => u._id) }) },
      { assetCode: 1, conditionGrade: 1 },
    )
      .sort({ assetCode: 1 })
      .lean();
    return { reservation: doc, allocation, candidates: details };
  }

  /**
   * Moves one allocation to another unit of the same equipment, atomically:
   * the new unit is re-checked inside the transaction (in service, free for
   * the whole period including the turnaround buffer), both units are
   * touched so concurrent bookings conflict, and the change is recorded in
   * the allocation history. A ready reservation goes back to preparing.
   */
  function reassign(id, unitId, vendor, { unit: newUnitId, reason }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (!REPLACEABLE.includes(doc.status)) throw wrongStatus(doc, 'replace units', now);
      if (doc.endAt <= now) {
        throw new ApiError(409, 'RESERVATION_ENDED', 'This rental period has already ended');
      }
      ensureAllocations(doc);
      const allocation = allocationForUnit(doc, unitId);
      if (doc.allocatedUnits.some((u) => String(u) === String(newUnitId))) {
        throw new ApiError(
          409,
          'UNIT_ALREADY_ALLOCATED',
          'That unit is already in this reservation',
        );
      }
      const target = await EquipmentUnit.findById(newUnitId).session(session);
      if (!target || String(target.equipment) !== String(allocation.equipment)) {
        throw ApiError.validation([
          { location: 'body', path: 'unit', message: 'Choose a unit of the same equipment' },
        ]);
      }
      const free = await freeUnits({
        equipmentId: allocation.equipment,
        startAt: doc.startAt > now ? doc.startAt : now,
        endAt: doc.endAt,
        now,
        session,
        bufferMs: await bufferMs(session),
        excludeReservationId: doc._id,
      });
      if (!free.some((u) => String(u._id) === String(target._id))) {
        throw new ApiError(
          409,
          'UNIT_UNAVAILABLE',
          `Unit ${target.assetCode} is not free for this rental period`,
        );
      }
      await bumpUnits([allocation.unit, target._id], session);

      const fromUnit = allocation.unit;
      const fromAssetCode = allocation.assetCode;
      allocation.unit = target._id;
      allocation.assetCode = target.assetCode;
      allocation.state = 'allocated';
      allocation.preparedAt = null;
      allocation.preparedBy = null;
      allocation.preparationNotes = '';
      allocation.accessoriesVerified = [];
      const item = doc.items[allocation.itemIndex];
      const position = item.units.findIndex((u) => String(u) === String(fromUnit));
      if (position >= 0) {
        item.units.set(position, target._id);
        item.unitAssetCodes.set(position, target.assetCode);
      }
      doc.allocatedUnits = doc.allocatedUnits.map((u) =>
        String(u) === String(fromUnit) ? target._id : u,
      );
      doc.allocationHistory.push({
        allocation: allocation._id,
        fromUnit,
        fromAssetCode,
        toUnit: target._id,
        toAssetCode: target.assetCode,
        reason,
        by: vendor._id,
        at: now,
      });
      if (doc.status === 'ready_for_pickup') {
        setStatus(doc, 'preparing', vendorCtx(vendor, now, 'Unit replaced — prepare the new unit'));
        doc.preparation.readyAt = null;
        doc.preparation.readyBy = null;
      }
      await refreshAttention(doc, { now, session, bufferMs: await bufferMs(session) });
      await reservationEvent(session, 'reservation.reassigned', doc, {
        actorType: 'vendor',
        actor: vendor._id,
        data: { equipment: [String(allocation.equipment)] },
      });
      return persist(doc, session);
    });
  }

  return {
    startPreparation,
    prepareUnit,
    prepareUnits,
    markReady,
    checkout,
    recordReturn,
    inspect,
    decideCharges,
    complete,
    replacementCandidates,
    reassign,
  };
}
