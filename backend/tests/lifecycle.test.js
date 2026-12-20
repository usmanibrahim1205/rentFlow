import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { client, createInventoryApp, expectStatus, PNG, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  checkoutBody,
  cloneBooking,
  confirmedRental,
  financeOf,
  HOUR,
  idem,
  key,
  ledger,
  makeOverdue,
  MINUTE,
  prepareAll,
  returnBody,
  shiftPeriod,
  unitIdsOf,
} from './lifecycleHelpers.js';
import { at } from './reservationHelpers.js';

let app;
let cleanup;
let vendor;
let customer;
let otherCustomer;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  customer = await signedIn(app, 'customer');
  otherCustomer = await signedIn(app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const unitDoc = (unitId) => EquipmentUnit.findById(unitId).lean();
const entriesOf = (id) => LedgerEntry.find({ reservation: id }).lean();

function collectKeys(value, keys = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => collectKeys(v, keys));
  else if (value && typeof value === 'object') {
    for (const [k, inner] of Object.entries(value)) {
      keys.add(k);
      collectKeys(inner, keys);
    }
  }
  return keys;
}

describe('full rental lifecycle', () => {
  it('runs confirm → prepare → checkout → return → inspect → settle → complete', async () => {
    const { id, reservation: confirmed } = await confirmedRental(vendor, customer, { units: 2 });
    // Policy snapshotted at confirmation (defaults: 60 min turnaround, 30 min grace, Rs 100/h).
    const stored = await Reservation.findById(id).lean();
    expect(stored.policy).toMatchObject({
      turnaroundMinutes: 60,
      lateFee: { graceMinutes: 30, hourlyFeePerUnit: 100 },
    });
    expect(confirmed.allowedActions.startPreparation).toBe(true);
    expect(confirmed.allocations).toHaveLength(2);

    await shiftPeriod(id, {
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + 4 * HOUR),
    });
    const ready = await prepareAll(vendor, id);
    expect(ready.status).toBe('ready_for_pickup');
    expect(ready.allocations.every((a) => a.state === 'prepared')).toBe(true);

    const checkout = await expectStatus(
      vendor.post(
        `/vendor/reservations/${id}/checkout`,
        checkoutBody(ready, {
          payment: { amount: 10000, method: 'cash', reference: 'R-1001' },
          deposit: { amount: 40000, method: 'bank_transfer', reference: 'TRX-55' },
        }),
        idem(),
      ),
      200,
    );
    const active = checkout.body.reservation;
    expect(active.status).toBe('active');
    expect(active.checkout.customerAcknowledged).toBe(true);
    expect(active.allocations.every((a) => a.state === 'checked_out')).toBe(true);
    for (const unitId of unitIdsOf(active)) {
      const unit = await unitDoc(unitId);
      expect(unit.physicalState).toBe('checked_out');
      expect(String(unit.custodyReservation)).toBe(id);
    }

    let finance = await financeOf(vendor, id);
    expect(finance.summary).toMatchObject({
      charges: 10000,
      paid: 10000,
      balance: 0,
      depositRequired: 40000,
      depositHeld: 40000,
      depositCollected: 40000, // deposits are held separately, never charges
    });

    // Customer sees lifecycle progress but no unit ids or asset codes.
    const mine = await expectStatus(
      customer.get(`/customer/reservations/${active.reference}`),
      200,
    );
    expect(mine.body.reservation.status).toBe('active');
    expect(mine.body.reservation.lifecycle.lines[0]).toMatchObject({
      withCustomer: 2,
      returned: 0,
    });
    const keys = collectKeys(mine.body);
    for (const forbidden of ['assetCode', 'units', 'vendorNotes', 'allocations', 'actor']) {
      expect(keys.has(forbidden), forbidden).toBe(false);
    }

    const returned = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody(unitIdsOf(active)), idem()),
      200,
    );
    expect(returned.body.reservation.status).toBe('awaiting_inspection');
    expect(returned.body.reservation.allocations.every((a) => a.lateFee.amount === 0)).toBe(true);
    for (const unitId of unitIdsOf(active)) {
      expect((await unitDoc(unitId)).physicalState).toBe('awaiting_inspection');
    }

    for (const unitId of unitIdsOf(active)) {
      await expectStatus(
        vendor.post(`/vendor/reservations/${id}/units/${unitId}/inspection`, {
          result: 'pass',
          conditionGrade: 'good',
          checklist: [{ item: 'Sensor clean', passed: true }],
          notes: 'Internal: all fine',
        }),
        201,
      );
      const unit = await unitDoc(unitId);
      expect(unit).toMatchObject({
        physicalState: 'in_stock',
        custodyReservation: null,
        status: 'available',
      });
    }

    // The deposit must be returned before completion.
    const blocked = await expectStatus(vendor.post(`/vendor/reservations/${id}/complete`, {}), 409);
    expect(blocked.body.error.code).toBe('DEPOSIT_UNSETTLED');
    await expectStatus(
      ledger(vendor, id, { type: 'deposit_refund', amount: 40000, method: 'bank_transfer' }),
      201,
    );

    const done = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/complete`, { note: 'All good' }),
      200,
    );
    expect(done.body.reservation.status).toBe('completed');
    expect(done.body.reservation.completion.financialStatus).toBe('settled');
    finance = await financeOf(vendor, id);
    expect(finance.summary).toMatchObject({ balance: 0, depositHeld: 0 });

    // Completed rentals cannot be reopened or changed.
    expect((await vendor.post(`/vendor/reservations/${id}/complete`, {})).body.error.code).toBe(
      'ALREADY_COMPLETED',
    );
    // A completed rental stays payable, but only up to what is owed (nothing here).
    const late = await ledger(vendor, id, { type: 'rental_payment', amount: 1, method: 'cash' });
    expect(late.status).toBe(422);
    const charge = await ledger(vendor, id, { type: 'adjustment_charge', amount: 1, reason: 'x' });
    expect(charge.status).toBe(409);
    expect(charge.body.error.code).toBe('FINANCE_CLOSED');
    const history = (await Reservation.findById(id).lean()).statusHistory.map((h) => h.to);
    expect(history.slice(-6)).toEqual([
      'confirmed',
      'preparing',
      'ready_for_pickup',
      'active',
      'awaiting_inspection',
      'completed',
    ]);
  });
});

describe('preparation and checkout guards', () => {
  it('requires every unit prepared and in service before ready, and before checkout', async () => {
    const { id, reservation } = await confirmedRental(vendor, customer, { units: 2 });
    expect((await vendor.post(`/vendor/reservations/${id}/preparation/ready`, {})).status).toBe(
      409,
    );
    await expectStatus(vendor.post(`/vendor/reservations/${id}/preparation/start`, {}), 200);
    const [first] = reservation.allocations;
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${first.unit.id}/prepare`, {}),
      200,
    );
    const incomplete = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/preparation/ready`, {}),
      409,
    );
    expect(incomplete.body.error.code).toBe('PREPARATION_INCOMPLETE');
    // Checking out before ready is refused.
    const early = await vendor.post(
      `/vendor/reservations/${id}/checkout`,
      checkoutBody(reservation),
      idem(),
    );
    expect(early.status).toBe(409);
  });

  it('refuses checkout long before the start, without acknowledgement, or for a subset of units', async () => {
    const { id } = await confirmedRental(vendor, customer, { units: 2 });
    const ready = await prepareAll(vendor, id);
    const tooEarly = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/checkout`, checkoutBody(ready), idem()),
      409,
    );
    expect(tooEarly.body.error.code).toBe('TOO_EARLY_FOR_PICKUP');

    await shiftPeriod(id, {
      startAt: new Date(Date.now() + 30 * MINUTE),
      endAt: new Date(Date.now() + 5 * HOUR),
    });
    const noAck = await vendor.post(
      `/vendor/reservations/${id}/checkout`,
      { ...checkoutBody(ready), customerAcknowledged: false },
      idem(),
    );
    // Neither an in-person confirmation nor a current digital acknowledgement.
    expect(noAck.status).toBe(409);
    expect(noAck.body.error.code).toBe('ACKNOWLEDGEMENT_REQUIRED');
    // Listed units are the ones with discrepancies (the rest are prefilled); a unit that
    // is not part of this booking is refused and nothing is checked out.
    const foreign = checkoutBody(ready);
    foreign.units = [{ ...foreign.units[0], unit: '0123456789abcdef01234567' }];
    const refused = await vendor.post(`/vendor/reservations/${id}/checkout`, foreign, idem());
    expect([404, 422]).toContain(refused.status);
    expect((await Reservation.findById(id).lean()).status).toBe('ready_for_pickup');
    const noKey = await vendor.post(`/vendor/reservations/${id}/checkout`, checkoutBody(ready));
    expect(noKey.status).toBe(422);
    // Never trusts client-supplied timestamps or states.
    const extra = await vendor.post(
      `/vendor/reservations/${id}/checkout`,
      { ...checkoutBody(ready), checkedOutAt: new Date().toISOString() },
      idem(),
    );
    expect(extra.status).toBe(422);

    // Early pickup (within 2 hours) is fine; the replay returns the same result.
    const k = key();
    const first = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/checkout`, checkoutBody(ready), idem(k)),
      200,
    );
    const replay = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/checkout`, checkoutBody(ready), idem(k)),
      200,
    );
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.reservation.checkout.at).toBe(first.body.reservation.checkout.at);
    expect((await entriesOf(id)).filter((e) => e.type === 'rental_charge')).toHaveLength(1);
  });

  it('will not prepare a unit that is not on the shelf', async () => {
    const { id, reservation } = await confirmedRental(vendor, customer);
    await expectStatus(vendor.post(`/vendor/reservations/${id}/preparation/start`, {}), 200);
    const unitId = reservation.allocations[0].unit.id;
    await EquipmentUnit.updateOne(
      { _id: unitId },
      { $set: { physicalState: 'awaiting_inspection' } },
    );
    const res = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unitId}/prepare`, {}),
      409,
    );
    expect(res.body.error.code).toBe('UNIT_NOT_READY');
    await EquipmentUnit.updateOne({ _id: unitId }, { $set: { physicalState: 'in_stock' } });
  });

  it('refuses payments above the balance and deposits above the requirement at checkout', async () => {
    const { id } = await confirmedRental(vendor, customer);
    await shiftPeriod(id, {
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + 3 * HOUR),
    });
    const ready = await prepareAll(vendor, id);
    const over = await vendor.post(
      `/vendor/reservations/${id}/checkout`,
      checkoutBody(ready, { payment: { amount: 999999, method: 'cash' } }),
      idem(),
    );
    expect(over.status).toBe(422);
    // Nothing was written by the failed attempt (atomic).
    expect(await entriesOf(id)).toHaveLength(0);
    expect((await unitDoc(ready.allocations[0].unit.id)).physicalState).toBe('in_stock');
    const deposit = await vendor.post(
      `/vendor/reservations/${id}/checkout`,
      checkoutBody(ready, { deposit: { amount: 20001, method: 'cash' } }),
      idem(),
    );
    expect(deposit.status).toBe(422);
  });
});

describe('returns, partial returns and late fees', () => {
  it('records a partial return, then the rest; derives status and missing accessories', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer, { units: 2 });
    const [a, b] = unitIdsOf(reservation);
    const first = await expectStatus(
      vendor.post(
        `/vendor/reservations/${id}/returns`,
        {
          units: [
            { unit: a, returnedAccessories: ['Battery'], customerReportedIssues: 'Lens cap lost' },
          ],
        },
        idem(),
      ),
      200,
    );
    const view = first.body.reservation;
    expect(view.status).toBe('partially_returned');
    const returned = view.allocations.find((x) => x.unit.id === a);
    expect(returned.missingAccessories).toEqual(['Charger']); // derived by the server
    expect(returned.returnedAt).toBeTruthy();
    // The returned unit no longer holds the schedule; the outstanding one does.
    const stored = await Reservation.findById(id).lean();
    expect(stored.allocatedUnits.map(String)).toEqual([b]);

    const customerView = await expectStatus(
      customer.get(`/customer/reservations/${view.reference}`),
      200,
    );
    expect(customerView.body.reservation.lifecycle.lines[0]).toMatchObject({
      withCustomer: 1,
      returned: 1,
    });
    expect(customerView.body.reservation.canExtend).toBe(true);

    const rest = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody([b]), idem()),
      200,
    );
    expect(rest.body.reservation.status).toBe('awaiting_inspection');
  });

  it('is idempotent and never records a unit returned twice', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    const k = key();
    const body = returnBody(unitIdsOf(reservation));
    await expectStatus(vendor.post(`/vendor/reservations/${id}/returns`, body, idem(k)), 200);
    const replay = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, body, idem(k)),
      200,
    );
    expect(replay.body.replayed).toBe(true);
    const again = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, body, idem()),
      409,
    );
    expect(['ALREADY_RETURNED', 'INVALID_STATUS_TRANSITION']).toContain(again.body.error.code);
  });

  it('charges Rs 100 per started hour per unit after a 30-minute grace period', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer, { units: 2 });
    // 100 minutes late − 30 min grace = 70 billable minutes → 2 started hours → Rs 200 per unit.
    await makeOverdue(id, 100);

    const before = await financeOf(vendor, id);
    expect(before.lateFees.finalized).toBe(0);
    expect(before.lateFees.estimated).toBe(400); // estimate shown separately
    const status = await expectStatus(vendor.get(`/vendor/reservations/${id}`), 200);
    expect(status.body.reservation.status).toBe('overdue'); // derived on read, no sweep needed

    const res = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody(unitIdsOf(reservation)), idem()),
      200,
    );
    for (const allocation of res.body.reservation.allocations) {
      expect(allocation.lateFee).toMatchObject({ billableHours: 2, amount: 200 });
      expect(allocation.lateFee.overdueMinutes).toBeGreaterThanOrEqual(100);
    }
    const fees = (await entriesOf(id)).filter((e) => e.type === 'late_fee');
    expect(fees.map((e) => e.amount)).toEqual([200, 200]);
    expect(fees[0].calculation).toMatchObject({
      graceMinutes: 30,
      hourlyFeePerUnit: 100,
      billableHours: 2,
      method: 'deductible_grace_hourly_v2',
    });
    const after = await financeOf(vendor, id);
    expect(after.lateFees).toMatchObject({ finalized: 400, estimated: 0 });

    const charges = await expectStatus(
      customer.get(`/customer/reservations/${res.body.reservation.reference}/charges`),
      200,
    );
    expect(charges.body.summary.charges.lateFees).toBe(400);
    expect(charges.body.entries.find((e) => e.type === 'late_fee').calculation.billableHours).toBe(
      2,
    );
    // Asset codes are staff-only, including inside system-written ledger reasons.
    for (const allocation of res.body.reservation.allocations) {
      expect(JSON.stringify(charges.body)).not.toContain(allocation.unit.assetCode);
    }
  });

  it('charges nothing within the grace period', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    await makeOverdue(id, 20);
    const res = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody(unitIdsOf(reservation)), idem()),
      200,
    );
    expect(res.body.reservation.allocations[0].lateFee.amount).toBe(0);
    expect((await entriesOf(id)).filter((e) => e.type === 'late_fee')).toHaveLength(0);
  });

  it('uses the policy snapshot, not later settings changes', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    const current = (await expectStatus(vendor.get('/vendor/settings/operations'), 200)).body
      .settings;
    await expectStatus(
      vendor.put('/vendor/settings/operations', {
        version: current.version,
        turnaroundMinutes: current.turnaroundMinutes,
        lateFee: { graceMinutes: 0, hourlyFeePerUnit: 999 },
      }),
      200,
    );
    await makeOverdue(id, 100);
    const res = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody(unitIdsOf(reservation)), idem()),
      200,
    );
    expect(res.body.reservation.allocations[0].lateFee.amount).toBe(200);
    const restored = (await expectStatus(vendor.get('/vendor/settings/operations'), 200)).body
      .settings;
    await expectStatus(
      vendor.put('/vendor/settings/operations', {
        version: restored.version,
        turnaroundMinutes: 60,
        lateFee: { graceMinutes: 30, hourlyFeePerUnit: 100 },
      }),
      200,
    );
  });
});

describe('inspection, damage charges and settlement', () => {
  async function returnedRental(units = 1) {
    const rental = await checkedOutRental(vendor, customer, {
      units,
      checkout: {
        deposit: { amount: 20000 * units, method: 'cash' },
        payment: { amount: 5000 * units, method: 'cash' },
      },
    });
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${rental.id}/returns`,
        {
          units: unitIdsOf(rental.reservation).map((unit) => ({
            unit,
            returnedAccessories: ['Battery'],
          })),
        },
        idem(),
      ),
      200,
    );
    return rental;
  }

  it('fails a unit into maintenance and flags upcoming reservations of it', async () => {
    const rental = await returnedRental();
    const unitId = unitIdsOf(rental.reservation)[0];
    // Another customer has the same unit booked later.
    const upcoming = await cloneBooking(rental.id, {
      startAt: at(100),
      endAt: at(120),
      allocatedUnits: [unitId],
    });

    const res = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/units/${unitId}/inspection`, {
        result: 'fail',
        conditionGrade: 'poor',
        damageDescription: 'Cracked LCD',
        faultDescription: 'LCD does not turn on',
        notes: 'Internal: likely dropped',
        recommendedAction: 'repair',
      }),
      201,
    );
    expect(res.body.inspection.result).toBe('fail');
    expect(res.body.inspection.maintenance).toBeTruthy();
    expect(res.body.affectedReservations.map((r) => r.reference)).toContain(upcoming.reference);
    const unit = await unitDoc(unitId);
    expect(unit).toMatchObject({
      status: 'maintenance',
      physicalState: 'in_stock',
      custodyReservation: null,
    });
    const flagged = await Reservation.findById(upcoming._id).lean();
    expect(flagged.attention).toHaveLength(1);
    expect(flagged.attention[0]).toMatchObject({ type: 'unit_unavailable', resolvedAt: null });
    expect(flagged.status).toBe('confirmed'); // never silently cancelled

    // A second inspection of the same unit is refused.
    const again = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/units/${unitId}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
      }),
      409,
    );
    expect(again.body.error.code).toBe('ALREADY_INSPECTED');

    // The Phase 3 status endpoint cannot bypass the open maintenance record.
    const bypass = await expectStatus(
      vendor.post(`/vendor/units/${unitId}/status`, { status: 'available' }),
      409,
    );
    expect(bypass.body.error.code).toBe('MAINTENANCE_OPEN');

    // Completion is blocked until the vendor decides on the damage charge.
    const pending = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/complete`, {}),
      409,
    );
    expect(pending.body.error.code).toBe('CHARGE_DECISION_PENDING');

    const inspectionId = res.body.inspection.id;
    const noReason = await vendor.post(
      `/vendor/reservations/${rental.id}/inspections/${inspectionId}/charges`,
      { decision: 'charged', damageAmount: 8000 },
    );
    expect(noReason.status).toBe(422);
    await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/inspections/${inspectionId}/charges`, {
        decision: 'charged',
        damageAmount: 8000,
        missingAccessoryAmount: 1500,
        reason: 'Cracked LCD and missing charger',
      }),
      200,
    );
    const twice = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/inspections/${inspectionId}/charges`, {
        decision: 'waived',
        reason: 'Changed my mind',
      }),
      409,
    );
    expect(twice.body.error.code).toBe('ALREADY_DECIDED');

    let finance = await financeOf(vendor, rental.id);
    expect(finance.summary).toMatchObject({ balance: 9500, depositHeld: 20000 });
    // Deduct the owed amount from the deposit, refund the rest, complete.
    await expectStatus(ledger(vendor, rental.id, { type: 'deposit_deduction', amount: 9500 }), 201);
    const tooMuch = await ledger(vendor, rental.id, {
      type: 'deposit_refund',
      amount: 20000,
      method: 'cash',
    });
    expect(tooMuch.status).toBe(422);
    await expectStatus(
      ledger(vendor, rental.id, { type: 'deposit_refund', amount: 10500, method: 'cash' }),
      201,
    );
    finance = await financeOf(vendor, rental.id);
    expect(finance.summary).toMatchObject({ balance: 0, depositHeld: 0, charges: 5000 + 9500 });
    expect(finance.summary).not.toHaveProperty('revenue'); // Phase 10D: charges are not revenue
    await expectStatus(vendor.post(`/vendor/reservations/${rental.id}/complete`, {}), 200);

    // The customer sees the damage charge, but not the internal notes.
    const charges = await expectStatus(
      customer.get(`/customer/reservations/${rental.reservation.reference}/charges`),
      200,
    );
    expect(charges.body.summary.charges).toMatchObject({ damage: 8000, missingAccessories: 1500 });
    expect(JSON.stringify(charges.body)).not.toContain('likely dropped');
  });

  it('only charges for what the inspection found', async () => {
    const rental = await returnedRental();
    const unitId = unitIdsOf(rental.reservation)[0];
    const res = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/units/${unitId}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
      }),
      201,
    );
    // Missing charger was recorded at return, so a missing-accessory charge is allowed; damage is not.
    const damage = await vendor.post(
      `/vendor/reservations/${rental.id}/inspections/${res.body.inspection.id}/charges`,
      { decision: 'charged', damageAmount: 100, reason: 'Scratches' },
    );
    expect(damage.status).toBe(422);
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${rental.id}/inspections/${res.body.inspection.id}/charges`,
        {
          decision: 'waived',
          reason: 'Customer returned the charger the next day',
        },
      ),
      200,
    );
  });

  it('refuses completion while units are uninspected, a refund is due, or a balance is unpaid', async () => {
    const rental = await returnedRental(2);
    const [a, b] = unitIdsOf(rental.reservation);
    await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/units/${a}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
      }),
      201,
    );
    const pending = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/complete`, {}),
      409,
    );
    expect(pending.body.error.code).toBe('INSPECTION_PENDING');
    const inspected = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/units/${b}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
      }),
      201,
    );
    const finance = await financeOf(vendor, rental.id);
    for (const inspection of finance.inspections.filter((i) => i.needsChargeDecision)) {
      await expectStatus(
        vendor.post(`/vendor/reservations/${rental.id}/inspections/${inspection.id}/charges`, {
          decision: 'waived',
          reason: 'Accessories found in the bag',
        }),
        200,
      );
    }
    expect(inspected.body.reservation.status).toBe('awaiting_inspection');
    await expectStatus(
      ledger(vendor, rental.id, { type: 'deposit_refund', amount: 40000, method: 'cash' }),
      201,
    );
    // A credit makes the customer overpaid → refund first.
    await expectStatus(
      ledger(vendor, rental.id, {
        type: 'adjustment_credit',
        amount: 1000,
        reason: 'Goodwill discount',
      }),
      201,
    );
    const refundDue = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/complete`, {}),
      409,
    );
    expect(refundDue.body.error.code).toBe('REFUND_DUE');
    await expectStatus(
      ledger(vendor, rental.id, { type: 'refund', amount: 1000, method: 'cash' }),
      201,
    );
    // An extra charge leaves a balance: needs an explicit acknowledgement.
    await expectStatus(
      ledger(vendor, rental.id, { type: 'adjustment_charge', amount: 700, reason: 'Cleaning fee' }),
      201,
    );
    const unpaid = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/complete`, {}),
      409,
    );
    expect(unpaid.body.error.code).toBe('BALANCE_OUTSTANDING');
    const done = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/complete`, {
        acknowledgeOutstanding: true,
        note: 'Customer will pay the cleaning fee next visit',
      }),
      200,
    );
    expect(done.body.reservation.completion.financialStatus).toBe('outstanding');
  });
});

describe('financial ledger rules', () => {
  it('validates manual entries and stays append-only', async () => {
    const { id } = await checkedOutRental(vendor, customer);
    const over = await expectStatus(
      ledger(vendor, id, { type: 'rental_payment', amount: 5001, method: 'cash' }),
      422,
    );
    expect(over.body.error.code).toBe('VALIDATION_ERROR');
    const noMethod = await ledger(vendor, id, { type: 'rental_payment', amount: 100 });
    expect(noMethod.status).toBe(422);
    const card = await ledger(vendor, id, {
      type: 'rental_payment',
      amount: 100,
      method: 'card_terminal',
      reference: '4111 1111 1111 1111',
    });
    expect(card.status).toBe(422);
    const noReason = await ledger(vendor, id, { type: 'adjustment_charge', amount: 100 });
    expect(noReason.status).toBe(422);
    const clientTotals = await ledger(vendor, id, {
      type: 'rental_payment',
      amount: 100,
      method: 'cash',
      balance: 0,
    });
    expect(clientTotals.status).toBe(422);

    const k = key();
    const entry = { type: 'rental_payment', amount: 2000, method: 'cash', reference: 'R-77' };
    await expectStatus(vendor.post(`/vendor/reservations/${id}/ledger`, entry, idem(k)), 201);
    const replay = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/ledger`, entry, idem(k)),
      200,
    );
    expect(replay.body.replayed).toBe(true);
    const misuse = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/ledger`, { ...entry, amount: 1 }, idem(k)),
      409,
    );
    expect(misuse.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await entriesOf(id)).filter((e) => e.type === 'rental_payment')).toHaveLength(1);

    await expect(
      LedgerEntry.updateOne({ reservation: id }, { $set: { amount: 1 } }),
    ).rejects.toThrow(/append-only/);
    await expect(LedgerEntry.deleteMany({ reservation: id })).rejects.toThrow(/append-only/);
  });

  it('lets customers see their own charges only', async () => {
    const { reservation } = await checkedOutRental(vendor, customer);
    await expectStatus(
      otherCustomer.get(`/customer/reservations/${reservation.reference}/charges`),
      404,
    );
    await expectStatus(customer.get(`/vendor/reservations/${reservation.id}/finance`), 403);
    const mine = await expectStatus(
      customer.get(`/customer/reservations/${reservation.reference}/charges`),
      200,
    );
    expect(mine.body.summary.charges.rental).toBe(5000);
    const keys = collectKeys(mine.body);
    for (const forbidden of ['actor', 'idempotencyKey', 'allocation', 'inspection']) {
      expect(keys.has(forbidden), forbidden).toBe(false);
    }
  });

  it('records refunds of prepayments after cancellation', async () => {
    const { id } = await confirmedRental(vendor, customer);
    await expectStatus(
      ledger(vendor, id, { type: 'rental_payment', amount: 5000, method: 'cash' }),
      201,
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/cancel`, { reason: 'Customer called' }),
      200,
    );
    const payment = await ledger(vendor, id, { type: 'rental_payment', amount: 1, method: 'cash' });
    expect(payment.status).toBe(409);
    const tooMuch = await ledger(vendor, id, { type: 'refund', amount: 5001, method: 'cash' });
    expect(tooMuch.status).toBe(422);
    await expectStatus(ledger(vendor, id, { type: 'refund', amount: 5000, method: 'cash' }), 201);
    expect((await financeOf(vendor, id)).summary.expectedBalance).toBe(0);
  });
});

