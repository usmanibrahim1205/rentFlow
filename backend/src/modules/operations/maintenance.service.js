import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op, paginate } from '../../utils/query.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { recountUnits } from '../inventory/units.service.js';
import { blockedByReservations } from '../reservations/integrity.js';
import {
  flagUnitUnavailable,
  refreshAttentionForUnit,
  upcomingReservationsHoldingUnit,
} from './attention.js';
import { toId } from './common.js';
import { ACTIVE_MAINTENANCE, MaintenanceRecord } from './maintenance.model.js';
import { getOperationalSettings } from './settings.model.js';
import { recordEvent } from '../automation/events.js';
import { Equipment } from '../inventory/equipment.model.js';

async function equipmentName(id, session) {
  return (await Equipment.findById(id, { name: 1 }).session(session).lean())?.name ?? 'Equipment';
}

const alreadyOpen = (unit) =>
  new ApiError(
    409,
    'MAINTENANCE_ALREADY_OPEN',
    `Unit ${unit.assetCode} already has an open maintenance record`,
  );

/**
 * Puts a unit on maintenance hold inside an existing transaction and creates
 * its maintenance record. Upcoming reservations holding the unit are flagged
 * ("needs attention") — never silently cancelled or reassigned.
 */
export async function openMaintenanceInTx(
  session,
  unit,
  { fault, source, actor, estimatedCost = null, now },
) {
  if (
    await MaintenanceRecord.exists({
      unit: unit._id,
      status: op({ $in: ACTIVE_MAINTENANCE }),
    }).session(session)
  ) {
    throw alreadyOpen(unit);
  }
  if (unit.status === 'available') {
    const changed = await EquipmentUnit.updateOne(
      { _id: unit._id, status: 'available' },
      {
        $set: { status: 'maintenance', statusChangedAt: now },
        $inc: { allocationRevision: 1, __v: 1 },
      },
      { session },
    );
    if (changed.modifiedCount !== 1) {
      throw new ApiError(
        409,
        'CONFLICT',
        'The unit was changed by someone else. Reload and try again.',
      );
    }
  } else {
    await EquipmentUnit.updateOne(
      { _id: unit._id },
      { $inc: { allocationRevision: 1 } },
      { session },
    );
  }

  let record;
  try {
    [record] = await MaintenanceRecord.create(
      [
        {
          unit: unit._id,
          equipment: unit.equipment,
          source,
          fault,
          status: 'open',
          estimatedCost,
          openedAt: now,
          openedBy: actor,
          notes: [],
        },
      ],
      { session },
    );
  } catch (error) {
    if (error?.code === 11000) throw alreadyOpen(unit);
    throw error;
  }

  const affected = await flagUnitUnavailable(unit, {
    maintenanceId: record._id,
    now,
    session,
    message: `Unit ${unit.assetCode} is on maintenance hold: ${fault.slice(0, 120)}`,
  });
  await recordEvent(session, {
    type: 'maintenance.opened',
    entity: { kind: 'maintenance', id: record._id },
    reservation: source.reservation ?? null,
    actorType: 'vendor',
    actor,
    data: {
      equipmentName: await equipmentName(unit.equipment, session),
      fault: fault.slice(0, 200),
    },
  });
  for (const reservation of affected) {
    await recordEvent(session, {
      type: 'reservation.affected',
      reservation: reservation._id,
      entity: { kind: 'reservation', id: reservation._id },
      actorType: 'system',
      data: {
        reference: reservation.reference,
        message: `${reservation.reference}: an allocated unit is on maintenance hold. Replace it or contact the customer.`,
      },
    });
  }
  return { record, affected };
}

