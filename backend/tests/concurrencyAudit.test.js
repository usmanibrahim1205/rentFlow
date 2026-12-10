/**
 * Phase 10A — adversarial concurrency matrix (docs/BUSINESS-INTEGRITY-AUDIT.md).
 *
 * Every scenario is repeated several times and verified in the database, not
 * only through HTTP status codes. The first scenario races bookings across
 * THREE independent API processes (separate Node.js processes, separate
 * connection pools) against the same replica set, as several deployed API
 * instances would.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import {
  Reservation,
  RESERVATION_TRANSITIONS,
} from '../src/modules/reservations/reservation.model.js';
import { createUser } from '../src/modules/users/users.service.js';
import { connectTestDatabase, dropTestDatabase, TEST_SECRETS, testDatabaseUri } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn, unique } from './inventoryHelpers.js';
import {
  checkedOutRental,
  financeOf,
  idem,
  key,
  returnBody,
  unitIdsOf,
} from './lifecycleHelpers.js';
import {
  at,
  book,
  expectNoDoubleBooking,
  quote,
  selection,
  stockedEquipment,
} from './reservationHelpers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const API_PROCESS = path.join(HERE, 'support', 'apiProcess.js');
const REPETITIONS = 5;

let app;
let cleanup;
let vendor;
const toId = (v) => new mongoose.Types.ObjectId(String(v));

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const statuses = (results) => results.map((r) => r.status).sort();
const count = (results, status) => results.filter((r) => r.status === status).length;

/** Only "won", "lost to a conflict" or "try again" are acceptable race outcomes. */
// `CONCURRENCY_REPORT=1 npx vitest run tests/concurrencyAudit.test.js` prints the outcome
// distribution of every repetition (used for docs/BUSINESS-INTEGRITY-AUDIT.md).
const outcomes = new Map();
afterAll(() => {
  if (!process.env.CONCURRENCY_REPORT) return;
  for (const [scenario, reps] of outcomes)
    console.info(`[matrix] ${scenario} :: ${reps.join(' | ')}`);
});

function expectOnlyConflictOutcomes(results, winners = [200, 201]) {
  const scenario = expect.getState().currentTestName;
  const codes = results.map(
    (r) => `${r.status}${r.body?.error?.code ? `:${r.body.error.code}` : ''}`,
  );
  outcomes.set(scenario, [...(outcomes.get(scenario) ?? []), codes.sort().join(',')]);
  for (const res of results) {
    expect([...winners, 409, 422, 503], JSON.stringify(res.body)).toContain(res.status);
  }
}

// ---- 1. independent API processes ------------------------------------------------------

