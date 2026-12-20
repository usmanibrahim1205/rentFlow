import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BusinessEvent } from '../src/modules/automation/automation.models.js';
import { runAutopilot } from '../src/modules/autopilot/runner.js';
import { LifecyclePolicy } from '../src/modules/autopilot/policy.js';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { flagMissedPickups } from '../src/modules/operations/missedPickup.js';
import { RefundTask } from '../src/modules/operations/refundTask.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  confirmedRental,
  HOUR,
  idem,
  makeOverdue,
  MINUTE,
  returnBody,
  shiftPeriod,
  unitIdsOf,
} from './lifecycleHelpers.js';

/*
 * End-to-end rental automation: preparation, digital handover, settlement, refunds,
 * missing accessories, loss, monitoring and the emergency pause. The autopilot pass is
 * run directly (the server runs the same pass every minute).
 */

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

const doc = (id) => Reservation.findById(id).lean();
const entries = (id) => LedgerEntry.find({ reservation: id }).lean();
const paid = {
  deposit: { amount: 20000, method: 'cash' },
  payment: { amount: 5000, method: 'cash' },
};
const inspectionBody = (grade = 'good') => ({
  result: 'pass',
  conditionGrade: grade,
  checklist: [{ item: 'Works', passed: true, note: '' }],
  recommendedAction: 'none',
});

async function returnedAndInspected(id, reservation, { returned = ['Battery', 'Charger'] } = {}) {
  await expectStatus(
    vendor.post(
      `/vendor/reservations/${id}/returns`,
      returnBody(unitIdsOf(reservation), { returnedAccessories: returned }),
      idem(),
    ),
    200,
  );
}

describe('preparation and handover', () => {
  it('starts preparation automatically, marks ready, and checks out from a digital acknowledgement', async () => {
    const { id } = await confirmedRental(vendor, customer);
    const now = Date.now();
    await shiftPeriod(id, {
      startAt: new Date(now + 30 * MINUTE),
      endAt: new Date(now + 26 * HOUR),
    });

    await runAutopilot();
    let r = await doc(id);
    expect(r.status).toBe('preparing');
    expect(r.automation.preparationStartedBy).toBe('system');

    // Physical preparation stays with staff; "ready" follows by itself.
    const unit = String(r.allocations[0].unit);
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unit}/prepare`, {
        accessoriesVerified: ['Battery', 'Charger'],
      }),
      200,
    );
    r = await doc(id);
    expect(r.status).toBe('ready_for_pickup');

    // The draft shows only what is still owed (the full deposit, here) — no re-typing.
    const draft = (await expectStatus(vendor.get(`/vendor/reservations/${id}/checkout-draft`), 200))
      .body.draft;
    expect(draft.money).toMatchObject({ depositDue: 20000, rentalDue: 5000 });
    expect(draft.units[0].accessories).toEqual(['Battery', 'Charger']);

    // The customer acknowledges condition, accessories, terms and money on their phone.
    const review = (
      await expectStatus(customer.get(`/customer/reservations/${r.reference}/handover-review`), 200)
    ).body.review;
    expect(review.items[0]).not.toHaveProperty('assetCode');
    await expectStatus(
      customer.post(`/customer/reservations/${r.reference}/handover-review/acknowledge`, {
        snapshotHash: 'f'.repeat(64),
        accept: true,
      }),
      409,
    );
    const acked = await expectStatus(
      customer.post(`/customer/reservations/${r.reference}/handover-review/acknowledge`, {
        snapshotHash: review.snapshotHash,
        accept: true,
      }),
      200,
    );
    expect(acked.body.review.acknowledgement.current).toBe(true);

    // Checkout: no unit lines, no in-person checkbox — the acknowledgement is used once.
    const out = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/checkout`, { ...paid }, idem()),
      200,
    );
    expect(out.body.reservation.status).toBe('active');
    r = await doc(id);
    expect(r.checkout.acknowledgement.method).toBe('digital');
    expect(r.acknowledgements[0].usedAt).toBeTruthy();
  });
});

