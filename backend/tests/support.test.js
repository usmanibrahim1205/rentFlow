/**
 * Support requests: explicit customer submission, ownership, vendor
 * responses, status transitions and Phase 6 in-app notifications.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BusinessEvent, Notification } from '../src/modules/automation/automation.models.js';
import { processEvents } from '../src/modules/automation/worker.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus } from './inventoryHelpers.js';
import { book, selection, stockedEquipment } from './reservationHelpers.js';
import { createAiApp, signInAs } from './aiHelpers.js';

let ctx;
let vendor;
let alice;
let bob;
let alicesRef;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAiApp();
  vendor = await signInAs(ctx.app, 'vendor', 'Shop Staff');
  alice = await signInAs(ctx.app, 'customer', 'Alice Customer');
  bob = await signInAs(ctx.app, 'customer', 'Bob Customer');
  const stock = await stockedEquipment(vendor.api, { units: 1 });
  const res = await expectStatus(
    book(alice.api, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
    201,
  );
  alicesRef = res.body.reservation.reference;
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

const submit = (api, body) => api.post('/customer/support/issues', body);
const issueBody = (extra = {}) => ({
  category: 'damage',
  description: 'The lens hood was cracked when I picked it up.',
  aiSummary: 'Customer reports a cracked lens hood at pickup.',
  ...extra,
});

describe('customer submission and ownership', () => {
  it('creates a request only from an explicit submission, with a reference and history', async () => {
    const res = await expectStatus(submit(alice.api, issueBody({ reservation: alicesRef })), 201);
    expect(res.body.issue).toMatchObject({
      reference: expect.stringMatching(/^SUP-[A-Z2-9]{6}$/),
      category: 'damage',
      status: 'open',
      reservation: alicesRef,
      aiSummary: 'Customer reports a cracked lens hood at pickup.',
      responses: [],
      statusHistory: [{ from: null, to: 'open', by: 'customer' }],
    });
    const event = await BusinessEvent.findOne({ type: 'support.issue_created' }).lean();
    expect(event.data).toMatchObject({ reference: res.body.issue.reference, category: 'damage' });
    expect(JSON.stringify(event.data)).not.toMatch(/cracked/); // no description in events
  });

  it("validates input and refuses another customer's reservation", async () => {
    await expectStatus(submit(alice.api, issueBody({ description: 'short' })), 422);
    await expectStatus(submit(alice.api, issueBody({ category: 'refund_now' })), 422);
    await expectStatus(submit(alice.api, issueBody({ status: 'resolved' })), 422);
    await expectStatus(submit(alice.api, issueBody({ transcript: 'everything' })), 422);
    const theirs = await expectStatus(submit(bob.api, issueBody({ reservation: alicesRef })), 422);
    expect(theirs.body.error.details[0].message).toBe('Reservation not found');
    await expectStatus(submit(vendor.api, issueBody()), 403);
  });

  it('customers see only their own requests', async () => {
    const created = await expectStatus(submit(alice.api, issueBody({ category: 'pickup' })), 201);
    const ref = created.body.issue.reference;
    const mine = await expectStatus(alice.api.get('/customer/support/issues'), 200);
    expect(mine.body.items.map((i) => i.reference)).toContain(ref);
    const theirs = await expectStatus(bob.api.get('/customer/support/issues'), 200);
    expect(theirs.body.items.map((i) => i.reference)).not.toContain(ref);
    await expectStatus(bob.api.get(`/customer/support/issues/${ref}`), 404);
    await expectStatus(alice.api.get('/customer/support/issues/SUP-AAAAAA'), 404);
    await expectStatus(alice.api.get('/customer/support/issues/not-a-ref'), 422);
  });
});

describe('vendor responses, transitions and notifications', () => {
  it('vendor responds; the customer gets an in-app notification and sees the reply', async () => {
    const created = await expectStatus(submit(alice.api, issueBody({ category: 'deposit' })), 201);
    const ref = created.body.issue.reference;
    await processEvents({ env: ctx.env });
    const vendorAlert = await Notification.findOne({
      recipient: vendor.user._id,
      type: 'vendor_support_issue',
      'entity.reference': ref,
    }).lean();
    expect(vendorAlert.link).toBe(`/vendor/support/${ref}`);

    const queue = await expectStatus(vendor.api.get('/vendor/support/issues?status=active'), 200);
    const listed = queue.body.items.find((i) => i.reference === ref);
    expect(listed).toMatchObject({ customer: { name: 'Alice Customer' }, status: 'open' });
    expect(JSON.stringify(listed)).not.toMatch(/@example\.test/);

    const responded = await expectStatus(
      vendor.api.post(`/vendor/support/issues/${ref}/respond`, {
        message: 'We have checked: the deposit is refunded after inspection.',
      }),
      200,
    );
    expect(responded.body.issue).toMatchObject({
      status: 'in_progress',
      responses: [
        { message: 'We have checked: the deposit is refunded after inspection.', by: 'Shop Staff' },
      ],
    });
    await processEvents({ env: ctx.env });
    const note = await Notification.findOne({
      recipient: alice.user._id,
      type: 'support_response',
    }).lean();
    expect(note).toMatchObject({ link: `/account/support/${ref}`, audience: 'customer' });
    const unread = await expectStatus(alice.api.get('/notifications/unread-count'), 200);
    expect(unread.body.unread).toBeGreaterThan(0);

    const seen = await expectStatus(alice.api.get(`/customer/support/issues/${ref}`), 200);
    expect(seen.body.issue.responses).toEqual([
      expect.objectContaining({
        by: 'RentFlow team',
        message: expect.stringContaining('refunded'),
      }),
    ]);
  });

  it('status transitions are validated and recorded, with resolution time', async () => {
    const created = await expectStatus(submit(alice.api, issueBody({ category: 'other' })), 201);
    const ref = created.body.issue.reference;
    const url = `/vendor/support/issues/${ref}/status`;
    await expectStatus(vendor.api.post(url, { status: 'open' }), 409); // already open
    await expectStatus(vendor.api.post(url, { status: 'closed' }), 422);
    const progress = await expectStatus(
      vendor.api.post(url, { status: 'in_progress', note: 'Looking' }),
      200,
    );
    expect(progress.body.issue.resolvedAt).toBeNull();
    const resolved = await expectStatus(vendor.api.post(url, { status: 'resolved' }), 200);
    expect(resolved.body.issue.resolvedAt).not.toBeNull();
    expect(resolved.body.issue.statusHistory.map((h) => h.to)).toEqual([
      'open',
      'in_progress',
      'resolved',
    ]);
    const reopened = await expectStatus(vendor.api.post(url, { status: 'open' }), 200);
    expect(reopened.body.issue.resolvedAt).toBeNull();
    await processEvents({ env: ctx.env });
    const notes = await Notification.find({
      recipient: alice.user._id,
      type: 'support_status',
    }).lean();
    expect(notes.length).toBeGreaterThanOrEqual(3);

    await expectStatus(alice.api.post(url, { status: 'resolved' }), 403);
    await expectStatus(
      alice.api.post(`/vendor/support/issues/${ref}/respond`, { message: 'hi' }),
      403,
    );
  });

  it('support notifications are in-app only and the dashboard counts open requests', async () => {
    const { NotificationJob } = await import('../src/modules/automation/automation.models.js');
    expect(await NotificationJob.countDocuments({ template: /^support_/ })).toBe(0);
    const dashboard = await expectStatus(vendor.api.get('/vendor/dashboard'), 200);
    expect(dashboard.body.counts.openSupportIssues).toBeGreaterThan(0);
  });
});
