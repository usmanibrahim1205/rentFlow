/**
 * Phase 10A — the read-only integrity audit utility, run against isolated
 * seeded test data: clean data produces no inconsistencies, deliberately
 * corrupted copies are detected, and the audit writes nothing.
 */
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { runIntegrityAudit } from '../src/modules/integrity/integrityAudit.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  cloneBooking,
  confirmedRental,
  idem,
  returnBody,
  unitIdsOf,
} from './lifecycleHelpers.js';

let app;
let cleanup;
let vendor;
let customer;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  customer = await signedIn(app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

/** Completes a rental through the API: return, inspect, settle deposit, complete. */
async function completedRental() {
  const { id, reservation } = await checkedOutRental(vendor, customer, {
    units: 2,
    checkout: { deposit: { amount: 40000, method: 'cash' } },
  });
  const unitIds = unitIdsOf(reservation);
  await expectStatus(
    vendor.post(`/vendor/reservations/${id}/returns`, returnBody(unitIds), idem()),
    200,
  );
  for (const unit of unitIds) {
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unit}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
      }),
      201,
    );
  }
  await expectStatus(
    vendor.post(
      `/vendor/reservations/${id}/ledger`,
      { type: 'deposit_refund', amount: 40000, method: 'cash' },
      idem(),
    ),
    201,
  );
  await expectStatus(
    vendor.post(`/vendor/reservations/${id}/complete`, {
      note: 'Customer will pay later',
      acknowledgeOutstanding: true,
    }),
    200,
  );
  return id;
}

async function snapshot() {
  const db = mongoose.connection.db;
  const out = {};
  for (const { name } of await db.listCollections().toArray()) {
    out[name] = JSON.stringify(await db.collection(name).find({}).sort({ _id: 1 }).toArray());
  }
  return out;
}

describe('integrity audit', () => {
  it('finds no inconsistencies in data produced by the real workflows', async () => {
    await completedRental();
    await checkedOutRental(vendor, customer);
    await confirmedRental(vendor, customer);
    const report = await runIntegrityAudit();
    expect(report.summary.inconsistency, JSON.stringify(report.findings)).toBe(0);
    expect(report.scanned.reservations).toBeGreaterThanOrEqual(3);
  });

  it('is read-only: the database is byte-for-byte identical afterwards', async () => {
    const before = await snapshot();
    await runIntegrityAudit();
    expect(await snapshot()).toEqual(before);
  });

  it('reports only identifiers, never personal data', async () => {
    const report = await runIntegrityAudit();
    const text = JSON.stringify(report);
    expect(text).not.toMatch(/@example\.test|Test customer|Raw Booking/i);
  });

  it('detects double booking, custody conflicts and broken settlement in corrupted copies', async () => {
    // Double booking: a copy of a confirmed booking holding the same unit and period.
    const booked = await confirmedRental(vendor, customer);
    await cloneBooking(booked.id, {});

    // Custody: a rental claims a unit that the unit record says is on the shelf.
    const out = await checkedOutRental(vendor, customer);
    const [outUnit] = unitIdsOf(out.reservation);
    await EquipmentUnit.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(outUnit) },
      { $set: { physicalState: 'in_stock', custodyReservation: null } },
    );

    // Settlement: a completed rental with a deposit still held.
    const completedId = await completedRental();
    await LedgerEntry.collection.insertOne({
      reservation: new mongoose.Types.ObjectId(completedId),
      type: 'deposit_collected',
      amount: 500,
      idempotencyKey: 'corruption-test',
      actorType: 'vendor',
      createdAt: new Date(),
    });

    // Terminal state: a cancelled booking whose allocation says the unit is out.
    const cancelled = await confirmedRental(vendor, customer);
    await Reservation.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(cancelled.id) },
      { $set: { status: 'cancelled', 'allocations.0.state': 'checked_out' } },
    );

    const report = await runIntegrityAudit();
    const checks = new Set(report.findings.map((f) => f.check));
    for (const expected of [
      'overlapping_allocation',
      'custody_mismatch',
      'completed_with_deposit_held',
      'ledger_after_completion',
      'closed_before_checkout_with_custody',
    ]) {
      expect(checks.has(expected), `${expected} in ${[...checks].join(', ')}`).toBe(true);
    }
    expect(report.summary.inconsistency).toBeGreaterThanOrEqual(5);
  });
});
