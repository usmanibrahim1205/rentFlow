/**
 * Phase 10A — adversarial security tests against the real server.
 *
 * Authentication (tokens, revocation, account state, role authority, hash
 * exposure), cross-customer ownership on every customer-owned resource,
 * input validation / injection resistance, private evidence access, and
 * regressions for the defects confirmed in the audit (see docs/SECURITY-AUDIT.md).
 */
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runTransaction } from '../src/config/transactions.js';
import { processEvents } from '../src/modules/automation/worker.js';
import { Notification, WaitlistEntry } from '../src/modules/automation/automation.models.js';
import { Session } from '../src/modules/auth/session.model.js';
import {
  BusinessSettings,
  getOperationalSettings,
} from '../src/modules/operations/settings.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { resolvePeriod } from '../src/modules/analytics/period.js';
import { AI_TOOLS } from '../src/modules/ai/tools.js';
import { User } from '../src/modules/users/user.model.js';
import { createAiApp, signInAs } from './aiHelpers.js';
import { connectTestDatabase, dropTestDatabase, TEST_SECRETS } from './helpers.js';
import { client, expectStatus, JPEG, PNG } from './inventoryHelpers.js';
import { checkedOutRental, idem, makeOverdue, returnBody, unitIdsOf } from './lifecycleHelpers.js';
import { at, book, insertReservation, selection, stockedEquipment } from './reservationHelpers.js';

let app;
let env;
let cleanup;
let vendor;
let alice; // { api, user }
let bob;
let aliceRental; // checked-out rental of alice
let aliceIssue;
let aliceConversation;
let aliceWaitlist;
let aliceNotification;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, env, cleanup } = await createAiApp());
  vendor = (await signInAs(app, 'vendor')).api;
  alice = await signInAs(app, 'customer', 'Alice Example');
  bob = await signInAs(app, 'customer', 'Bob Example');

  aliceRental = await checkedOutRental(vendor, alice.api);
  aliceRental.reference = aliceRental.reservation.reference;

  // A fully booked item → alice joins its waitlist.
  const scarce = await stockedEquipment(vendor, { units: 1 });
  const period = { startAt: at(200), endAt: at(224) };
  await expectStatus(
    book(
      bob.api,
      selection({ items: [{ equipment: scarce.equipment.slug, quantity: 1 }], ...period }),
    ),
    201,
  );
  aliceWaitlist = (
    await expectStatus(
      alice.api.post(
        '/customer/waitlist',
        selection({ items: [{ equipment: scarce.equipment.slug, quantity: 1 }], ...period }),
      ),
      201,
    )
  ).body.entry;

  aliceIssue = (
    await expectStatus(
      alice.api.post('/customer/support/issues', {
        category: 'other',
        description: 'The camera strap is frayed on my rental.',
        reservation: aliceRental.reference,
      }),
      201,
    )
  ).body.issue;

  aliceConversation = (
    await expectStatus(alice.api.post('/customer/ai/conversations', { title: 'Private' }), 201)
  ).body.conversation;
  await expectStatus(
    alice.api.post(`/customer/ai/conversations/${aliceConversation.id}/messages`, {
      text: 'My private question about lenses',
    }),
    200,
  );

  await processEvents({ env });
  aliceNotification = await Notification.findOne({ recipient: alice.user._id }).lean();
});

afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

// ---- authentication ------------------------------------------------------------------

