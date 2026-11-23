import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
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
  const counts = { available: 0, maintenance: 0, retired: 0 };
  for (const row of rows) counts[row._id] = row.count;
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

  async changeStatus(id, { status }) {
    const unit = await findOrThrow(id);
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

    const now = new Date();
    // Conditional update: fails if another request changed the status meanwhile.
    const updated = await EquipmentUnit.findOneAndUpdate(
      { _id: unit._id, status: unit.status },
      {
        $set: { status, statusChangedAt: now, ...(status === 'retired' && { retiredAt: now }) },
        $inc: { __v: 1 },
      },
      { returnDocument: 'after' },
    );
    if (!updated) {
      throw new ApiError(
        409,
        'CONFLICT',
        'The unit was changed by someone else. Reload and try again.',
      );
    }
    await recountUnits(updated.equipment);
    return updated;
  },
};
