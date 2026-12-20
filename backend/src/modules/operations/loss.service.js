import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { reservationEvent } from '../automation/events.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { recountUnits } from '../inventory/units.service.js';
import { Reservation } from '../reservations/reservation.model.js';
import { refreshAttention } from './attention.js';
import {
  allocationForUnit,
  assertNoCardData,
  ensurePolicy,
  loadReservation,
  persist,
  postEntry,
  toId,
} from './common.js';
import { computeLateFee, effectiveStatus, ensureAllocations, syncRentalStatus } from './lifecycle.js';
import { openMaintenanceInTx } from './maintenance.service.js';
import { getOperationalSettings } from './settings.model.js';

/**
 * Lost, stolen or permanently unreturned equipment.
 *
 * A loss is DECLARED by staff, never inferred: the unit's custody ends with a documented
 * declaration (what happened, how the customer was contacted, any police report), not with
 * a fake return. In one transaction:
 *
 * - the allocation becomes `lost` (final for this rental) and keeps the evidence;
 * - the unit leaves the bookable inventory (`physicalState: lost`, custody released);
 * - late fees accrued until the declaration are finalised under the rental's snapshotted
 *   policy (staff may waive them), so lateness stops accruing with the declaration;
 * - an optional replacement charge decided by staff is posted as `loss_charge` (never an
 *   automatic amount, never AI-decided);
 * - upcoming bookings that held the unit are re-flagged (the automation substitutes an
 *   equivalent unit where one is free).
 *
 * The rental then continues normally: settlement, deposit application and completion run
 * like any other rental, so it can finally close. If the unit turns up later it is
 * recovered, inspected and returned to service; the declaration is kept for audit.
 */

const OUT_STATUSES = ['active', 'overdue', 'partially_returned'];
const MIN_SUMMARY = 20;

const invalid = (path, message) => ApiError.validation([{ location: 'body', path, message }]);