describe('extensions', () => {
  it('lets a customer extend an active rental, charging only the increment', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer, { hoursLeft: 4 });
    const endAt = new Date(new Date(reservation.endAt).getTime() + 2 * HOUR).toISOString();
    const quoted = await expectStatus(
      customer.post(`/customer/reservations/${reservation.reference}/extension-quote`, { endAt }),
      200,
    );
    const { quote } = quoted.body;
    // Period was 5 h (Rs 4000 hourly) → 7 h (Rs 5000, capped by the daily rate): +Rs 1000.
    expect(quote).toMatchObject({ additionalHours: 2, totalCharge: 1000, available: true });
    expect(JSON.stringify(quote)).not.toMatch(/unit"|assetCode/);

    // Batch B: the customer requests; the shop approves.
    const requestUrl = `/customer/reservations/${reservation.reference}/extension-requests`;
    const stale = await expectStatus(
      customer.post(requestUrl, { endAt, quoteVersion: 'a'.repeat(64) }, idem()),
      409,
    );
    expect(stale.body.error.code).toBe('QUOTE_CHANGED');

    const k = key();
    const requested = await expectStatus(
      customer.post(requestUrl, { endAt, quoteVersion: quote.quoteVersion }, idem(k)),
      201,
    );
    const extended = await expectStatus(
      vendor.post(`/vendor/extension-requests/${requested.body.request.id}/approve`, {}),
      200,
    );
    expect(new Date(extended.body.reservation.endAt).toISOString()).toBe(endAt);
    expect(extended.body.reservation.extensions).toHaveLength(1);
    const replay = await expectStatus(
      customer.post(requestUrl, { endAt, quoteVersion: quote.quoteVersion }, idem(k)),
      200,
    );
    expect(replay.body.replayed).toBe(true);
    const entries = (await entriesOf(id)).filter((e) => e.type === 'extension_charge');
    expect(entries.map((e) => e.amount)).toEqual([1000]);

    await expectStatus(
      otherCustomer.post(`/customer/reservations/${reservation.reference}/extension-quote`, {
        endAt,
      }),
      404,
    );
  });

  it('refuses an extension that collides with the next booking (including the turnaround buffer)', async () => {
    const { reservation, stock } = await checkedOutRental(vendor, customer, { hoursLeft: 4 });
    // Next booking of the only unit starts 2 h after the current end.
    const nextStart = new Date(new Date(reservation.endAt).getTime() + 2 * HOUR);
    await cloneBooking(reservation.id, {
      startAt: nextStart,
      endAt: new Date(nextStart.getTime() + 4 * HOUR),
    });
    expect(stock.units).toHaveLength(1);
    // Ending 30 min before the next start leaves less than the 60-minute buffer.
    const endAt = new Date(nextStart.getTime() - 30 * MINUTE).toISOString();
    const quoted = await expectStatus(
      customer.post(`/customer/reservations/${reservation.reference}/extension-quote`, { endAt }),
      200,
    );
    expect(quoted.body.quote.available).toBe(false);
    const requestUrl = `/customer/reservations/${reservation.reference}/extension-requests`;
    const res = await expectStatus(
      customer.post(requestUrl, { endAt, quoteVersion: quoted.body.quote.quoteVersion }, idem()),
      409,
    );
    expect(res.body.error.code).toBe('EXTENSION_CONFLICT');
    // Ending a full buffer before is fine.
    const ok = new Date(nextStart.getTime() - HOUR).toISOString();
    const q2 = await expectStatus(
      customer.post(`/customer/reservations/${reservation.reference}/extension-quote`, {
        endAt: ok,
      }),
      200,
    );
    const okRequest = await expectStatus(
      customer.post(requestUrl, { endAt: ok, quoteVersion: q2.body.quote.quoteVersion }, idem()),
      201,
    );
    await expectStatus(
      vendor.post(`/vendor/extension-requests/${okRequest.body.request.id}/approve`, {}),
      200,
    );
  });

  it('blocks customers from extending overdue rentals; vendors may, charging late fees so far', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    await makeOverdue(id, 140);
    const endAt = new Date(Date.now() + 2 * HOUR).toISOString();
    const refused = await expectStatus(
      customer.post(`/customer/reservations/${reservation.reference}/extension-quote`, { endAt }),
      409,
    );
    expect(refused.body.error.code).toBe('RENTAL_OVERDUE');

    const quoted = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/extension-quote`, { endAt }),
      200,
    );
    const extended = await expectStatus(
      vendor.post(
        `/vendor/reservations/${id}/extend`,
        { endAt, quoteVersion: quoted.body.quote.quoteVersion },
        idem(),
      ),
      200,
    );
    expect(extended.body.reservation.status).toBe('active');
    // 140 min late − 30 min grace = 110 billable minutes → 2 started hours.
    expect(extended.body.reservation.extensions[0].lateFeesPosted).toBe(200);
    const fees = (await entriesOf(id)).filter((e) => e.type === 'late_fee');
    expect(fees.map((e) => e.amount)).toEqual([200]);
  });
});

describe('maintenance and replacement', () => {
  it('requires a fault hold to take a booked unit out of service, then supports replacement', async () => {
    const { id, reservation, stock } = await confirmedRental(vendor, customer);
    const spare = await expectStatus(
      vendor.post(`/vendor/equipment/${stock.equipment.id}/units`, {
        assetCode: `SPARE-${Date.now()}`,
      }),
      201,
    );
    const unitId = reservation.allocations[0].unit.id;
    const blocked = await expectStatus(
      vendor.post('/vendor/maintenance', { unit: unitId, fault: 'Shutter sticks' }),
      409,
    );
    expect(blocked.body.error.code).toBe('UNIT_HAS_RESERVATIONS');

    const opened = await expectStatus(
      vendor.post('/vendor/maintenance', {
        unit: unitId,
        fault: 'Shutter sticks',
        faultHold: true,
      }),
      201,
    );
    expect(opened.body.affectedReservations.map((r) => r.id)).toContain(id);
    const duplicate = await expectStatus(
      vendor.post('/vendor/maintenance', { unit: unitId, fault: 'Again', faultHold: true }),
      409,
    );
    expect(duplicate.body.error.code).toBe('MAINTENANCE_ALREADY_OPEN');

    const flagged = await expectStatus(vendor.get(`/vendor/reservations/${id}`), 200);
    expect(flagged.body.reservation.attention.filter((f) => !f.resolvedAt)).toHaveLength(1);
    const queue = await expectStatus(
      vendor.get('/vendor/reservations?queue=attention&limit=100'),
      200,
    );
    expect(queue.body.items.map((r) => r.id)).toContain(id);

    const candidates = await expectStatus(
      vendor.get(`/vendor/reservations/${id}/units/${unitId}/replacements`),
      200,
    );
    expect(candidates.body.items.map((u) => u.id)).toEqual([spare.body.unit.id]);
    const swapped = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unitId}/reassign`, {
        unit: spare.body.unit.id,
        reason: 'Original unit in repair',
      }),
      200,
    );
    const view = swapped.body.reservation;
    expect(view.allocations[0].unit.id).toBe(spare.body.unit.id);
    expect(view.items[0].units[0].id).toBe(spare.body.unit.id);
    expect(view.allocationHistory[0]).toMatchObject({
      fromUnit: unitId,
      toUnit: spare.body.unit.id,
    });
    expect(view.attention.every((f) => f.resolvedAt)).toBe(true);

    // Complete the maintenance: verification is required; then the unit is back.
    const maintenanceId = opened.body.maintenance.id;
    await expectStatus(vendor.post(`/vendor/maintenance/${maintenanceId}/start`, {}), 200);
    await expectStatus(
      vendor.post(`/vendor/maintenance/${maintenanceId}/notes`, { text: 'Replaced shutter' }),
      200,
    );
    const unverified = await expectStatus(
      vendor.post(`/vendor/maintenance/${maintenanceId}/complete`, {
        conditionVerified: false,
        conditionGrade: 'good',
        outcome: 'restore',
      }),
      422,
    );
    expect(unverified.body.error.code).toBe('VALIDATION_ERROR');
    const done = await expectStatus(
      vendor.post(`/vendor/maintenance/${maintenanceId}/complete`, {
        conditionVerified: true,
        conditionGrade: 'good',
        outcome: 'restore',
        actualCost: 3000,
      }),
      200,
    );
    expect(done.body.maintenance).toMatchObject({ status: 'completed', outcome: 'restored' });
    expect((await unitDoc(unitId)).status).toBe('available');
  });

  it('refuses maintenance for units with a customer, and restoring retired units', async () => {
    const { reservation } = await checkedOutRental(vendor, customer);
    const out = await expectStatus(
      vendor.post('/vendor/maintenance', {
        unit: reservation.allocations[0].unit.id,
        fault: 'Reported broken',
      }),
      409,
    );
    expect(out.body.error.code).toBe('UNIT_IN_CUSTODY');
    const status = await expectStatus(
      vendor.post(`/vendor/units/${reservation.allocations[0].unit.id}/status`, {
        status: 'maintenance',
      }),
      409,
    );
    expect(status.body.error.code).toBe('UNIT_IN_CUSTODY');

    const { stock } = await confirmedRental(vendor, customer, { startAt: at(300), endAt: at(310) });
    const free = await expectStatus(
      vendor.post(`/vendor/equipment/${stock.equipment.id}/units`, {
        assetCode: `RET-${Date.now()}`,
      }),
      201,
    );
    const opened = await expectStatus(
      vendor.post('/vendor/maintenance', { unit: free.body.unit.id, fault: 'Water damage' }),
      201,
    );
    await expectStatus(
      vendor.post(`/vendor/units/${free.body.unit.id}/status`, { status: 'retired' }),
      200,
    );
    const restore = await expectStatus(
      vendor.post(`/vendor/maintenance/${opened.body.maintenance.id}/complete`, {
        conditionVerified: true,
        conditionGrade: 'poor',
        outcome: 'restore',
      }),
      409,
    );
    expect(restore.body.error.code).toBe('UNIT_RETIRED');
    await expectStatus(
      vendor.post(`/vendor/maintenance/${opened.body.maintenance.id}/complete`, {
        conditionVerified: true,
        conditionGrade: 'poor',
        outcome: 'keep_out_of_service',
      }),
      200,
    );
  });
});

