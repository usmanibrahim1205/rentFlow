import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { expect } from 'vitest';
import { blockingFilter } from '../src/modules/reservations/availability.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { expectStatus, makeCategory, makeEquipment, makeUnit } from './inventoryHelpers.js';

const HOUR = 60 * 60 * 1000;
// A fixed base two days ahead, on the hour, so every test period is in the future.
const BASE = Math.ceil(Date.now() / HOUR) * HOUR + 48 * HOUR;

/** A future instant `hours` after the shared base. */
export const at = (hours) => new Date(BASE + hours * HOUR);
export const iso = (date) => date.toISOString();

/** Equipment with `units` in-service units, in its own category. */
export async function stockedEquipment(vendor, { units = 1, pricing, name } = {}) {
  const category = await makeCategory(vendor);
  const equipment = await makeEquipment(vendor, category.id, {
    ...(name && { name }),
    pricing: pricing ?? { dailyRate: 5000, hourlyRate: 800, securityDeposit: 20000 },
  });
  const unitDocs = [];
  for (let i = 0; i < units; i += 1) unitDocs.push(await makeUnit(vendor, equipment.id));
  return { category, equipment, units: unitDocs };
}

export function selection({ items = [], packages = [], startAt = at(0), endAt = at(24) }) {
  return { startAt: iso(startAt), endAt: iso(endAt), items, packages };
}

export async function quote(api, body) {
  return api.post('/catalog/quotes', body);
}

/** Quotes, then submits with a fresh idempotency key. Returns the submit response. */
export async function book(customer, body, { key = randomUUID(), notes } = {}) {
  const quoted = await expectStatus(quote(customer, body), 200);
  return customer.post(
    '/customer/reservations',
    {
      ...body,
      quoteVersion: quoted.body.quote.quoteVersion,
      ...(notes !== undefined && { customerNotes: notes }),
    },
    { 'Idempotency-Key': key },
  );
}

const ZERO_LINE = {
  dailyRate: 0,
  hourlyRate: null,
  securityDeposit: 0,
  billableHours: 1,
  days: 0,
  hours: 0,
  unitCharge: 0,
  rentalCharge: 0,
  deposit: 0,
};

/** Inserts a reservation directly (for interval edge cases and past periods). */
export async function insertReservation({
  units,
  equipment,
  startAt,
  endAt,
  status = 'confirmed',
  holdExpiresAt = null,
  customer = new mongoose.Types.ObjectId(),
}) {
  const unitIds = units.map((u) => new mongoose.Types.ObjectId(String(u.id ?? u)));
  return Reservation.create({
    reference: `RF-T${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`,
    customer,
    customerSnapshot: { fullName: 'Raw Booking', email: 'raw@example.test' },
    startAt,
    endAt,
    status,
    items: [
      {
        equipment: new mongoose.Types.ObjectId(String(equipment.id ?? equipment)),
        equipmentName: 'Raw',
        equipmentSlug: 'raw',
        quantity: unitIds.length,
        units: unitIds,
        unitAssetCodes: [],
        pricing: ZERO_LINE,
      },
    ],
    allocatedUnits: unitIds,
    pricing: { billableHours: 1, rentalSubtotal: 0, depositTotal: 0, totalPayable: 0 },
    holdExpiresAt,
  });
}

/**
 * The core safety invariant: no unit is held by two blocking reservations
 * whose periods overlap.
 */
export async function expectNoDoubleBooking() {
  const now = new Date();
  const blocking = await Reservation.find(blockingFilter(now)).lean();
  const byUnit = new Map();
  for (const reservation of blocking) {
    for (const unit of reservation.allocatedUnits) {
      const list = byUnit.get(String(unit)) ?? [];
      for (const other of list) {
        const overlaps = other.startAt < reservation.endAt && other.endAt > reservation.startAt;
        expect(
          overlaps,
          `unit ${unit} double-booked by ${other.reference} and ${reservation.reference}`,
        ).toBe(false);
      }
      list.push(reservation);
      byUnit.set(String(unit), list);
    }
  }
  return blocking.length;
}