describe('reservations across independent API processes', () => {
  const children = [];
  const ports = [];

  beforeAll(async () => {
    const uri = testDatabaseUri(mongoose.connection.name);
    for (let i = 0; i < 3; i += 1) {
      const child = spawn(
        process.execPath,
        [API_PROCESS, uri, TEST_SECRETS.JWT_SECRET, TEST_SECRETS.CSRF_SECRET],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
      children.push(child);
      ports.push(
        await new Promise((resolve, reject) => {
          let out = '';
          let err = '';
          child.stdout.on('data', (d) => {
            out += d;
            const match = out.match(/READY (\d+)/);
            if (match) resolve(Number(match[1]));
          });
          child.stderr.on('data', (d) => (err += d));
          child.on('exit', (code) => reject(new Error(`api process exited ${code}: ${err}`)));
        }),
      );
    }
  }, 60_000);

  afterAll(() => {
    for (const child of children) {
      child.removeAllListeners('exit');
      child.stdin.end();
    }
  });

  /** Signs a customer in (in-process) and returns headers usable against any process. */
  async function customerSession() {
    const email = `${unique('racer')}@example.test`;
    await createUser({ email, fullName: 'Race Customer', password: 'race password 1' }, 'customer');
    const agent = request.agent(app);
    const csrf1 = (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
    const login = await agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', csrf1)
      .send({ email, password: 'race password 1' });
    expect(login.status).toBe(200);
    const cookies = login.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
    const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
    return { Cookie: cookies, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' };
  }

  it('six customers on three processes racing for one unit: exactly one booking, every time', async () => {
    const sessions = [];
    for (let i = 0; i < 6; i += 1) sessions.push(await customerSession());
    const matrix = [];
    for (let rep = 0; rep < REPETITIONS; rep += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const body = selection({
        items: [{ equipment: stock.equipment.slug, quantity: 1 }],
        startAt: at(10 + rep * 30),
        endAt: at(34 + rep * 30),
      });
      const quoted = await expectStatus(quote(vendor, body), 200);
      const payload = JSON.stringify({ ...body, quoteVersion: quoted.body.quote.quoteVersion });
      const results = await Promise.all(
        sessions.map(async (headers, i) => {
          const res = await fetch(
            `http://127.0.0.1:${ports[i % ports.length]}/api/v1/customer/reservations`,
            { method: 'POST', headers: { ...headers, 'Idempotency-Key': key() }, body: payload },
          );
          return { status: res.status, body: await res.json() };
        }),
      );
      expectOnlyConflictOutcomes(results, [201]);
      expect(count(results, 201), JSON.stringify(statuses(results))).toBe(1);
      const holding = await Reservation.countDocuments({
        allocatedUnits: toId(stock.units[0].id),
        status: 'pending_confirmation',
      });
      expect(holding).toBe(1);
      matrix.push(statuses(results).join(','));
    }
    await expectNoDoubleBooking();
    expect(matrix).toHaveLength(REPETITIONS);
  }, 120_000);

  it('the same submission (one Idempotency-Key) sent to all processes creates one reservation', async () => {
    const headers = await customerSession();
    for (let rep = 0; rep < REPETITIONS; rep += 1) {
      const stock = await stockedEquipment(vendor, { units: 3 });
      const body = selection({
        items: [{ equipment: stock.equipment.slug, quantity: 1 }],
        startAt: at(300 + rep * 30),
        endAt: at(310 + rep * 30),
      });
      const quoted = await expectStatus(quote(vendor, body), 200);
      const submission = key();
      const results = await Promise.all(
        Array.from({ length: 6 }, async (_, i) => {
          const res = await fetch(
            `http://127.0.0.1:${ports[i % ports.length]}/api/v1/customer/reservations`,
            {
              method: 'POST',
              headers: { ...headers, 'Idempotency-Key': submission },
              body: JSON.stringify({ ...body, quoteVersion: quoted.body.quote.quoteVersion }),
            },
          );
          return { status: res.status, body: await res.json() };
        }),
      );
      expectOnlyConflictOutcomes(results);
      const references = new Set(
        results.filter((r) => r.status < 300).map((r) => r.body.reservation.reference),
      );
      expect(references.size).toBe(1);
      expect(
        await Reservation.countDocuments({ 'items.equipment': toId(stock.equipment.id) }),
      ).toBe(1);
    }
  }, 120_000);
});

// ---- 2. in-process races -------------------------------------------------------------------

describe('reservation races (in process, repeated)', () => {
  it('package vs individual booking competing for the same limited units', async () => {
    const customers = [await signedIn(app, 'customer'), await signedIn(app, 'customer')];
    for (let rep = 0; rep < REPETITIONS; rep += 1) {
      const stock = await stockedEquipment(vendor, { units: 2 });
      const pkg = (
        await expectStatus(
          vendor.post('/vendor/packages', {
            name: unique('Pair kit'),
            components: [{ equipment: stock.equipment.id, quantity: 2 }],
          }),
          201,
        )
      ).body.package;
      const period = { startAt: at(600 + rep * 30), endAt: at(620 + rep * 30) };
      const results = await Promise.all([
        book(
          customers[0],
          selection({ packages: [{ package: pkg.slug, quantity: 1 }], ...period }),
        ),
        book(
          customers[1],
          selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }], ...period }),
        ),
      ]);
      expectOnlyConflictOutcomes(results, [201]);
      expect(count(results, 201)).toBeGreaterThanOrEqual(1);
      // Two units, three wanted: they cannot both win.
      expect(count(results, 201)).toBe(1);
    }
    await expectNoDoubleBooking();
  }, 120_000);

  it('booking vs unit retirement: a reservation never holds a retired unit', async () => {
    const customer = await signedIn(app, 'customer');
    for (let rep = 0; rep < REPETITIONS; rep += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const [booking, retire] = await Promise.all([
        book(
          customer,
          selection({
            items: [{ equipment: stock.equipment.slug, quantity: 1 }],
            startAt: at(900 + rep * 30),
            endAt: at(910 + rep * 30),
          }),
        ),
        vendor.post(`/vendor/units/${stock.units[0].id}/status`, { status: 'retired' }),
      ]);
      expectOnlyConflictOutcomes([booking, retire]);
      const unit = await EquipmentUnit.findById(stock.units[0].id).lean();
      const held = await Reservation.exists({
        allocatedUnits: unit._id,
        status: 'pending_confirmation',
      });
      expect(Boolean(held && unit.status === 'retired'), `${booking.status}/${retire.status}`).toBe(
        false,
      );
      expect(booking.status === 201 || retire.status === 200).toBe(true);
    }
  }, 120_000);

  // Batch D: the former "exactly one transition" race was timing-dependent. When the
  // vendor's confirm commits first, the customer's cancel gets a WriteConflict, its
  // transaction is retried, the retry reads `confirmed`, and confirmed → cancelled is a
  // valid transition before the rental starts (a legitimate SEQUENTIAL second
  // transition). The scenarios below control the commit order so every case has one
  // exact outcome, and the free-running race asserts what holds for every interleaving.
  const transitionRequests = (customer, id, reference) => ({
    confirmed: () => vendor.post(`/vendor/reservations/${id}/confirm`, {}),
    rejected: () =>
      vendor.post(`/vendor/reservations/${id}/reject`, { reason: 'Race test reject' }),
    cancelled: () =>
      customer.post(`/customer/reservations/${reference}/cancel`, { reason: 'Race test' }),
  });

  async function pendingReservation(customer, slot) {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const booked = await expectStatus(
      book(
        customer,
        selection({
          items: [{ equipment: stock.equipment.slug, quantity: 1 }],
          startAt: at(slot),
          endAt: at(slot + 10),
        }),
      ),
      201,
    );
    const { reference } = booked.body.reservation;
    const id = (await Reservation.findOne({ reference }))._id;
    return { id, reference };
  }

  /** Every recorded step follows the previous one and is an allowed transition. */
  function expectValidHistory(history) {
    for (let i = 1; i < history.length; i += 1) {
      expect(history[i].from).toBe(history[i - 1].to);
      expect(RESERVATION_TRANSITIONS[history[i].from] ?? []).toContain(history[i].to);
    }
    expect(history.filter((h) => h.from === 'pending_confirmation')).toHaveLength(1);
  }

  const CONTROLLED = [
    {
      first: 'confirmed',
      // cancel retries after the confirm committed and cancels the confirmed reservation
      expected: { confirmed: 200, rejected: 409, cancelled: 200 },
      history: ['pending_confirmation', 'confirmed', 'cancelled'],
    },
    {
      first: 'rejected',
      expected: { confirmed: 409, rejected: 200, cancelled: 409 },
      history: ['pending_confirmation', 'rejected'],
    },
    {
      first: 'cancelled',
      expected: { confirmed: 409, rejected: 409, cancelled: 200 },
      history: ['pending_confirmation', 'cancelled'],
    },
  ];

  it.each(CONTROLLED)(
    'confirm vs reject vs cancel, all overlapping, $first commits first: deterministic outcome',
    async ({ first, expected, history }) => {
      const customer = await signedIn(app, 'customer');
      const slot = 1200 + CONTROLLED.findIndex((c) => c.first === first) * 30;
      const { id, reference } = await pendingReservation(customer, slot);
      const requests = transitionRequests(customer, id, reference);
      const order = [first, ...Object.keys(requests).filter((k) => k !== first)];
      const gate = gateTransitionWrites(order);
      let results;
      try {
        const names = Object.keys(requests);
        const responses = await Promise.all([...names.map((n) => requests[n]()), gate.done]);
        results = Object.fromEntries(names.map((n, i) => [n, responses[i]]));
      } finally {
        gate.restore();
      }
      for (const [name, status] of Object.entries(expected)) {
        expect(results[name].status, `${name}: ${JSON.stringify(results[name].body)}`).toBe(status);
        if (status === 409) expect(results[name].body.error.code).toBe('INVALID_STATUS_TRANSITION');
      }
      const doc = await Reservation.findById(id).lean();
      expect(doc.statusHistory.map((h) => h.to)).toEqual(history);
      expectValidHistory(doc.statusHistory);
    },
    60_000,
  );

  it('confirm vs reject vs cancel, free-running race: one transition out of pending', async () => {
    const customer = await signedIn(app, 'customer');
    for (let rep = 0; rep < REPETITIONS; rep += 1) {
      const { id, reference } = await pendingReservation(customer, 1300 + rep * 30);
      const requests = transitionRequests(customer, id, reference);
      const names = Object.keys(requests);
      const responses = await Promise.all(names.map((n) => requests[n]()));
      const results = Object.fromEntries(names.map((n, i) => [n, responses[i]]));
      expectOnlyConflictOutcomes(responses, [200]);
      const doc = await Reservation.findById(id).lean();
      // Every successful request is exactly one recorded transition (no lost or doubled write).
      expect(doc.statusHistory).toHaveLength(1 + count(responses, 200));
      expectValidHistory(doc.statusHistory);
      // A rejection is final: nothing else can also have succeeded.
      if (results.rejected.status === 200) expect(count(responses, 200)).toBe(1);
      // Two successes only as the legitimate sequence confirm → cancel.
      if (count(responses, 200) === 2) {
        expect(doc.statusHistory.map((h) => h.to).slice(1)).toEqual(['confirmed', 'cancelled']);
      }
      expect(count(responses, 200)).toBeGreaterThanOrEqual(1);
    }
  }, 120_000);

  it('sequential transitions stay valid: confirm then cancel succeeds, reject then cancel does not', async () => {
    const customer = await signedIn(app, 'customer');
    const a = await pendingReservation(customer, 1500);
    const ra = transitionRequests(customer, a.id, a.reference);
    await expectStatus(ra.confirmed(), 200);
    await expectStatus(ra.cancelled(), 200);
    const docA = await Reservation.findById(a.id).lean();
    expect(docA.statusHistory.map((h) => h.to)).toEqual([
      'pending_confirmation',
      'confirmed',
      'cancelled',
    ]);

    const b = await pendingReservation(customer, 1530);
    const rb = transitionRequests(customer, b.id, b.reference);
    await expectStatus(rb.rejected(), 200);
    const late = await rb.cancelled();
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('INVALID_STATUS_TRANSITION');
  }, 60_000);
});