describe('evidence photos are private', () => {
  it('stores photos per stage and serves them to vendors only', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    const unitId = unitIdsOf(reservation)[0];
    const wrongStage = await vendor.upload(
      `/vendor/reservations/${id}/units/${unitId}/evidence?stage=inspection`,
      PNG,
    );
    expect(wrongStage.status).toBe(409);
    const uploaded = await expectStatus(
      vendor.upload(`/vendor/reservations/${id}/units/${unitId}/evidence?stage=checkout`, PNG),
      201,
    );
    const evidence = uploaded.body.reservation.allocations[0].evidence[0];
    expect(evidence.stage).toBe('checkout');
    expect(evidence.url).toBe(`/api/v1/vendor/evidence/${evidence.key}`);

    const file = await vendor.agent.get(evidence.url);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['cache-control']).toBe('private, no-store');
    await expectStatus(customer.get(`/vendor/evidence/${evidence.key}`), 403);
    expect((await client(app).agent.get(evidence.url)).status).toBe(401);
    // Not reachable through any static path.
    expect((await client(app).agent.get(`/uploads/evidence/${evidence.key}`)).status).toBe(404);
    expect((await client(app).agent.get(`/uploads/equipment/${evidence.key}`)).status).toBe(404);
    await expectStatus(
      vendor.get('/vendor/evidence/00000000-0000-0000-0000-000000000000.png'),
      404,
    );
  });
});

