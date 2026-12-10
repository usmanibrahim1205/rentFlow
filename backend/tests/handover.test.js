/**
 * Batch B — QR / code handover verification. Credentials are short-lived,
 * single-use, purpose-bound, bound to the rental and its customer, and only
 * consumed inside the existing checkout / return transaction.
 */
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BusinessEvent } from '../src/modules/automation/automation.models.js';
import { HandoverCredential } from '../src/modules/operations/handover.model.js';
import { MAX_FAILED_CODES, normalizeCode } from '../src/modules/operations/handover.service.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  checkoutBody,
  confirmedRental,
  HOUR,
  idem,
  prepareAll,
  returnBody,
  shiftPeriod,
  unitIdsOf,
} from './lifecycleHelpers.js';

const toId = (v) => new mongoose.Types.ObjectId(String(v));

let app;
let cleanup;
let vendor;
let customer;
let other;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  customer = await signedIn(app, 'customer');
  other = await signedIn(app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

/** Confirmed, prepared and ready for pickup now. */
async function readyRental() {
  const booking = await confirmedRental(vendor, customer);
  await shiftPeriod(booking.id, {
    startAt: new Date(Date.now() + 30 * 60_000),
    endAt: new Date(Date.now() + 5 * HOUR),
  });
  const ready = await prepareAll(vendor, booking.id);
  return { ...booking, reservation: ready };
}

const issue = (api, reference) =>
  api.post(`/customer/reservations/${reference}/handover-credentials`, {});
const verify = (body) => vendor.post('/vendor/handover/verify', body);
const checkout = (rental, handover, key) =>
  vendor.post(
    `/vendor/reservations/${rental.id}/checkout`,
    checkoutBody(rental.reservation, { handover }),
    idem(key),
  );
const giveBack = (rental, handover) =>
  vendor.post(
    `/vendor/reservations/${rental.id}/returns`,
    { ...returnBody(unitIdsOf(rental.reservation)), handover },
    idem(),
  );

describe('customer credentials', () => {
  it('issues a pickup credential with no personal data in the QR payload', async () => {
    const rental = await readyRental();
    const res = await expectStatus(issue(customer, rental.reservation.reference), 201);
    expect(res.headers['cache-control']).toBe('no-store');
    const { credential } = res.body;
    expect(credential).toMatchObject({
      purpose: 'pickup',
      reference: rental.reservation.reference,
    });
    expect(credential.token).toMatch(/^RFH1\.[a-f0-9]{24}\.[A-Za-z0-9_-]{43}$/);
    expect(credential.code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    const expires = new Date(credential.expiresAt).getTime() - Date.now();
    expect(expires).toBeGreaterThan(14 * 60_000);
    expect(expires).toBeLessThanOrEqual(15 * 60_000);
    // The QR payload carries no reference, name, e-mail or amounts.
    for (const leak of [rental.reservation.reference, 'example.test', 'Test customer', '5000']) {
      expect(credential.token).not.toContain(leak);
    }
    // Only hashes are stored.
    const stored = await HandoverCredential.findOne({ reservation: toId(rental.id) }).lean();
    expect(JSON.stringify(stored)).not.toContain(credential.token.split('.')[2]);
    expect(JSON.stringify(stored)).not.toContain(normalizeCode(credential.code));
    // The status endpoint never returns the secret again.
    const status = await expectStatus(
      customer.get(`/customer/reservations/${rental.reservation.reference}/handover-credentials`),
      200,
    );
    expect(status.body).toMatchObject({ purpose: 'pickup', active: { purpose: 'pickup' } });
    expect(JSON.stringify(status.body)).not.toMatch(/token|code/);
  });

  it('only offers the credential that fits the rental’s stage', async () => {
    const booking = await confirmedRental(vendor, customer);
    const early = await issue(customer, booking.reservation.reference);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('HANDOVER_NOT_AVAILABLE');
    const out = await checkedOutRental(vendor, customer);
    const res = await expectStatus(issue(customer, out.reservation.reference), 201);
    expect(res.body.credential.purpose).toBe('return');
  });

  it('another customer cannot generate or see a rental’s credential', async () => {
    const rental = await readyRental();
    await expectStatus(issue(other, rental.reservation.reference), 404);
    await expectStatus(
      other.get(`/customer/reservations/${rental.reservation.reference}/handover-credentials`),
      404,
    );
    await expectStatus(issue(vendor, rental.reservation.reference), 403);
  });

  it('regenerating supersedes the previous credential', async () => {
    const rental = await readyRental();
    const first = (await expectStatus(issue(customer, rental.reservation.reference), 201)).body
      .credential;
    const second = (await expectStatus(issue(customer, rental.reservation.reference), 201)).body
      .credential;
    const old = await verify({ token: first.token });
    expect(old.status).toBe(409);
    expect(old.body.error.code).toBe('CREDENTIAL_SUPERSEDED');
    await expectStatus(verify({ token: second.token }), 200);
    expect(
      await HandoverCredential.countDocuments({ reservation: toId(rental.id), status: 'active' }),
    ).toBe(1);
  });
});

describe('vendor verification and confirmation', () => {
  it('verification is read-only and shows the rental; checkout consumes the credential once', async () => {
    const rental = await readyRental();
    const { credential } = (await expectStatus(issue(customer, rental.reservation.reference), 201))
      .body;
    const checked = await expectStatus(verify({ token: credential.token }), 200);
    expect(checked.body).toMatchObject({
      purpose: 'pickup',
      method: 'qr',
      problems: [],
      reservation: { id: rental.id, reference: rental.reservation.reference },
    });
    // Verifying twice is fine: nothing was consumed.
    await expectStatus(verify({ token: credential.token }), 200);
    expect((await Reservation.findById(rental.id)).status).toBe('ready_for_pickup');

    const done = await expectStatus(checkout(rental, { token: credential.token }), 200);
    expect(done.body.reservation.status).toBe('active');
    const stored = await HandoverCredential.findOne({ reservation: toId(rental.id) }).lean();
    expect(stored).toMatchObject({ status: 'used', usedWith: 'qr' });
    expect(
      await BusinessEvent.countDocuments({
        reservation: toId(rental.id),
        type: 'handover.verified',
      }),
    ).toBe(1);
    // Replay of the credential is refused.
    const again = await verify({ token: credential.token });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CREDENTIAL_USED');
  });

  it('the manual code works and is bound to the rental reference', async () => {
    const rental = await readyRental();
    const otherRental = await readyRental();
    const { credential } = (await expectStatus(issue(customer, rental.reservation.reference), 201))
      .body;
    // The right code with another rental's reference does not verify.
    await expectStatus(
      verify({ reference: otherRental.reservation.reference, code: credential.code }),
      404,
    );
    const lower = credential.code.toLowerCase().replace('-', ' ');
    const ok = await expectStatus(
      verify({ reference: rental.reservation.reference, code: lower }),
      200,
    );
    expect(ok.body.method).toBe('code');
    await expectStatus(checkout(rental, { code: credential.code }), 200);
    expect((await HandoverCredential.findOne({ reservation: toId(rental.id) })).usedWith).toBe(
      'code',
    );
  });

  it('wrong manual codes lock the credential after the limit', async () => {
    const rental = await readyRental();
    const { credential } = (await expectStatus(issue(customer, rental.reservation.reference), 201))
      .body;
    const wrong = credential.code === 'AAAA-AAAA' ? 'BBBB-BBBB' : 'AAAA-AAAA';
    for (let i = 0; i < MAX_FAILED_CODES; i += 1) {
      await expectStatus(verify({ reference: rental.reservation.reference, code: wrong }), 404);
    }
    const locked = await verify({ reference: rental.reservation.reference, code: credential.code });
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('CREDENTIAL_LOCKED');
    // The rental is untouched; a new credential works.
    expect((await Reservation.findById(rental.id)).status).toBe('ready_for_pickup');
    const fresh = (await expectStatus(issue(customer, rental.reservation.reference), 201)).body
      .credential;
    await expectStatus(verify({ token: fresh.token }), 200);
  });

  it('a wrong code at confirmation is refused, counted and changes nothing', async () => {
    const rental = await readyRental();
    await expectStatus(issue(customer, rental.reservation.reference), 201);
    const res = await checkout(rental, { code: 'ZZZZ-ZZZZ' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CREDENTIAL_INVALID');
    expect((await Reservation.findById(rental.id)).status).toBe('ready_for_pickup');
    expect(await LedgerEntry.countDocuments({ reservation: toId(rental.id) })).toBe(0);
    const stored = await HandoverCredential.findOne({ reservation: toId(rental.id) }).lean();
    expect(stored).toMatchObject({ status: 'active', failedAttempts: 1 });
  });

  it('expired credentials are refused', async () => {
    const rental = await readyRental();
    const { credential } = (await expectStatus(issue(customer, rental.reservation.reference), 201))
      .body;
    await HandoverCredential.updateOne(
      { reservation: toId(rental.id) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const res = await verify({ token: credential.token });
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('CREDENTIAL_EXPIRED');
    const confirm = await checkout(rental, { token: credential.token });
    expect(confirm.status).toBe(410);
    expect((await Reservation.findById(rental.id)).status).toBe('ready_for_pickup');
  });

  it('a tampered or forged token is invalid', async () => {
    const rental = await readyRental();
    const { credential } = (await expectStatus(issue(customer, rental.reservation.reference), 201))
      .body;
    const [prefix, id, secret] = credential.token.split('.');
    const flipped = `${prefix}.${id}.${secret[0] === 'A' ? 'B' : 'A'}${secret.slice(1)}`;
    for (const token of [flipped, `RFH1.${new mongoose.Types.ObjectId()}.${secret}`, 'garbage']) {
      const res = await verify({ token });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('CREDENTIAL_INVALID');
    }
    await expectStatus(verify({}), 422);
  });

  it('a pickup credential cannot confirm a return, nor a return credential a pickup', async () => {
    const rental = await readyRental();
    const pickup = (await expectStatus(issue(customer, rental.reservation.reference), 201)).body
      .credential;
    await expectStatus(checkout(rental, { token: pickup.token }), 200);
    const ret = (await expectStatus(issue(customer, rental.reservation.reference), 201)).body
      .credential;
    expect(ret.purpose).toBe('return');
    // The used pickup credential cannot be replayed for the return.
    const replay = await giveBack(rental, { token: pickup.token });
    expect(replay.status).toBe(409);

    const next = await readyRental();
    const nextPickup = (await expectStatus(issue(customer, next.reservation.reference), 201)).body
      .credential;
    // A credential of another rental cannot confirm this one.
    const crossed = await giveBack(rental, { token: nextPickup.token });
    expect(crossed.status).toBe(409);
    expect(crossed.body.error.code).toBe('CREDENTIAL_OTHER_RENTAL');
    expect((await HandoverCredential.findById(nextPickup.token.split('.')[1])).status).toBe(
      'active',
    );

    const done = await expectStatus(giveBack(rental, { token: ret.token }), 200);
    expect(done.body.reservation.status).toBe('awaiting_inspection');
    expect((await HandoverCredential.findById(ret.token.split('.')[1])).status).toBe('used');
  });

  it('concurrent confirmations with one credential: exactly one handover', async () => {
    const rental = await readyRental();
    const { credential } = (await expectStatus(issue(customer, rental.reservation.reference), 201))
      .body;
    const results = await Promise.all(
      Array.from({ length: 4 }, () => checkout(rental, { token: credential.token })),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect([409, 503], JSON.stringify(r.body)).toContain(r.status);
    }
    expect(
      await LedgerEntry.countDocuments({ reservation: toId(rental.id), type: 'rental_charge' }),
    ).toBe(1);
    expect(
      await BusinessEvent.countDocuments({
        reservation: toId(rental.id),
        type: 'handover.verified',
      }),
    ).toBe(1);
  });

  it('QR never bypasses the existing prerequisites', async () => {
    // Too early: the checkout refuses and the credential stays unused.
    const booking = await confirmedRental(vendor, customer);
    await shiftPeriod(booking.id, {
      startAt: new Date(Date.now() + 6 * HOUR),
      endAt: new Date(Date.now() + 12 * HOUR),
    });
    const ready = await prepareAll(vendor, booking.id);
    const rental = { ...booking, reservation: ready };
    const { credential } = (await expectStatus(issue(customer, ready.reference), 201)).body;
    const verified = await expectStatus(verify({ token: credential.token }), 200);
    expect(verified.body.problems).toEqual([
      'Pickup is possible from two hours before the booked start time',
    ]);
    const res = await checkout(rental, { token: credential.token });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TOO_EARLY_FOR_PICKUP');
    expect((await HandoverCredential.findOne({ reservation: toId(booking.id) })).status).toBe(
      'active',
    );
  });

  it('customers cannot call the vendor verification endpoint', async () => {
    const rental = await readyRental();
    const { credential } = (await expectStatus(issue(customer, rental.reservation.reference), 201))
      .body;
    await expectStatus(customer.post('/vendor/handover/verify', { token: credential.token }), 403);
  });
});
