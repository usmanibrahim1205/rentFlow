import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SecurityAuditEvent } from '../src/modules/accountSecurity/accountSecurity.models.js';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { getDeliveryControl } from '../src/modules/automation/control.js';
import { AutomationControl, DeliverySuppression } from '../src/modules/automation/n8n.models.js';
import { User } from '../src/modules/users/user.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { client, expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp, SERVICE_TOKEN } from './automationHelpers.js';

/**
 * Milestone E — the vendor automation console: health, pause/resume, suppression list,
 * audit trail and manual resolution of uncertain sends. Staff only; no secrets in answers.
 */

let ctx;
let vendor;
let customer;
let customerUser;
beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
  vendor = await signedIn(ctx.app, 'vendor');
  customer = await signedIn(ctx.app, 'customer');
  customerUser = await User.findOne({ role: 'customer' }).sort({ createdAt: -1 }).lean();
  await getDeliveryControl(ctx.env);
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

const ROUTES = [
  ['get', '/vendor/automation/health'],
  ['get', '/vendor/automation/suppressions'],
  ['get', '/vendor/automation/audit'],
  ['post', '/vendor/automation/control/pause', { channel: 'all', paused: true }],
  [
    'post',
    `/vendor/automation/jobs/${new mongoose.Types.ObjectId()}/resolve`,
    { resolution: 'received' },
  ],
];

async function uncertainJob() {
  const now = new Date();
  return NotificationJob.create({
    jobKey: `console:${new mongoose.Types.ObjectId()}`,
    template: 'reservation_confirmed',
    channel: 'whatsapp',
    recipient: customerUser._id,
    owner: 'express',
    status: 'uncertain',
    notBefore: now,
    nextAttemptAt: now,
    idempotencyKey: String(new mongoose.Types.ObjectId()),
    attemptCount: 1,
    vars: { reference: 'RF-CONSOLE' },
  });
}

describe('access', () => {
  it('customers and anonymous callers cannot reach the console', async () => {
    const anonymous = client(ctx.app);
    for (const [method, url, body] of ROUTES) {
      const viaCustomer = await customer[method](url, body);
      expect([401, 403]).toContain(viaCustomer.status);
      const viaNobody = await anonymous[method](url, body);
      expect([401, 403]).toContain(viaNobody.status);
    }
    expect((await AutomationControl.findById('delivery').lean()).pause?.all).not.toBe(true);
  });
});

describe('health', () => {
  it('shows controls, schedules, provider/workflow snapshots and live gates — no secrets', async () => {
    const res = await expectStatus(vendor.get('/vendor/automation/health'), 200);
    expect(res.body.control).toMatchObject({
      deliveryOwner: expect.any(String),
      channels: { email: expect.any(Object), whatsapp: expect.any(Object) },
      quietHours: expect.any(Object),
      pacing: { whatsapp: expect.any(Object) },
    });
    expect(res.body.schedules).toEqual({ reminders: 'rentflow', waitlist: 'rentflow' });
    expect(res.body.live).toEqual({
      email: { enabled: false, testRecipients: 0 },
      whatsapp: { enabled: false, testRecipients: 0 },
    });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(SERVICE_TOKEN);
    expect(text).not.toContain(ctx.env.JWT_SECRET);
  });
});

describe('pause and resume', () => {
  it('pauses one channel or everything, records who did it, and never changes anything else', async () => {
    const before = await AutomationControl.findById('delivery').lean();
    const paused = await expectStatus(
      vendor.post('/vendor/automation/control/pause', {
        channel: 'whatsapp',
        paused: true,
        reason: 'Provider incident',
      }),
      200,
    );
    expect(paused.body.control.channels.whatsapp).toMatchObject({
      paused: true,
      deliverable: false,
    });
    const after = await AutomationControl.findById('delivery').lean();
    expect(after.deliveryOwner).toBe(before.deliveryOwner);
    expect(after.eventRouting).toBe(before.eventRouting);
    expect(after.channels.whatsapp.pausedReason).toBe('Provider incident');
    expect(after.history.at(-1).by).toMatch(/^vendor:[a-f\d]{24}$/);

    await expectStatus(
      vendor.post('/vendor/automation/control/pause', { channel: 'all', paused: true }),
      200,
    );
    expect((await AutomationControl.findById('delivery').lean()).pause.all).toBe(true);
    await expectStatus(
      vendor.post('/vendor/automation/control/pause', { channel: 'all', paused: false }),
      200,
    );
    await expectStatus(
      vendor.post('/vendor/automation/control/pause', {
        channel: 'whatsapp',
        paused: false,
      }),
      200,
    );
    // Only pausing is exposed: no owner, routing, audience or live switches.
    const owner = await vendor.post('/vendor/automation/control/pause', {
      channel: 'all',
      paused: false,
      deliveryOwner: 'n8n',
    });
    expect(owner.status).toBe(422);

    const audit = await expectStatus(vendor.get('/vendor/automation/audit?kind=control'), 200);
    expect(audit.body.items[0]).toMatchObject({ by: expect.stringMatching(/^vendor:/) });
    expect(audit.body.items.length).toBeGreaterThanOrEqual(4);
  });
});