describe('settlement and refunds', () => {
  it('completes automatically and creates one refund task, paid only when staff record the transfer', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer, { checkout: paid });
    await returnedAndInspected(id, reservation);
    const bulk = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/inspections/unchanged`, {
        confirmCondition: true,
        confirmFunctional: true,
        confirmSafe: true,
      }),
      200,
    );
    expect(bulk.body.inspected).toHaveLength(1);

    await runAutopilot();
    const r = await doc(id);
    expect(r.status).toBe('completed');
    expect(r.completion).toMatchObject({ actorType: 'system', financialStatus: 'refund_due' });
    const [task] = await RefundTask.find({ reservation: id }).lean();
    expect(task).toMatchObject({ status: 'due', deposit: 20000, overpayment: 0, total: 20000 });
    // Idempotent: another pass creates nothing new.
    await runAutopilot();
    expect(await RefundTask.countDocuments({ reservation: id })).toBe(1);

    const list = (await expectStatus(vendor.get('/vendor/refunds'), 200)).body.items;
    expect(list.map((t) => t.id)).toContain(String(task._id));
    const transfer = (extra) =>
      vendor.post(`/vendor/refunds/${task._id}/transfer`, {
        amount: 20000,
        method: 'bank_transfer',
        reference: 'IBFT-778812',
        confirmTransferSent: true,
        ...extra,
      });
    expect((await transfer({ confirmTransferSent: false })).status).toBe(422);
    const wrong = await transfer({ amount: 19000 });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error.code).toBe('REFUND_AMOUNT_CHANGED');
    expect((await entries(id)).some((e) => e.type === 'deposit_refund')).toBe(false);

    await expectStatus(transfer(), 200);
    await expectStatus(transfer(), 200); // replay changes nothing
    const refunds = (await entries(id)).filter((e) => e.type === 'deposit_refund');
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ amount: 20000, reference: 'IBFT-778812' });
    expect((await doc(id)).completion.financialStatus).toBe('settled');
  });

  it('charges priced missing accessories by policy, applies the deposit and refunds the rest', async () => {
    const { id, reservation, stock } = await checkedOutRental(vendor, customer, { checkout: paid });
    await Equipment.updateOne(
      { _id: stock.equipment.id },
      { $set: { accessoryReplacementPrices: [{ name: 'Charger', price: 1500 }] } },
    );
    await returnedAndInspected(id, reservation, { returned: ['Battery'] });
    const unit = unitIdsOf(reservation)[0];
    // Not "unchanged": a missing item needs a full inspection by staff.
    const bulk = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/inspections/unchanged`, {
        confirmCondition: true,
        confirmFunctional: true,
        confirmSafe: true,
      }),
      200,
    );
    expect(bulk.body.inspected).toHaveLength(0);
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unit}/inspection`, inspectionBody()),
      201,
    );

    await runAutopilot();
    const list = await entries(id);
    expect(list.find((e) => e.type === 'missing_accessory_charge')).toMatchObject({
      amount: 1500,
      actorType: 'system',
    });
    expect(list.find((e) => e.type === 'deposit_deduction')).toMatchObject({ amount: 1500 });
    const r = await doc(id);
    expect(r.status).toBe('completed');
    expect((await RefundTask.findOne({ reservation: id }).lean()).total).toBe(18500);
  });

  it('leaves unpriced missing items and damage to staff', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer, { checkout: paid });
    await returnedAndInspected(id, reservation, { returned: ['Battery'] });
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${id}/units/${unitIdsOf(reservation)[0]}/inspection`,
        inspectionBody(),
      ),
      201,
    );
    await runAutopilot();
    expect((await doc(id)).status).toBe('awaiting_inspection');
    expect((await entries(id)).some((e) => e.type === 'missing_accessory_charge')).toBe(false);
    const queue = (await expectStatus(vendor.get('/vendor/exceptions'), 200)).body;
    expect(queue.items.some((i) => i.kind === 'charge_decision' && i.reservation?.id === id)).toBe(
      true,
    );
  });
});

describe('loss', () => {
  it('records a staff-authorised non-return with evidence fields, never as a return', async () => {
    const { id, reservation, stock } = await checkedOutRental(vendor, customer, { checkout: paid });
    const unit = unitIdsOf(reservation)[0];
    const body = {
      kind: 'not_returned',
      summary: 'Customer stopped answering after the return date passed.',
      contactAttempts: 'Called 3 times and sent WhatsApp messages on two days.',
      charge: { amount: 30000, reason: 'Replacement value' },
      confirmAuthorization: true,
    };
    // Not overdue yet: a non-return cannot be declared.
    expect(
      (await vendor.post(`/vendor/reservations/${id}/units/${unit}/loss`, body, idem())).status,
    ).toBe(409);
    await makeOverdue(id, 3 * 24 * 60);
    const { confirmAuthorization: _, ...unauthorised } = body;
    expect(
      (await vendor.post(`/vendor/reservations/${id}/units/${unit}/loss`, unauthorised, idem()))
        .status,
    ).toBe(422);
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unit}/loss`, body, idem()),
      200,
    );

    const u = await EquipmentUnit.findById(unit).lean();
    expect(u.physicalState).toBe('lost');
    const r = await doc(id);
    expect(r.allocations[0].state).toBe('lost');
    expect(r.allocations[0].returnedAt ?? null).toBeNull();
    expect((await entries(id)).find((e) => e.type === 'loss_charge').amount).toBe(30000);
    expect((await Equipment.findById(stock.equipment.id).lean()).unitCounts.lost).toBe(1);

    await runAutopilot();
    const done = await doc(id);
    expect(done.status).toBe('completed');
    expect(done.completion.financialStatus).toBe('outstanding');
    expect((await entries(id)).find((e) => e.type === 'deposit_deduction').amount).toBe(20000);
    // Operationally closed, still owed: completion never implies settlement.
    expect(done.completion.settledAt ?? null).toBeNull();
    const owed = (await expectStatus(vendor.get(`/vendor/reservations/${id}/finance`), 200)).body
      .summary.balance;
    expect(owed).toBeGreaterThan(0);
    // Paying the rest after completion settles it automatically.
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${id}/ledger`,
        { type: 'rental_payment', amount: owed, method: 'cash', reason: 'Balance paid' },
        idem(),
      ),
      201,
    );
    const settled = await doc(id);
    expect(settled.completion.financialStatus).toBe('settled');
    expect(settled.completion.settledAt).toBeTruthy();
  });
});

