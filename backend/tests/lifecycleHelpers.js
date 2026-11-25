import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { expectStatus } from './inventoryHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;

export const key = () => randomUUID();
export const idem = (k = key()) => ({ 'Idempotency-Key': k });

/**
 * Books and confirms a reservation for `units` units of fresh equipment.
 * Returns { stock, reservation } (vendor view after confirmation).
 */
export async function confirmedRental(
  vendor,
  customer,
  { units = 1, startAt = at(0), endAt = at(24), pricing } = {},
) {
  const stock = await stockedEquipment(vendor, {
    units,
    pricing: pricing ?? { dailyRate: 5000, hourlyRate: 800, securityDeposit: 20000 },
  });
  const booked = await expectStatus(
    book(
      customer,
      selection({ items: [{ equipment: stock.equipment.slug, quantity: units }], startAt, endAt }),
    ),
    201,
  );
  const id = (await Reservation.findOne({ reference: booked.body.reservation.reference }))._id;
  const confirmed = await expectStatus(vendor.post(`/vendor/reservations/${id}/confirm`, {}), 200);
  return { stock, reservation: confirmed.body.reservation, id: String(id) };
}

/**
 * Moves a booked period in the database (test-only time travel). Used to make
 * a rental start "now" or end in the past without waiting.
 */
export async function shiftPeriod(id, { startAt, endAt }) {
  await Reservation.updateOne(
    { _id: new mongoose.Types.ObjectId(String(id)) },
    { $set: { startAt, endAt, originalEndAt: endAt } },
  );
}

/** Start preparation, prepare every unit, mark ready. Returns the vendor view. */
export async function prepareAll(vendor, id) {
  let res = await expectStatus(
    vendor.post(`/vendor/reservations/${id}/preparation/start`, {}),
    200,
  );
  for (const allocation of res.body.reservation.allocations) {
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${allocation.unit.id}/prepare`, {
        accessoriesVerified: ['Battery', 'Charger'],
      }),
      200,
    );
  }
  res = await expectStatus(vendor.post(`/vendor/reservations/${id}/preparation/ready`, {}), 200);
  return res.body.reservation;
}

export function checkoutBody(reservation, extra = {}) {
  return {
    units: reservation.allocations.map((a) => ({
      unit: a.unit.id,
      conditionGrade: 'good',
      conditionNotes: 'Light wear on grip',
      accessories: ['Battery', 'Charger'],
    })),
    customerAcknowledged: true,
    ...extra,
  };
}

/**
 * A rental that is checked out now: period shifted to [now − 1 h, now + `hoursLeft` h),
 * prepared and handed over. Returns { stock, id, reservation }.
 */
export async function checkedOutRental(
  vendor,
  customer,
  { units = 1, hoursLeft = 4, checkout = {} } = {},
) {
  const booking = await confirmedRental(vendor, customer, { units });
  const now = Date.now();
  await shiftPeriod(booking.id, {
    startAt: new Date(now - HOUR),
    endAt: new Date(now + hoursLeft * HOUR),
  });
  const ready = await prepareAll(vendor, booking.id);
  const res = await expectStatus(
    vendor.post(
      `/vendor/reservations/${booking.id}/checkout`,
      checkoutBody(ready, checkout),
      idem(),
    ),
    200,
  );
  return { ...booking, reservation: res.body.reservation };
}

export function returnBody(unitIds, extra = {}) {
  return {
    units: unitIds.map((unit) => ({
      unit,
      returnedAccessories: ['Battery', 'Charger'],
      ...extra,
    })),
  };
}

export const unitIdsOf = (reservation) => reservation.allocations.map((a) => a.unit.id);

export async function financeOf(vendor, id) {
  return (await expectStatus(vendor.get(`/vendor/reservations/${id}/finance`), 200)).body;
}

export async function ledger(vendor, id, entry) {
  return vendor.post(`/vendor/reservations/${id}/ledger`, entry, idem());
}

/** Makes a checked-out rental `minutesLate` overdue (period moved into the past). */
export async function makeOverdue(id, minutesLate) {
  const endAt = new Date(Date.now() - minutesLate * MINUTE);
  await Reservation.updateOne(
    { _id: new mongoose.Types.ObjectId(String(id)) },
    { $set: { startAt: new Date(endAt.getTime() - 4 * HOUR), endAt, originalEndAt: endAt } },
  );
}

let cloneCounter = 0;
/**
 * Inserts another booking of the same units (e.g. the next customer's) by
 * copying a reservation; used to set up conflicts and affected reservations.
 */
export async function cloneBooking(sourceId, overrides) {
  const source = await Reservation.findById(sourceId).lean();
  const copy = { ...source };
  for (const field of ['_id', '__v', 'createdAt', 'updatedAt', 'idempotencyKey', 'requestHash']) {
    delete copy[field];
  }
  cloneCounter += 1;
  return Reservation.create({
    ...copy,
    reference: `RF-C${Date.now().toString(36).slice(-4).toUpperCase()}${cloneCounter}`,
    status: 'confirmed',
    statusHistory: [],
    checkout: {},
    extensions: [],
    attention: [],
    allocationHistory: [],
    allocations: undefined,
    ...overrides,
  });
}
