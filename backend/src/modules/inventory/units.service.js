import mongoose from 'mongoose';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { ACTIVE_MAINTENANCE, MaintenanceRecord } from '../operations/maintenance.model.js';
import { activeReservationsFor, blockedByReservations } from '../reservations/integrity.js';
import { signalInventoryAvailable } from './availabilitySignals.js';
import { Equipment } from './equipment.model.js';
import { EquipmentUnit, UNIT_STATUS_TRANSITIONS } from './unit.model.js';

// Fields that may still be edited after a unit is retired (record keeping only).
const RETIRED_EDITABLE = new Set(['conditionNotes', 'internalNotes']);
const MAX_UNITS_LISTED = 500;

const notFound = () => ApiError.notFound('Unit not found');
const assetCodeInUse = (code) =>
  new ApiError(409, 'ASSET_CODE_IN_USE', `Asset code ${code} is already in use`, [
    { location: 'body', path: 'assetCode', message: `Asset code ${code} is already in use` },
  ]);

async function findOrThrow(id) {
  const unit = await EquipmentUnit.findById(id);
  if (!unit) throw notFound();
  return unit;
}

async function equipmentExists(equipmentId) {
  if (!(await Equipment.exists({ _id: equipmentId }))) {
    throw ApiError.notFound('Equipment not found');
  }
}

/**
 * Recomputes the equipment's operational stock counters from its units.
 * Idempotent: always derived from the unit documents, never incremented.
 */
export async function recountUnits(equipmentId) {
  const rows = await EquipmentUnit.aggregate([
    { $match: { equipment: new mongoose.Types.ObjectId(String(equipmentId)) } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const counts = { available: 0, maintenance: 0, retired: 0, lost: 0 };
  for (const row of rows) counts[row._id] = row.count;
  // Units declared lost on a rental are not stock until recovered.
  const equipment = new mongoose.Types.ObjectId(String(equipmentId));
  counts.lost = await EquipmentUnit.countDocuments({
    equipment,
    status: op({ $ne: 'retired' }),
    physicalState: 'lost',
  });
  const lostInService = await EquipmentUnit.countDocuments({
    equipment,
    status: 'available',
    physicalState: 'lost',
  });
  counts.available = Math.max(0, counts.available - lostInService);
  await Equipment.updateOne({ _id: equipmentId }, { $set: { unitCounts: counts } });
  return counts;
}

async function save(unit) {
  try {
    return await unit.save();
  } catch (error) {
    if (error?.code === 11000) throw assetCodeInUse(unit.assetCode);
    throw error;
  }
}

export const unitsService = {
  async listForEquipment(equipmentId, { status }) {
    await equipmentExists(equipmentId);
    const filter = { equipment: equipmentId };
    if (status !== 'all') filter.status = status;
    return EquipmentUnit.find(filter).sort({ assetCode: 1 }).limit(MAX_UNITS_LISTED);
  },

  get: findOrThrow,

  async create(equipmentId, fields) {
    await equipmentExists(equipmentId);
    if (await EquipmentUnit.exists({ assetCode: fields.assetCode })) {
      throw assetCodeInUse(fields.assetCode);
    }
    const unit = await save(
      new EquipmentUnit({ ...fields, equipment: equipmentId, statusChangedAt: new Date() }),
    );
    await recountUnits(equipmentId);
    if (unit.status === 'available') {
      await signalInventoryAvailable([equipmentId], { reason: 'unit_added' });
    }
    return unit;
  },

  /** Edits details. Status is not editable here (see changeStatus). */
  async update(id, changes) {
    const unit = await findOrThrow(id);

    if (unit.status === 'retired') {
      const blocked = Object.keys(changes).filter((key) => !RETIRED_EDITABLE.has(key));
      if (blocked.length > 0) {
        throw new ApiError(
          409,
          'UNIT_RETIRED',
          'Retired units are kept for records; only notes can be changed',
        );
      }
    }
    if (changes.assetCode && changes.assetCode !== unit.assetCode) {
      if (await EquipmentUnit.exists({ assetCode: changes.assetCode })) {
        throw assetCodeInUse(changes.assetCode);
      }
    }
    unit.set(changes);
    return save(unit);
  },

  /**
   * Taking a unit out of service (maintenance/retired) is refused while a
   * reservation still holds it. The check and the status write happen in one
   * transaction that also bumps the unit's allocation token, so a reservation
   * allocating this unit at the same moment conflicts and retries.
   */
  async changeStatus(id, { status }) {
    const updated = await runTransaction(async (session) => {
      const now = new Date();
      const unit = await EquipmentUnit.findById(id).session(session);
      if (!unit) throw notFound();
      const allowed = UNIT_STATUS_TRANSITIONS[unit.status];
      if (!allowed.includes(status)) {
        throw new ApiError(
          409,
          'INVALID_STATUS_TRANSITION',
          unit.status === 'retired'
            ? 'Retired units cannot return to service'
            : `A unit cannot change from ${unit.status} to ${status}`,
        );
      }

      // Phase 5: custody and maintenance records own these transitions.
      if ((unit.physicalState ?? 'in_stock') !== 'in_stock') {
        throw new ApiError(
          409,
          'UNIT_IN_CUSTODY',
          unit.physicalState === 'checked_out'
            ? `Unit ${unit.assetCode} is with a customer`
            : `Unit ${unit.assetCode} is awaiting inspection`,
        );
      }
      if (
        status === 'available' &&
        (await MaintenanceRecord.exists({
          unit: unit._id,
          status: op({ $in: ACTIVE_MAINTENANCE }),
        }).session(session))
      ) {
        throw new ApiError(
          409,
          'MAINTENANCE_OPEN',
          `Unit ${unit.assetCode} has an open maintenance record. Complete it to return the unit to service.`,
        );
      }

      if (status !== 'available') {
        const affected = await activeReservationsFor({ unitIds: [unit._id] }, { session, now });
        if (affected.length > 0) {
          throw blockedByReservations(
            'UNIT_HAS_RESERVATIONS',
            `Unit ${unit.assetCode} is allocated to upcoming reservations. Resolve them first.`,
            affected,
          );
        }
      }

      // Conditional update: fails if another request changed the status meanwhile.
      const doc = await EquipmentUnit.findOneAndUpdate(
        { _id: unit._id, status: unit.status },
        {
          $set: { status, statusChangedAt: now, ...(status === 'retired' && { retiredAt: now }) },
          $inc: { __v: 1, allocationRevision: 1 },
        },
        { session, returnDocument: 'after' },
      );
      if (!doc) {
        throw new ApiError(
          409,
          'CONFLICT',
          'The unit was changed by someone else. Reload and try again.',
        );
      }
      return doc;
    });
    await recountUnits(updated.equipment);
    if (status === 'available') {
      await signalInventoryAvailable([updated.equipment], { reason: 'unit_returned_to_service' });
    }
    return updated;
  },
};