describe('authentication', () => {
  const sessionCookie = (api) =>
    api.agent.jar.getCookie('rf_session', { domain: '127.0.0.1', path: '/', script: false })?.value;

  const asCookie = (token) =>
    request(app).get('/api/v1/auth/me').set('Cookie', `rf_session=${token}`);

  it('rejects tokens with a wrong signature, "none" algorithm, wrong audience or expiry', async () => {
    const session = await Session.create({
      user: alice.user._id,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    const claims = { sid: session.id };
    const base = { subject: alice.user.id, issuer: 'rentflow-api', audience: 'rentflow-web' };
    const good = jwt.sign(claims, TEST_SECRETS.JWT_SECRET, { ...base, expiresIn: 600 });
    expect((await asCookie(good)).status).toBe(200);

    const forged = [
      jwt.sign(claims, 'another-secret-another-secret-another-secret', { ...base, expiresIn: 600 }),
      jwt.sign(claims, null, { ...base, algorithm: 'none' }),
      jwt.sign(claims, TEST_SECRETS.JWT_SECRET, { ...base, audience: 'other', expiresIn: 600 }),
      jwt.sign(claims, TEST_SECRETS.JWT_SECRET, { ...base, issuer: 'other', expiresIn: 600 }),
      jwt.sign(
        { ...claims, exp: Math.floor(Date.now() / 1000) - 10 },
        TEST_SECRETS.JWT_SECRET,
        base,
      ),
      // HS512 with the right secret: algorithm is pinned to HS256.
      jwt.sign(claims, TEST_SECRETS.JWT_SECRET, { ...base, algorithm: 'HS512', expiresIn: 600 }),
      // Valid signature, but the subject is someone else than the session owner.
      jwt.sign(claims, TEST_SECRETS.JWT_SECRET, {
        ...base,
        subject: bob.user.id,
        expiresIn: 600,
      }),
    ];
    for (const token of forged) expect((await asCookie(token)).status).toBe(401);
  });

  it('a token whose server session expired or was deleted is refused', async () => {
    const session = await Session.create({
      user: alice.user._id,
      expiresAt: new Date(Date.now() - 1000),
    });
    const token = jwt.sign({ sid: session.id }, TEST_SECRETS.JWT_SECRET, {
      subject: alice.user.id,
      issuer: 'rentflow-api',
      audience: 'rentflow-web',
      expiresIn: 600,
    });
    expect((await asCookie(token)).status).toBe(401);
  });

  it('logout revokes the session: replaying the old cookie is refused', async () => {
    const { api } = await signInAs(app, 'customer');
    const token = sessionCookie(api);
    expect(token).toBeTruthy();
    expect((await asCookie(token)).status).toBe(200);
    await expectStatus(api.post('/auth/logout', {}), 204);
    expect((await asCookie(token)).status).toBe(401);
  });

  it('signing in again revokes the previous session of that browser', async () => {
    const { api, email } = await signInAs(app, 'customer');
    const first = sessionCookie(api);
    await expectStatus(
      api.post('/auth/login', { email, password: 'correct horse battery staple' }),
      200,
    );
    expect(sessionCookie(api)).not.toBe(first);
    expect((await asCookie(first)).status).toBe(401);
  });

  it('disabled and deleted accounts lose access immediately', async () => {
    const disabled = await signInAs(app, 'customer');
    await User.updateOne({ _id: disabled.user._id }, { $set: { status: 'disabled' } });
    expect((await disabled.api.get('/customer/reservations')).status).toBe(401);

    const deleted = await signInAs(app, 'customer');
    await User.deleteOne({ _id: deleted.user._id });
    expect((await deleted.api.get('/users/me')).status).toBe(401);
  });

  it('roles come from the database on every request (demotion takes effect at once)', async () => {
    const staff = await signInAs(app, 'vendor');
    expect((await staff.api.get('/vendor/access')).status).toBe(200);
    await User.updateOne({ _id: staff.user._id }, { $set: { role: 'customer' } });
    expect((await staff.api.get('/vendor/access')).status).toBe(403);
  });

  it('public registration cannot create a vendor, and portals cannot be crossed', async () => {
    const api = client(app);
    const res = await api.post('/auth/register', {
      fullName: 'Mallory',
      email: 'mallory@example.test',
      password: 'long enough password',
      role: 'vendor',
    });
    expect(res.status).toBe(422);
    expect(await User.exists({ email: 'mallory@example.test' })).toBeNull();

    const login = await api.post('/auth/login', {
      email: alice.user.email,
      password: 'correct horse battery staple',
      portal: 'vendor',
    });
    expect(login.status).toBe(401);
    expect(login.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('stores Argon2id hashes with the documented parameters and never exposes them', async () => {
    const stored = await User.findById(alice.user._id).select('+passwordHash').lean();
    expect(stored.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);

    const fresh = client(app);
    const responses = [
      await fresh.post('/auth/register', {
        fullName: 'Hash Probe',
        email: 'hash-probe@example.test',
        password: 'long enough password',
      }),
      await fresh.get('/auth/me'),
      await fresh.get('/users/me'),
      await fresh.patch('/users/me', { fullName: 'Hash Probe Two' }),
      await fresh.get('/users/me/preferences'),
      await vendor.get('/vendor/support/issues'),
      await vendor.get(`/vendor/reservations/${aliceRental.id}`),
      await vendor.get('/vendor/automation/jobs'),
    ];
    for (const res of responses) {
      expect(res.status).toBeLessThan(300);
      const text = JSON.stringify(res.body);
      expect(text).not.toMatch(/passwordHash|\$argon2/);
    }
  });
});

// ---- cross-customer ownership ------------------------------------------------------------

describe('cross-customer authorization (bob attacks alice)', () => {
  it('cannot read, cancel, extend or see charges of another customer’s reservation', async () => {
    const ref = aliceRental.reference;
    const attempts = [
      bob.api.get(`/customer/reservations/${ref}`),
      bob.api.get(`/customer/reservations/${ref}/charges`),
      bob.api.post(`/customer/reservations/${ref}/cancel`, { reason: 'mine now' }),
      bob.api.post(`/customer/reservations/${ref}/extension-quote`, {
        endAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
      }),
      bob.api.post(
        `/customer/reservations/${ref}/extension-requests`,
        { endAt: new Date(Date.now() + 48 * 3600_000).toISOString(), quoteVersion: 'a'.repeat(64) },
        idem(),
      ),
      bob.api.get(`/customer/reservations/${ref}/extension-requests`),
    ];
    for (const res of await Promise.all(attempts)) {
      expect(res.status, JSON.stringify(res.body)).toBe(404);
    }
    const list = await expectStatus(bob.api.get('/customer/reservations?status=all&limit=50'), 200);
    expect(list.body.items.map((r) => r.reference)).not.toContain(ref);
    const doc = await Reservation.findById(aliceRental.id).lean();
    expect(doc.status).toBe('active');
    expect(doc.extensions).toHaveLength(0);
  });

  it('cannot read or cancel another customer’s waitlist entry', async () => {
    expect((await bob.api.get(`/customer/waitlist/${aliceWaitlist.id}`)).status).toBe(404);
    expect((await bob.api.post(`/customer/waitlist/${aliceWaitlist.id}/cancel`, {})).status).toBe(
      404,
    );
    const list = await expectStatus(bob.api.get('/customer/waitlist?status=all'), 200);
    expect(list.body.items.map((e) => e.id)).not.toContain(aliceWaitlist.id);
    expect((await WaitlistEntry.findById(aliceWaitlist.id).lean()).status).toBe('waiting');
  });

  it('cannot read another customer’s support issue or attach their reservation', async () => {
    expect((await bob.api.get(`/customer/support/issues/${aliceIssue.reference}`)).status).toBe(
      404,
    );
    const list = await expectStatus(bob.api.get('/customer/support/issues'), 200);
    expect(list.body.items.map((i) => i.reference)).not.toContain(aliceIssue.reference);
    const linked = await bob.api.post('/customer/support/issues', {
      category: 'other',
      description: 'Trying to attach somebody else’s booking.',
      reservation: aliceRental.reference,
    });
    expect(linked.status).toBe(422);
  });

  it('cannot read, message or delete another customer’s AI conversation', async () => {
    const id = aliceConversation.id;
    expect((await bob.api.get(`/customer/ai/conversations/${id}`)).status).toBe(404);
    expect(
      (await bob.api.post(`/customer/ai/conversations/${id}/messages`, { text: 'hello' })).status,
    ).toBe(404);
    expect((await bob.api.delete(`/customer/ai/conversations/${id}`)).status).toBe(404);
    const list = await expectStatus(bob.api.get('/customer/ai/conversations'), 200);
    expect(list.body.items.map((c) => c.id)).not.toContain(id);
    const own = await expectStatus(alice.api.get(`/customer/ai/conversations/${id}`), 200);
    expect(own.body.messages.length).toBeGreaterThan(0);
  });

  it('cannot read or mark another user’s notifications', async () => {
    expect(aliceNotification).toBeTruthy();
    const res = await bob.api.post(`/notifications/${aliceNotification._id}/read`, {});
    expect(res.status).toBe(404);
    const list = await expectStatus(bob.api.get('/notifications?limit=50'), 200);
    expect(list.body.items.map((n) => n.id)).not.toContain(String(aliceNotification._id));
    await expectStatus(bob.api.post('/notifications/read-all', {}), 200);
    expect((await Notification.findById(aliceNotification._id).lean()).readAt).toBeNull();
  });

  it('cannot smuggle another customer id into request bodies (strict schemas)', async () => {
    const stock = await stockedEquipment(vendor);
    const body = selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] });
    const quoted = await expectStatus(bob.api.post('/catalog/quotes', body), 200);
    for (const extra of [
      { customer: alice.user.id },
      { status: 'confirmed' },
      { pricing: { totalPayable: 1 } },
      { allocatedUnits: [stock.units[0].id] },
      { holdExpiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() },
    ]) {
      const res = await bob.api.post(
        '/customer/reservations',
        { ...body, quoteVersion: quoted.body.quote.quoteVersion, ...extra },
        idem(),
      );
      expect(res.status, JSON.stringify(extra)).toBe(422);
    }
    const created = await bob.api.post(
      '/customer/reservations',
      { ...body, quoteVersion: quoted.body.quote.quoteVersion },
      idem(),
    );
    expect(created.status).toBe(201);
    // The server price, not anything the client could send.
    expect(created.body.reservation.pricing.totalPayable).toBe(
      quoted.body.quote.pricing.totalPayable,
    );
  });

  it('a customer profile update only ever touches their own record', async () => {
    const res = await bob.api.patch('/users/me', { fullName: 'Bob Renamed', _id: alice.user.id });
    expect(res.status).toBe(422);
    await expectStatus(bob.api.patch('/users/me', { fullName: 'Bob Renamed' }), 200);
    expect((await User.findById(alice.user._id).lean()).fullName).toBe('Alice Example');
  });
});

// ---- input validation and injection --------------------------------------------------------

describe('input validation and injection resistance', () => {
  it('refuses NoSQL operator objects in bodies and query strings', async () => {
    const anon = client(app);
    const login = await anon.post('/auth/login', {
      email: { $gt: '' },
      password: { $ne: null },
    });
    expect(login.status).toBe(422);

    // Express 5's "simple" query parser never builds nested objects: `status[$ne]`
    // is a literal key that the schema ignores, so the default filter applies.
    const plain = await expectStatus(alice.api.get('/customer/reservations?status=all'), 200);
    for (const url of [
      '/customer/reservations?status[$ne]=cancelled',
      '/customer/reservations?page[$gt]=0',
      '/customer/reservations?status[$in][]=active',
    ]) {
      const res = await expectStatus(alice.api.get(url), 200);
      expect(res.body.pagination.total, url).toBe(plain.body.pagination.total);
    }
    const allVendor = await expectStatus(vendor.get('/vendor/reservations?limit=100'), 200);
    const smuggled = await expectStatus(
      vendor.get('/vendor/reservations?search[$regex]=.*&limit=100'),
      200,
    );
    expect(smuggled.body.pagination.total).toBe(allVendor.body.pagination.total);
    // Repeated parameters arrive as arrays and are refused by the schemas.
    for (const url of [
      '/vendor/reservations?status=active&status=completed',
      '/vendor/reservations?search=a&search=b',
      '/vendor/equipment?sort=name&sort=newest',
      '/vendor/maintenance?status=open&status=completed',
    ]) {
      expect((await vendor.get(url)).status, url).toBe(422);
    }
  });

  it('treats search text literally (regex metacharacters are escaped, no ReDoS)', async () => {
    const started = Date.now();
    const evil = encodeURIComponent('(a+)+$'.repeat(10));
    const res = await vendor.get(`/vendor/reservations?search=${evil}`);
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
    const dotStar = await vendor.get('/vendor/equipment?search=.*');
    expect(dotStar.status).toBe(200);
    expect(dotStar.body.items).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('rejects prototype-pollution keys and unknown fields', async () => {
    const token = (await alice.api.agent.get('/api/v1/auth/csrf')).body.csrfToken;
    for (const raw of [
      '{"fullName":"Alice Example","__proto__":{"role":"vendor"}}',
      '{"fullName":"Alice Example","constructor":{"prototype":{"role":"vendor"}}}',
    ]) {
      const res = await alice.api.agent
        .patch('/api/v1/users/me')
        .set('X-CSRF-Token', token)
        .set('Content-Type', 'application/json')
        .send(raw);
      expect(res.status).toBe(422);
    }
    expect({}.role).toBeUndefined();
    expect((await User.findById(alice.user._id).lean()).role).toBe('customer');
  });

  it('answers malformed JSON with 400 and oversized bodies with 413', async () => {
    const token = (await alice.api.agent.get('/api/v1/auth/csrf')).body.csrfToken;
    const malformed = await alice.api.agent
      .patch('/api/v1/users/me')
      .set('X-CSRF-Token', token)
      .set('Content-Type', 'application/json')
      .send('{"fullName": ');
    expect(malformed.status).toBe(400);
    expect(JSON.stringify(malformed.body)).not.toMatch(/at JSON\.parse|node_modules/);

    const big = await alice.api.post('/customer/support/issues', {
      category: 'other',
      description: 'x'.repeat(150_000),
    });
    expect(big.status).toBe(413);
  });

  it('rejects invalid identifiers, enums, numbers and dates before doing any work', async () => {
    const cases = [
      [vendor, 'get', '/vendor/reservations/not-an-id'],
      [vendor, 'get', '/vendor/reservations?sort=__proto__'],
      [vendor, 'get', '/vendor/reservations?limit=100000'],
      [vendor, 'get', '/vendor/reservations?page=1e9'],
      [vendor, 'get', '/vendor/reservations?from=2026-02-30'],
      [vendor, 'get', '/vendor/calendar?equipment=zzz&from=2026-01-01'],
      [alice.api, 'get', '/customer/reservations/RF-..%2F..'],
    ];
    for (const [api, method, url] of cases) {
      expect((await api[method](url)).status, url).toBe(422);
    }

    const stock = await stockedEquipment(vendor);
    const item = [{ equipment: stock.equipment.slug, quantity: 1 }];
    const bad = [
      { startAt: '2027-01-01', endAt: '2027-01-02', items: item }, // no time / offset
      { startAt: at(10).toISOString(), endAt: at(5).toISOString(), items: item },
      { startAt: at(10).toISOString(), endAt: at(10).toISOString(), items: item },
      { ...selection({ items: [{ equipment: stock.equipment.slug, quantity: 0 }] }) },
      { ...selection({ items: [{ equipment: stock.equipment.slug, quantity: 1.5 }] }) },
      { ...selection({ items: [{ equipment: stock.equipment.slug, quantity: '1' }] }) },
      { ...selection({ items: [{ equipment: stock.equipment.slug, quantity: 1e308 }] }) },
      { startAt: 'not a date', endAt: at(5).toISOString(), items: item },
      { ...selection({ startAt: new Date(Date.now() - 3600_000), items: item }) },
      { ...selection({ startAt: at(0), endAt: at(24 * 91), items: item }) },
    ];
    for (const body of bad) {
      expect((await client(app).post('/catalog/quotes', body)).status, JSON.stringify(body)).toBe(
        422,
      );
    }
  });

  it('refuses invalid money amounts on the ledger', async () => {
    for (const amount of [-1, 0, 1.5, '100', 1e12, Number.MAX_SAFE_INTEGER + 2]) {
      const res = await vendor.post(
        `/vendor/reservations/${aliceRental.id}/ledger`,
        { type: 'rental_payment', amount, method: 'cash' },
        idem(),
      );
      expect(res.status, String(amount)).toBe(422);
    }
  });
});

// ---- private evidence -----------------------------------------------------------------------

describe('private inspection evidence', () => {
  let evidenceKey;

  beforeAll(async () => {
    const [unit] = unitIdsOf(aliceRental.reservation);
    const res = await expectStatus(
      vendor.upload(
        `/vendor/reservations/${aliceRental.id}/units/${unit}/evidence?stage=checkout`,
        JPEG,
        'photo.jpg',
        'image/jpeg',
      ),
      201,
    );
    evidenceKey = res.body.reservation.allocations[0].evidence.at(-1).key;
    expect(evidenceKey).toMatch(/\.jpg$/);
  });

  it('is served only to vendors, with no-store and nosniff headers', async () => {
    const ok = await vendor.get(`/vendor/evidence/${evidenceKey}`);
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect((await alice.api.get(`/vendor/evidence/${evidenceKey}`)).status).toBe(403);
    expect((await request(app).get(`/api/v1/vendor/evidence/${evidenceKey}`)).status).toBe(401);
  });

  it('is never reachable through static file serving or path manipulation', async () => {
    for (const url of [
      `/uploads/evidence/${evidenceKey}`,
      `/uploads/equipment/../evidence/${evidenceKey}`,
      `/uploads/equipment/..%2Fevidence%2F${evidenceKey}`,
    ]) {
      expect((await request(app).get(url)).status, url).toBe(404);
    }
    for (const key of ['..%2F..%2Fpackage.json', `${evidenceKey}%00.png`, 'x.jpg']) {
      expect([404, 422], key).toContain((await vendor.get(`/vendor/evidence/${key}`)).status);
    }
    // A well-formed key that is not recorded on any reservation.
    const unknown = await vendor.get('/vendor/evidence/00000000-0000-4000-8000-000000000000.jpg');
    expect(unknown.status).toBe(404);
  });

  it('only accepts real images, for units of that reservation, at the right stage', async () => {
    const [unit] = unitIdsOf(aliceRental.reservation);
    const url = (stage, unitId = unit) =>
      `/vendor/reservations/${aliceRental.id}/units/${unitId}/evidence?stage=${stage}`;
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    expect((await vendor.upload(url('return'), svg, 'x.png', 'image/png')).status).toBe(415);
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    expect((await vendor.upload(url('return'), html, 'x.jpg', 'image/jpeg')).status).toBe(415);
    // Inspection evidence before the unit is returned.
    expect((await vendor.upload(url('inspection'), PNG)).status).toBe(409);
    // A unit that belongs to a different reservation.
    const other = await stockedEquipment(vendor);
    expect((await vendor.upload(url('return', other.units[0].id), PNG)).status).toBe(404);
  });
});

// ---- AI capability boundary ---------------------------------------------------------------------

describe('AI tool catalogue', () => {
  // prepareRentalRequest only records a proposal: a reservation exists only after the customer
  // presses Confirm (a separate CSRF-protected route the model cannot call). planEvent (Batch D)
  // only stores a priced ESTIMATE; turning it into a proposal is the customer's own request.
  it('the customer model can only call read-only tools (no booking, payment or status tool exists)', () => {
    expect(AI_TOOLS.map((t) => t.name).sort()).toEqual(
      [
        'calculateQuote',
        'checkAvailability',
        'compareEquipment',
        'findEventEquipment',
        'getEquipmentDetails',
        'getExtensionQuote',
        'getMyRentalDetails',
        'getMyReservations',
        'getMyWaitlist',
        'getMyAccount',
        // Batch E: read-only document list, declared on WhatsApp (linked chats) only.
        'getMyDocuments',
        'getRentalPolicies',
        'planEvent',
        'prepareRentalRequest',
        'listCategories',
        'searchEquipment',
        'searchPackages',
        // Batch AI-1 (web only): these PREPARE confirmation cards; nothing changes until the
        // customer clicks Confirm, and execution re-checks ownership and every business rule.
        'prepareRentalAction',
        'prepareRepeatRental',
        'findSubstitutes',
      ].sort(),
    );
    for (const tool of AI_TOOLS) {
      expect(tool.name).not.toMatch(/create|update|delete|cancel|confirm|charge|pay|extend$|set/i);
    }
  });
});

// ---- late fees through the real return workflow ------------------------------------------------

describe('late fees (deductible 30-minute grace, Rs 100 per started hour per unit)', () => {
  // Lateness values sit well inside each band: the test's own runtime adds seconds.
  for (const [minutesLate, expected] of [
    [20, 0],
    [60, 100],
    [110, 200],
  ]) {
    it(`${minutesLate} min late → Rs ${expected}, finalised once on return`, async () => {
      const { id, reservation } = await checkedOutRental(vendor, alice.api);
      await makeOverdue(id, minutesLate);
      const units = unitIdsOf(reservation);
      const retry = idem();
      const first = await vendor.post(
        `/vendor/reservations/${id}/returns`,
        returnBody(units),
        retry,
      );
      expect(first.status).toBe(200);
      const replay = await vendor.post(
        `/vendor/reservations/${id}/returns`,
        returnBody(units),
        retry,
      );
      expect(replay.body.replayed).toBe(true);
      const fees = await LedgerEntry.find({ reservation: id, type: 'late_fee' }).lean();
      expect(fees.reduce((s, e) => s + e.amount, 0)).toBe(expected);
      expect(fees.length).toBe(expected > 0 ? 1 : 0);
    });
  }

  it('partial returns charge each unit by its own return time; the policy snapshot is used', async () => {
    const { id, reservation } = await checkedOutRental(vendor, alice.api, { units: 2 });
    const [first, second] = unitIdsOf(reservation);
    await makeOverdue(id, 20); // within grace
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody([first]), idem()),
      200,
    );
    // Changing the shop policy now must not affect this rental (snapshotted at confirmation).
    const settings = (await vendor.get('/vendor/settings/operations')).body.settings;
    await expectStatus(
      vendor.put('/vendor/settings/operations', {
        version: settings.version,
        turnaroundMinutes: settings.turnaroundMinutes,
        lateFee: { graceMinutes: 0, hourlyFeePerUnit: 999 },
      }),
      200,
    );
    await makeOverdue(id, 110);
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody([second]), idem()),
      200,
    );
    const fees = await LedgerEntry.find({ reservation: id, type: 'late_fee' }).lean();
    expect(fees.map((f) => f.amount)).toEqual([200]);
    expect(String(fees[0].allocation)).toBe(
      String(reservation.allocations.find((a) => a.unit.id === second).id),
    );
    await expectStatus(
      vendor.put('/vendor/settings/operations', {
        version: settings.version + 1,
        turnaroundMinutes: settings.turnaroundMinutes,
        lateFee: settings.lateFee,
      }),
      200,
    );
  });
});