describe('equivalent unit substitution', () => {
  it('swaps an unavailable unit for an equivalent one, or escalates when none exists', async () => {
    const soon = {
      startAt: new Date(Date.now() + 2 * HOUR),
      endAt: new Date(Date.now() + 26 * HOUR),
    };
    const { id, reservation, stock } = await confirmedRental(vendor, customer, {
      startAt: new Date(Date.now() + 200 * HOUR),
      endAt: new Date(Date.now() + 224 * HOUR),
    });
    await shiftPeriod(id, soon);
    const original = unitIdsOf(reservation)[0];
    // A second unit of the same equipment and grade.
    await expectStatus(
      vendor.post(`/vendor/equipment/${stock.equipment.id}/units`, {
        assetCode: `SUB-${Date.now().toString(36).toUpperCase()}`,
        conditionGrade: 'good',
      }),
      201,
    );
    await EquipmentUnit.updateOne({ _id: original }, { $set: { status: 'maintenance' } });
    await runAutopilot();
    let r = await doc(id);
    const now = String(r.allocations[0].unit);
    expect(now).not.toBe(String(original));
    const replacement = await EquipmentUnit.findById(now).lean();
    expect(String(replacement.equipment)).toBe(String(stock.equipment.id));

    // No equivalent left → staff are asked, nothing is changed.
    await EquipmentUnit.updateOne({ _id: now }, { $set: { status: 'maintenance' } });
    await runAutopilot();
    r = await doc(id);
    expect(String(r.allocations[0].unit)).toBe(now);
    expect(r.attention.some((a) => a.type === 'substitution_needed' && !a.resolvedAt)).toBe(true);
  });
});

describe('monitoring and controls', () => {
  it('escalates a long overdue rental once and lists it as an exception', async () => {
    const { id } = await checkedOutRental(vendor, customer);
    await makeOverdue(id, 25 * 60);
    await runAutopilot();
    await runAutopilot();
    const r = await doc(id);
    expect(
      r.attention.filter((a) => a.type === 'overdue_escalation' && !a.resolvedAt),
    ).toHaveLength(1);
    expect(
      await BusinessEvent.countDocuments({ type: 'rental.overdue_escalated', reservation: id }),
    ).toBe(1);
    const queue = (await expectStatus(vendor.get('/vendor/exceptions'), 200)).body;
    expect(
      queue.items.some((i) => i.kind === 'overdue_escalation' && i.reservation.id === id),
    ).toBe(true);
  });

  it('never cancels a no-show unless the policy enables it', async () => {
    const { id } = await confirmedRental(vendor, customer);
    const now = Date.now();
    await shiftPeriod(id, { startAt: new Date(now - 6 * HOUR), endAt: new Date(now + 20 * HOUR) });
    await flagMissedPickups();
    await runAutopilot();
    expect((await doc(id)).status).not.toBe('cancelled');

    const { policy } = (await expectStatus(vendor.get('/vendor/automation/lifecycle-policy'), 200))
      .body;
    await expectStatus(
      vendor.put('/vendor/automation/lifecycle-policy', {
        version: policy.version,
        noShow: { autoCancel: true, cancelAfterMinutes: 240 },
      }),
      200,
    );
    await runAutopilot();
    const r = await doc(id);
    expect(r.status).toBe('cancelled');
    expect(r.statusHistory.at(-1)).toMatchObject({ actorType: 'system' });
    await LifecyclePolicy.updateOne({ _id: 'lifecycle' }, { $set: { 'noShow.autoCancel': false } });
  });

  it('the emergency pause stops the autopilot', async () => {
    const { id } = await confirmedRental(vendor, customer);
    const now = Date.now();
    await shiftPeriod(id, { startAt: new Date(now + HOUR), endAt: new Date(now + 25 * HOUR) });
    const { policy } = (await expectStatus(vendor.get('/vendor/automation/lifecycle-policy'), 200))
      .body;
    await expectStatus(
      vendor.put('/vendor/automation/lifecycle-policy', { version: policy.version, paused: true }),
      200,
    );
    expect(await runAutopilot()).toEqual({ paused: true });
    expect((await doc(id)).status).toBe('confirmed');
    const fresh = (await vendor.get('/vendor/automation/lifecycle-policy')).body.policy;
    await expectStatus(
      vendor.put('/vendor/automation/lifecycle-policy', { version: fresh.version, paused: false }),
      200,
    );
    await runAutopilot();
    expect((await doc(id)).status).toBe('preparing');
  });
});