describe('settings, dashboard and authorization', () => {
  it('versions settings and refuses stale updates', async () => {
    const { settings } = (await expectStatus(vendor.get('/vendor/settings/operations'), 200)).body;
    expect(settings).toMatchObject({
      turnaroundMinutes: 60,
      lateFee: { graceMinutes: 30, hourlyFeePerUnit: 100 },
    });
    const stale = await expectStatus(
      vendor.put('/vendor/settings/operations', {
        ...settings,
        version: settings.version - 1 || 999,
        history: undefined,
        updatedAt: undefined,
      }),
      409,
    );
    expect(stale.body.error.code).toBe('SETTINGS_CHANGED');
    const negative = await vendor.put('/vendor/settings/operations', {
      version: settings.version,
      turnaroundMinutes: -5,
      lateFee: settings.lateFee,
    });
    expect(negative.status).toBe(422);
    await expectStatus(customer.get('/vendor/settings/operations'), 403);
  });

  it('builds the operational dashboard from live data', async () => {
    const { id } = await checkedOutRental(vendor, customer);
    await makeOverdue(id, 60);
    const res = await expectStatus(vendor.get('/vendor/dashboard'), 200);
    expect(res.body.counts.overdue).toBeGreaterThanOrEqual(1);
    expect(res.body.queues.overdue.map((r) => r.id)).toContain(id);
    for (const queue of [
      'preparation',
      'pickup',
      'returns',
      'inspection',
      'attention',
      'settlement',
    ]) {
      expect(Array.isArray(res.body.queues[queue])).toBe(true);
    }
    await expectStatus(customer.get('/vendor/dashboard'), 403);
    await expectStatus(client(app).get('/vendor/dashboard'), 401);
  });

  it('keeps every lifecycle action vendor-only', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    const unitId = unitIdsOf(reservation)[0];
    const attempts = [
      customer.post(`/vendor/reservations/${id}/preparation/start`, {}),
      customer.post(`/vendor/reservations/${id}/checkout`, {}, idem()),
      customer.post(`/vendor/reservations/${id}/returns`, returnBody([unitId]), idem()),
      customer.post(`/vendor/reservations/${id}/units/${unitId}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
      }),
      customer.post(`/vendor/reservations/${id}/complete`, {}),
      customer.post(
        `/vendor/reservations/${id}/ledger`,
        { type: 'refund', amount: 1, method: 'cash' },
        idem(),
      ),
      customer.post('/vendor/maintenance', { unit: unitId, fault: 'xyz' }),
    ];
    for (const res of await Promise.all(attempts)) expect(res.status).toBe(403);
    // Nothing changed.
    expect((await unitDoc(unitId)).physicalState).toBe('checked_out');
  });
});