describe('suppression list and security audit', () => {
  it('lists suppressed addresses without the address or its hash', async () => {
    await DeliverySuppression.create({
      channel: 'email',
      addressHash: 'f'.repeat(64),
      user: customerUser._id,
      reason: 'hard_bounce',
      provider: 'brevo',
    });
    const res = await expectStatus(
      vendor.get('/vendor/automation/suppressions?channel=email'),
      200,
    );
    expect(res.body.items[0]).toMatchObject({
      channel: 'email',
      reason: 'hard_bounce',
      customer: { name: customerUser.fullName },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/f{64}|addressHash|@/);
  });

  it('shows account-security activity without hashes or secrets', async () => {
    await SecurityAuditEvent.create({
      user: customerUser._id,
      action: 'password_reset_requested',
      outcome: 'info',
      channel: 'email',
      addressHash: 'a'.repeat(64),
      ipHash: 'b'.repeat(64),
      at: new Date(),
      purgeAt: new Date(Date.now() + 86_400_000),
    });
    const res = await expectStatus(vendor.get('/vendor/automation/audit?kind=security'), 200);
    expect(res.body.items[0]).toMatchObject({
      action: 'password_reset_requested',
      customer: { name: customerUser.fullName },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/a{64}|b{64}|Hash/);
  });
});

describe('uncertain sends', () => {
  it('can be closed as received or not received without resending anything', async () => {
    const a = await uncertainJob();
    const received = await expectStatus(
      vendor.post(`/vendor/automation/jobs/${a._id}/resolve`, { resolution: 'received' }),
      200,
    );
    expect(received.body.job).toMatchObject({ status: 'delivered', canResolve: false });
    expect(received.body.job.attempts).toHaveLength(0);
    const stored = await NotificationJob.findById(a._id).lean();
    expect(stored.manualRetries.at(-1)).toMatchObject({ decision: 'resolved_received' });

    const b = await uncertainJob();
    const closed = await expectStatus(
      vendor.post(`/vendor/automation/jobs/${b._id}/resolve`, {
        resolution: 'not_received',
      }),
      200,
    );
    expect(closed.body.job).toMatchObject({
      status: 'failed',
      lastError: { code: 'CLOSED_BY_STAFF' },
    });
    // A second resolution is refused: it is no longer uncertain.
    const again = await expectStatus(
      vendor.post(`/vendor/automation/jobs/${b._id}/resolve`, { resolution: 'received' }),
      409,
    );
    expect(again.body.error.code).toBe('NOT_UNCERTAIN');
  });

  it('a resend of an uncertain job still requires acknowledging the duplicate risk', async () => {
    const job = await uncertainJob();
    const res = await expectStatus(
      vendor.post(`/vendor/automation/jobs/${job._id}/retry`, {}),
      409,
    );
    expect(res.body.error.code).toBe('CONFIRMATION_REQUIRED');
  });

  it('security messages are marked and never offered for resend', async () => {
    const now = new Date();
    await NotificationJob.create({
      jobKey: `security:${new mongoose.Types.ObjectId()}`,
      template: 'account_password_reset',
      channel: 'email',
      recipient: customerUser._id,
      owner: 'express',
      origin: 'security',
      status: 'failed',
      notBefore: now,
      nextAttemptAt: now,
      idempotencyKey: String(new mongoose.Types.ObjectId()),
    });
    const res = await expectStatus(vendor.get('/vendor/automation/jobs?status=failed'), 200);
    const sec = res.body.items.find((j) => j.template === 'account_password_reset');
    expect(sec).toMatchObject({ security: true, canRetry: false });
  });
});