export const maintenanceService = {
  async list({ status, page, limit }) {
    const filter =
      status === 'active'
        ? { status: op({ $in: ACTIVE_MAINTENANCE }) }
        : status === 'all'
          ? {}
          : { status };
    return paginate(
      MaintenanceRecord.find(filter)
        .sort({ openedAt: -1, _id: -1 })
        .populate('unit', 'assetCode status conditionGrade')
        .populate('equipment', 'name slug'),
      MaintenanceRecord.countDocuments(filter),
      { page, limit },
    );
  },

  async get(id) {
    const record = await MaintenanceRecord.findById(id)
      .populate('unit', 'assetCode status conditionGrade physicalState')
      .populate('equipment', 'name slug');
    if (!record) throw ApiError.notFound('Maintenance record not found');
    return record;
  },

  /**
   * Vendor opens maintenance for a unit (fault report or planned work).
   *
   * Refused for retired units, units with a customer or awaiting inspection
   * (inspect them instead) and units that already have an active record.
   * If upcoming reservations hold the unit, `faultHold: true` is required —
   * the reservations are then flagged for the vendor to resolve.
   */
  async open(vendor, { unit: unitId, fault, faultHold, estimatedCost }) {
    const result = await runTransaction(async (session) => {
      const now = new Date();
      const unit = await EquipmentUnit.findById(unitId).session(session);
      if (!unit) throw ApiError.notFound('Unit not found');
      if (unit.status === 'retired') {
        throw new ApiError(409, 'UNIT_RETIRED', 'Retired units cannot be sent to maintenance');
      }
      if (unit.physicalState === 'checked_out') {
        throw new ApiError(
          409,
          'UNIT_IN_CUSTODY',
          `Unit ${unit.assetCode} is with a customer. Record the fault when it is returned and inspected.`,
        );
      }
      if (unit.physicalState === 'awaiting_inspection') {
        throw new ApiError(
          409,
          'UNIT_AWAITING_INSPECTION',
          `Unit ${unit.assetCode} is awaiting inspection. A failed inspection opens maintenance.`,
        );
      }
      if (!faultHold) {
        const upcoming = await upcomingReservationsHoldingUnit(unit._id, { now, session });
        if (upcoming.length > 0) {
          throw blockedByReservations(
            'UNIT_HAS_RESERVATIONS',
            `Unit ${unit.assetCode} is allocated to upcoming reservations. Confirm a fault hold to flag them for replacement.`,
            upcoming,
          );
        }
      }
      return openMaintenanceInTx(session, unit, {
        fault,
        source: {
          type: faultHold ? 'fault_report' : 'manual',
          reservation: null,
          inspection: null,
        },
        actor: vendor._id,
        estimatedCost: estimatedCost ?? null,
        now,
      });
    });
    await recountUnits(result.record.equipment);
    return { record: await this.get(result.record._id), affected: result.affected };
  },

  async start(id) {
    const now = new Date();
    const record = await MaintenanceRecord.findOneAndUpdate(
      { _id: toId(id), status: 'open' },
      { $set: { status: 'in_progress', startedAt: now }, $inc: { __v: 1 } },
      { returnDocument: 'after' },
    );
    if (!record) {
      const exists = await MaintenanceRecord.exists({ _id: toId(id) });
      if (!exists) throw ApiError.notFound('Maintenance record not found');
      throw new ApiError(409, 'INVALID_STATUS_TRANSITION', 'Only open maintenance can be started');
    }
    return this.get(record._id);
  },

  async addNote(id, vendor, { text, estimatedCost }) {
    const record = await MaintenanceRecord.findOneAndUpdate(
      { _id: toId(id), status: op({ $in: ACTIVE_MAINTENANCE }) },
      {
        $push: { notes: { text, by: vendor._id, at: new Date() } },
        ...(estimatedCost !== undefined && { $set: { estimatedCost } }),
        $inc: { __v: 1 },
      },
      { returnDocument: 'after' },
    );
    if (!record) {
      if (!(await MaintenanceRecord.exists({ _id: toId(id) }))) {
        throw ApiError.notFound('Maintenance record not found');
      }
      throw new ApiError(
        409,
        'MAINTENANCE_CLOSED',
        'Completed maintenance records cannot be changed',
      );
    }
    return this.get(record._id);
  },

  /**
   * Completes maintenance after an explicit condition check. `restore` puts
   * the unit back in service (never a retired unit); `keep_out_of_service`
   * closes the record but leaves the unit unavailable (e.g. to retire it).
   */
  async complete(id, vendor, { conditionVerified, conditionGrade, notes, outcome, actualCost }) {
    if (conditionVerified !== true) {
      throw ApiError.validation([
        {
          location: 'body',
          path: 'conditionVerified',
          message: 'Confirm you verified the unit condition',
        },
      ]);
    }
    const record = await runTransaction(async (session) => {
      const now = new Date();
      const current = await MaintenanceRecord.findById(id).session(session);
      if (!current) throw ApiError.notFound('Maintenance record not found');
      if (!ACTIVE_MAINTENANCE.includes(current.status)) {
        throw new ApiError(
          409,
          'MAINTENANCE_CLOSED',
          'This maintenance record is already completed',
        );
      }
      const unit = await EquipmentUnit.findById(current.unit).session(session);
      if (outcome === 'restore') {
        if (unit.status === 'retired') {
          throw new ApiError(409, 'UNIT_RETIRED', 'Retired units cannot return to service');
        }
        await EquipmentUnit.updateOne(
          { _id: unit._id, status: op({ $in: ['maintenance', 'available'] }) },
          {
            $set: { status: 'available', statusChangedAt: now, conditionGrade },
            $inc: { allocationRevision: 1, __v: 1 },
          },
          { session },
        );
      } else {
        await EquipmentUnit.updateOne(
          { _id: unit._id },
          { $set: { conditionGrade }, $inc: { allocationRevision: 1, __v: 1 } },
          { session },
        );
      }
      const updated = await MaintenanceRecord.findOneAndUpdate(
        { _id: current._id, status: current.status },
        {
          $set: {
            status: 'completed',
            completedAt: now,
            completedBy: vendor._id,
            verification: { conditionGrade, notes, verifiedAt: now },
            outcome: outcome === 'restore' ? 'restored' : 'kept_out_of_service',
            ...(actualCost !== undefined && { actualCost }),
          },
          $inc: { __v: 1 },
        },
        { session, returnDocument: 'after' },
      );
      if (!updated)
        throw new ApiError(409, 'CONFLICT', 'The record changed. Reload and try again.');
      if (outcome === 'restore') {
        const { turnaroundMinutes } = await getOperationalSettings(session);
        await refreshAttentionForUnit(unit._id, {
          now,
          session,
          bufferMs: turnaroundMinutes * 60_000,
        });
      }
      await recordEvent(session, {
        type: 'maintenance.completed',
        entity: { kind: 'maintenance', id: updated._id },
        actorType: 'vendor',
        actor: vendor._id,
        // Restored units can satisfy waiting customers.
        data: { equipment: outcome === 'restore' ? [String(updated.equipment)] : [], outcome },
      });
      return updated;
    });
    await recountUnits(record.equipment);
    return this.get(record._id);
  },
};
