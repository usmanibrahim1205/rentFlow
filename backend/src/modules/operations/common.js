import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { LedgerEntry } from './ledger.model.js';
import { summarizeLedger } from './lifecycle.js';
import { getOperationalSettings, policySnapshot } from './settings.model.js';

export const toId = (value) => new mongoose.Types.ObjectId(String(value));
export const isObjectId = (value) => mongoose.isValidObjectId(value);
const byIdString = (a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

/** A synthetic write conflict: makes runTransaction retry with a fresh snapshot. */
export function writeConflict(message = 'Concurrent change') {
  const error = new Error(message);
  error.code = 112;
  return error;
}

/** Loads a reservation inside the transaction (vendor access: any reservation). */
export async function loadReservation(filter, session) {
  const doc = await Reservation.findOne(filter).session(session);
  if (!doc) throw ApiError.notFound('Reservation not found');
  return doc;
}

/**
 * Saves a reservation modified inside a transaction. `increment()` guarantees
 * the document is written even when nothing else changed, so two
 * transactions working on the same reservation always conflict and one
 * retries on fresh data (snapshot isolation + write conflict).
 */
export async function persist(doc, session) {
  doc.increment();
  try {
    await doc.save({ session });
  } catch (error) {
    if (error?.name === 'VersionError') throw writeConflict('Reservation changed');
    throw error;
  }
  return doc;
}

/** Touches units in a fixed order so concurrent transactions on them serialise. */
export async function bumpUnits(unitIds, session) {
  if (unitIds.length === 0) return;
  await EquipmentUnit.updateMany(
    { _id: op({ $in: [...unitIds].map(toId).sort(byIdString) }) },
    { $inc: { allocationRevision: 1 } },
    { session },
  );
}

/** The allocation of `unitId` within the reservation, or 404. */
export function allocationForUnit(doc, unitId) {
  const allocation = (doc.allocations ?? []).find((a) => String(a.unit) === String(unitId));
  if (!allocation) throw ApiError.notFound('That unit is not part of this reservation');
  return allocation;
}

/** Snapshot the operational policy onto legacy reservations that have none. */
export async function ensurePolicy(doc, session, now) {
  if (!doc.policy?.lateFee) {
    doc.policy = policySnapshot(await getOperationalSettings(session), now);
  }
  return doc.policy;
}

export async function ledgerFor(reservationId, session) {
  return LedgerEntry.find({ reservation: reservationId })
    .sort({ createdAt: 1, _id: 1 })
    .session(session ?? null)
    .lean();
}

export async function financialSummary(doc, session) {
  return summarizeLedger(await ledgerFor(doc._id, session), doc);
}

/**
 * Appends one ledger entry inside the transaction. The (reservation,
 * idempotencyKey) unique index makes a duplicate posting fail instead of
 * double-charging; system postings use deterministic keys
 * (e.g. `late_fee:<allocation>`).
 */
export async function postEntry(session, doc, entry) {
  const [created] = await LedgerEntry.create(
    [
      {
        reservation: doc._id,
        method: null,
        reference: '',
        reason: '',
        ...entry,
      },
    ],
    { session },
  );
  doc.financeRevision = (doc.financeRevision ?? 0) + 1;
  return created;
}

export const unitProblem = (unit) => {
  if (!unit) return 'no longer exists';
  if (unit.status !== 'available')
    return `is ${unit.status === 'retired' ? 'retired' : 'in maintenance'}`;
  if (unit.physicalState === 'lost') return 'is recorded as lost';
  if (unit.physicalState === 'checked_out') return 'is still out with a customer';
  if (unit.physicalState === 'awaiting_inspection') return 'is awaiting inspection';
  return null;
};

/** Refuses card-number-like references: card data is never stored. */
export function assertNoCardData(value, path = 'reference') {
  if (/\d(?:[ -]?\d){12,18}/.test(value ?? '')) {
    throw ApiError.validation([
      { location: 'body', path, message: 'Do not enter card numbers. Use a receipt number.' },
    ]);
  }
}