export function createLossService() {
  function declare(id, unitId, vendor, input, { idempotencyKey }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation({ _id: toId(id) }, session);
      ensureAllocations(doc);
      const allocation = allocationForUnit(doc, unitId);
      if (allocation.state === 'lost' && allocation.loss?.idempotencyKey === idempotencyKey) {
        return { reservation: doc, replayed: true };
      }
      if (allocation.state === 'lost') {
        throw new ApiError(409, 'ALREADY_DECLARED_LOST', 'This unit is already declared lost');
      }
      if (!OUT_STATUSES.includes(doc.status) || allocation.state !== 'checked_out') {
        throw new ApiError(
          409,
          'NOT_WITH_CUSTOMER',
          'Only a unit that is still with the customer can be declared lost',
        );
      }
      if (input.confirmAuthorization !== true) {
        throw invalid(
          'confirmAuthorization',
          'Confirm that you are authorised to declare this loss and that the evidence is accurate',
        );
      }
      const summary = (input.summary ?? '').trim();
      if (summary.length < MIN_SUMMARY) {
        throw invalid('summary', `Describe what happened (at least ${MIN_SUMMARY} characters)`);
      }
      const contactAttempts = (input.contactAttempts ?? '').trim();
      if (input.kind === 'not_returned') {
        if (effectiveStatus(doc, now) !== 'overdue') {
          throw new ApiError(
            409,
            'NOT_OVERDUE',
            'A unit can be declared not returned only once the rental is overdue',
          );
        }
        if (contactAttempts.length < 10) {
          throw invalid('contactAttempts', 'Record how and when the customer was contacted');
        }
      }
      const charge = input.charge ?? null;
      if (charge) {
        if (!Number.isSafeInteger(charge.amount) || charge.amount < 1) {
          throw invalid('charge.amount', 'Enter the replacement charge in whole rupees');
        }
        if ((charge.reason ?? '').trim().length < 5) {
          throw invalid('charge.reason', 'Explain how the replacement charge was decided');
        }
      }
      for (const [path, value] of [
        ['summary', summary],
        ['contactAttempts', contactAttempts],
        ['policeReportReference', input.policeReportReference],
        ['customerStatement', input.customerStatement],
      ]) {
        assertNoCardData(value, path);
      }

      const moved = await EquipmentUnit.updateOne(
        { _id: allocation.unit, physicalState: 'checked_out', custodyReservation: doc._id },
        {
          $set: {
            physicalState: 'lost',
            custodyReservation: null,
            lostOn: { reservation: doc._id, at: now },
          },
          $inc: { allocationRevision: 1, __v: 1 },
        },
        { session },
      );
      if (moved.matchedCount !== 1) {
        throw new ApiError(409, 'CUSTODY_MISMATCH', 'Unit custody does not match this rental');
      }

      const policy = await ensurePolicy(doc, session, now);
      const fee = computeLateFee(doc.endAt, now, policy.lateFee);
      const chargeLateFee = input.chargeLateFee !== false;
      if (fee.overdueMinutes > 0 && !allocation.overdueSince) allocation.overdueSince = doc.endAt;
      const lateFeeAmount = chargeLateFee ? fee.amount : 0;
      allocation.lateFee = {
        overdueMinutes: fee.overdueMinutes,
        billableMinutes: chargeLateFee ? fee.billableMinutes : 0,
        billableHours: chargeLateFee ? fee.billableHours : 0,
        method: fee.method,
        amount: lateFeeAmount,
        finalizedAt: now,
      };
      const equipmentName = doc.items[allocation.itemIndex].equipmentName;
      if (lateFeeAmount > 0) {
        await postEntry(session, doc, {
          type: 'late_fee',
          amount: lateFeeAmount,
          reason: `Late until declared ${input.kind.replaceAll('_', ' ')}: ${equipmentName}`,
          allocation: allocation._id,
          calculation: {
            expectedReturnAt: doc.endAt,
            chargedUntil: now,
            overdueMinutes: fee.overdueMinutes,
            graceMinutes: policy.lateFee.graceMinutes,
            billableMinutes: fee.billableMinutes,
            billableHours: fee.billableHours,
            method: fee.method,
            hourlyFeePerUnit: policy.lateFee.hourlyFeePerUnit,
            policyVersion: policy.version,
            endedBy: 'loss_declaration',
          },
          actorType: 'system',
          actor: vendor._id,
          idempotencyKey: `late_fee:${allocation._id}:loss`,
        });
      }
      if (charge) {
        await postEntry(session, doc, {
          type: 'loss_charge',
          amount: charge.amount,
          reason: charge.reason.trim(),
          allocation: allocation._id,
          actorType: 'vendor',
          actor: vendor._id,
          idempotencyKey: `loss:${allocation._id}`,
        });
      }

      allocation.state = 'lost';
      allocation.loss = {
        kind: input.kind,
        declaredAt: now,
        declaredBy: vendor._id,
        summary,
        contactAttempts,
        policeReportReference: (input.policeReportReference ?? '').trim(),
        customerStatement: (input.customerStatement ?? '').trim(),
        lateFeeCharged: lateFeeAmount,
        chargeAmount: charge?.amount ?? 0,
        chargeReason: charge?.reason?.trim() ?? '',
        idempotencyKey,
      };
      doc.allocatedUnits = doc.allocatedUnits.filter((u) => String(u) !== String(allocation.unit));
      for (const flag of doc.attention) {
        if (!flag.resolvedAt && flag.type === 'overdue_escalation') {
          flag.resolvedAt = now;
          flag.resolution = 'Unit declared lost';
        }
      }
      syncRentalStatus(doc, {
        actorType: 'vendor',
        actor: vendor._id,
        reason: `Unit declared ${input.kind.replaceAll('_', ' ')}`,
        now,
      });

      // Upcoming bookings of this unit now need another one.
      const { turnaroundMinutes } = await getOperationalSettings(session);
      const dependants = await Reservation.find({
        _id: op({ $ne: doc._id }),
        allocatedUnits: allocation.unit,
        status: op({ $in: ['pending_confirmation', 'confirmed', 'preparing', 'ready_for_pickup'] }),
      }).session(session);
      for (const other of dependants) {
        if (await refreshAttention(other, { now, session, bufferMs: turnaroundMinutes * 60_000 })) {
          await persist(other, session);
        }
      }

      await reservationEvent(session, 'rental.unit_lost', doc, {
        actorType: 'vendor',
        actor: vendor._id,
        data: {
          kind: input.kind,
          kindLabel: input.kind.replaceAll('_', ' '),
          equipmentName,
          lateFees: lateFeeAmount,
          charge: charge?.amount ?? 0,
        },
      });
      if (charge) {
        await reservationEvent(session, 'charges.approved', doc, {
          actorType: 'vendor',
          actor: vendor._id,
          data: { amount: charge.amount, reason: charge.reason.trim() },
        });
      }
      await persist(doc, session);
      return { reservation: doc, equipment: allocation.equipment, replayed: false };
    }).then(async (result) => {
      if (!result.replayed) await recountUnits(result.equipment);
      return result;
    });
  }

  /**
   * The unit came back after a loss declaration. Before completion it is received like a
   * return (then inspected as usual). After completion the rental is not reopened: the unit
   * comes back on a maintenance hold, so it is inspected before anyone can book it.
   * Charges already posted are not reversed automatically — that is a staff decision
   * (an adjustment credit with a reason).
   */
  function recover(id, unitId, vendor, { note = '', returnedAccessories = [] } = {}) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation({ _id: toId(id) }, session);
      ensureAllocations(doc);
      const allocation = allocationForUnit(doc, unitId);
      if (allocation.state !== 'lost') {
        throw new ApiError(409, 'NOT_LOST', 'This unit is not declared lost');
      }
      const unit = await EquipmentUnit.findById(allocation.unit).session(session);
      if (!unit || unit.physicalState !== 'lost') {
        throw new ApiError(409, 'CUSTODY_MISMATCH', 'This unit is not recorded as lost');
      }
      allocation.loss.recoveredAt = now;
      allocation.loss.recoveredBy = vendor._id;
      allocation.loss.recoveryNote = note.trim();
      if (doc.status !== 'completed') {
        await EquipmentUnit.updateOne(
          { _id: unit._id, physicalState: 'lost' },
          {
            $set: {
              physicalState: 'awaiting_inspection',
              custodyReservation: doc._id,
              lostOn: { reservation: null, at: null },
            },
            $inc: { allocationRevision: 1, __v: 1 },
          },
          { session },
        );
        const outgoing = allocation.outgoingCondition?.accessories ?? [];
        allocation.state = 'returned';
        allocation.returnedAt = now;
        allocation.returnedBy = vendor._id;
        allocation.returnedAccessories = returnedAccessories;
        allocation.missingAccessories = outgoing.filter((a) => !returnedAccessories.includes(a));
        allocation.returnNotes = `Recovered after loss declaration. ${note}`.trim();
        syncRentalStatus(doc, {
          actorType: 'vendor',
          actor: vendor._id,
          reason: 'Lost unit recovered',
          now,
        });
      } else {
        await EquipmentUnit.updateOne(
          { _id: unit._id, physicalState: 'lost' },
          {
            $set: { physicalState: 'in_stock', lostOn: { reservation: null, at: null } },
            $inc: { allocationRevision: 1, __v: 1 },
          },
          { session },
        );
        unit.physicalState = 'in_stock';
        if (unit.status === 'available') {
          await openMaintenanceInTx(session, unit, {
            fault: `Recovered after being declared lost on ${doc.reference}. Inspect before use.`,
            source: { type: 'manual', reservation: doc._id },
            actor: vendor._id,
            now,
          }).catch((error) => {
            if (error?.code === 'MAINTENANCE_ALREADY_OPEN') return null;
            throw error;
          });
        }
      }
      await reservationEvent(session, 'rental.unit_recovered', doc, {
        actorType: 'vendor',
        actor: vendor._id,
        data: { equipmentName: doc.items[allocation.itemIndex].equipmentName },
      });
      await persist(doc, session);
      return { reservation: doc, equipment: allocation.equipment };
    }).then(async (result) => {
      await recountUnits(result.equipment);
      return result;
    });
  }

  return { declare, recover };
}