/**
 * Controlled synchronization for status races (Batch D). Holds the FIRST status write of
 * each named transition (`$set.status`) until all of them have taken their snapshot read
 * and reached the write, then lets them write one at a time in `order`. Losers then get a
 * WriteConflict and are retried by runTransaction with their normal backoff (retries are
 * not held). No sleeps: ordering comes from promises only.
 */
function gateTransitionWrites(order) {
  const original = Reservation.findOneAndUpdate;
  const pending = new Set(order);
  const arrivals = new Map();
  let allArrived;
  const arrived = new Promise((resolve) => {
    allArrived = resolve;
  });
  const spy = vi.spyOn(Reservation, 'findOneAndUpdate').mockImplementation(function gated(...args) {
    const query = original.apply(this, args);
    const to = args[1]?.$set?.status;
    if (!pending.has(to)) return query;
    pending.delete(to); // first attempt only
    let release;
    const turn = new Promise((resolve) => {
      release = resolve;
    });
    let written;
    const wrote = new Promise((resolve) => {
      written = resolve;
    });
    arrivals.set(to, { release, wrote });
    if (arrivals.size === order.length) allArrived();
    return {
      then(onFulfilled, onRejected) {
        return turn
          .then(() => query.exec())
          .finally(written)
          .then(onFulfilled, onRejected);
      },
    };
  });
  const done = (async () => {
    let timer;
    await Promise.race([
      arrived,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`not every transition reached its write: ${[...pending]}`)),
          20_000,
        );
      }),
    ]).finally(() => clearTimeout(timer));
    for (const to of order) {
      const { release, wrote } = arrivals.get(to);
      release();
      await wrote;
    }
  })();
  return { done, restore: () => spy.mockRestore() };
}