describe('Asia/Karachi business periods (independent of the machine time zone)', () => {
  it('resolves months and day boundaries at Pakistan midnight (UTC+5)', () => {
    // 2026-03-01 20:00 UTC is already 2 March 01:00 in Karachi.
    const now = new Date('2026-03-01T20:00:00Z');
    const month = resolvePeriod({ preset: 'month' }, now);
    expect(month.from).toBe('2026-03-01');
    expect(month.to).toBe('2026-03-02');
    expect(month.start.toISOString()).toBe('2026-02-28T19:00:00.000Z');
    expect(month.end.toISOString()).toBe('2026-03-02T19:00:00.000Z');
    // Year boundary and a leap day.
    const custom = resolvePeriod(
      { preset: 'custom', from: '2027-12-31', to: '2028-02-29' },
      new Date('2028-03-01T00:00:00Z'),
    );
    expect(custom.days).toBe(61);
    expect(custom.start.toISOString()).toBe('2027-12-30T19:00:00.000Z');
    expect(custom.end.toISOString()).toBe('2028-02-29T19:00:00.000Z');
    expect(custom.previous.to).toBe('2027-12-30');
  });
});

// ---- regressions for confirmed defects --------------------------------------------------------

describe('regression: impossible calendar dates in analytics periods (SEC-10A-01)', () => {
  it('refuses 2026-02-31 instead of silently rolling over into March', async () => {
    for (const [from, to] of [
      ['2026-02-01', '2026-02-31'],
      ['2026-04-31', '2026-05-10'],
      ['2025-02-29', '2025-03-05'],
    ]) {
      const res = await vendor.get(
        `/vendor/analytics/overview?preset=custom&from=${from}&to=${to}`,
      );
      expect(res.status, `${from}..${to}`).toBe(422);
    }
    const leap = await vendor.get(
      '/vendor/analytics/overview?preset=custom&from=2024-02-29&to=2024-03-01',
    );
    expect(leap.status).toBe(200);
  });

  it('refuses impossible unit acquisition dates', async () => {
    const stock = await stockedEquipment(vendor);
    const res = await vendor.patch(`/vendor/units/${stock.units[0].id}`, {
      acquiredOn: '2025-02-30',
    });
    expect(res.status).toBe(422);
  });
});

describe('regression: first use of operational settings inside a transaction (BIZ-10A-01)', () => {
  it('returns the settings even when the defaults are created after the snapshot began', async () => {
    await BusinessSettings.deleteMany({});
    const settings = await runTransaction(async (session) => {
      await Reservation.findOne({}).session(session); // establishes the snapshot
      return getOperationalSettings(session);
    });
    expect(settings?.turnaroundMinutes).toBe(60);
  });

  it('confirming a booking on a database without settings succeeds (no 500)', async () => {
    await BusinessSettings.deleteMany({});
    const stock = await stockedEquipment(vendor);
    const pending = await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: at(500),
      endAt: at(524),
      status: 'pending_confirmation',
      holdExpiresAt: new Date(Date.now() + 30 * 60_000),
      customer: new mongoose.Types.ObjectId(alice.user.id),
    });
    const res = await vendor.post(`/vendor/reservations/${pending._id}/confirm`, {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.reservation.status).toBe('confirmed');
  });
});