// ---- 3. financial and lifecycle races -------------------------------------------------------

describe('financial races (repeated)', () => {
  it('approving the same damage charge twice concurrently posts it once', async () => {
    const customer = await signedIn(app, 'customer');
    for (let rep = 0; rep < 3; rep += 1) {
      const { id, reservation } = await checkedOutRental(vendor, customer);
      const [unit] = unitIdsOf(reservation);
      await expectStatus(
        vendor.post(`/vendor/reservations/${id}/returns`, returnBody([unit]), idem()),
        200,
      );
      const inspected = await expectStatus(
        vendor.post(`/vendor/reservations/${id}/units/${unit}/inspection`, {
          result: 'fail',
          conditionGrade: 'fair',
          damageDescription: 'Cracked LCD',
          faultDescription: 'LCD does not turn on',
        }),
        201,
      );
      const inspectionId = inspected.body.inspection.id;
      const decide = () =>
        vendor.post(`/vendor/reservations/${id}/inspections/${inspectionId}/charges`, {
          decision: 'charged',
          damageAmount: 7000,
          reason: 'Screen replacement',
        });
      const results = await Promise.all([decide(), decide(), decide()]);
      expectOnlyConflictOutcomes(results, [200]);
      expect(count(results, 200)).toBe(1);
      const damage = await LedgerEntry.find({
        reservation: toId(id),
        type: 'damage_charge',
      }).lean();
      expect(damage).toHaveLength(1);
      expect(damage[0].amount).toBe(7000);
    }
  }, 120_000);

  it('concurrent deposit deductions never exceed the held deposit or the balance', async () => {
    const customer = await signedIn(app, 'customer');
    for (let rep = 0; rep < 3; rep += 1) {
      const { id } = await checkedOutRental(vendor, customer, {
        checkout: { deposit: { amount: 20000, method: 'cash' } },
      });
      const before = (await financeOf(vendor, id)).summary;
      expect(before.depositHeld).toBe(20000);
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          vendor.post(
            `/vendor/reservations/${id}/ledger`,
            { type: 'deposit_deduction', amount: 3000, reason: 'Apply deposit' },
            idem(),
          ),
        ),
      );
      expectOnlyConflictOutcomes(results, [201]);
      const after = (await financeOf(vendor, id)).summary;
      expect(after.totals.deposit_deduction).toBeLessThanOrEqual(Math.min(20000, before.balance));
      expect(after.depositHeld).toBeGreaterThanOrEqual(0);
      expect(after.totals.deposit_deduction).toBe(count(results, 201) * 3000);
    }
  }, 120_000);

  it('the same payment retried concurrently (one Idempotency-Key) is recorded once', async () => {
    const customer = await signedIn(app, 'customer');
    const { id } = await checkedOutRental(vendor, customer);
    const retryKey = key();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        vendor.post(
          `/vendor/reservations/${id}/ledger`,
          { type: 'rental_payment', amount: 1000, method: 'cash' },
          { 'Idempotency-Key': retryKey },
        ),
      ),
    );
    expectOnlyConflictOutcomes(results, [200, 201]);
    const payments = await LedgerEntry.find({
      reservation: toId(id),
      type: 'rental_payment',
    }).lean();
    expect(payments).toHaveLength(1);
  }, 60_000);

  it('two different extensions submitted at once: one extension, one charge', async () => {
    const customer = await signedIn(app, 'customer');
    for (let rep = 0; rep < 3; rep += 1) {
      const { id, reservation } = await checkedOutRental(vendor, customer);
      const endAt = new Date(new Date(reservation.endAt).getTime() + 6 * 3600_000).toISOString();
      // Batch B: customers request extensions; the engine is exercised through the
      // vendor's direct extension (the same transaction as an approved request).
      const quoted = await expectStatus(
        vendor.post(`/vendor/reservations/${id}/extension-quote`, { endAt }),
        200,
      );
      const submit = () =>
        vendor.post(
          `/vendor/reservations/${id}/extend`,
          { endAt, quoteVersion: quoted.body.quote.quoteVersion },
          idem(),
        );
      const results = await Promise.all([submit(), submit(), submit()]);
      expectOnlyConflictOutcomes(results, [200]);
      const doc = await Reservation.findById(id).lean();
      expect(doc.extensions).toHaveLength(1);
      const charges = await LedgerEntry.countDocuments({
        reservation: toId(id),
        type: 'extension_charge',
      });
      expect(charges).toBe(1);
    }
  }, 120_000);

  it('confirmation of a booking racing the retirement of its unit never confirms a retired unit', async () => {
    const customer = await signedIn(app, 'customer');
    for (let rep = 0; rep < 3; rep += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const booked = await expectStatus(
        book(
          customer,
          selection({
            items: [{ equipment: stock.equipment.slug, quantity: 1 }],
            startAt: at(1500 + rep * 30),
            endAt: at(1510 + rep * 30),
          }),
        ),
        201,
      );
      const id = (await Reservation.findOne({ reference: booked.body.reservation.reference }))._id;
      const [confirm, retire] = await Promise.all([
        vendor.post(`/vendor/reservations/${id}/confirm`, {}),
        vendor.post(`/vendor/units/${stock.units[0].id}/status`, { status: 'retired' }),
      ]);
      expectOnlyConflictOutcomes([confirm, retire]);
      const unit = await EquipmentUnit.findById(stock.units[0].id).lean();
      const doc = await Reservation.findById(id).lean();
      expect(unit.status === 'retired' && doc.status === 'confirmed').toBe(false);
    }
  }, 120_000);
});
