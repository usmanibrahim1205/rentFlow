import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BusinessEvent, NotificationJob } from '../src/modules/automation/automation.models.js';
import {
  setEventRouting,
  transferDeliveryOwner,
  updateDeliveryControl,
} from '../src/modules/automation/control.js';
import { signIntegrationRequestV2 } from '../src/modules/automation/integrationAuth.js';
import { AutomationControl, DeliverySuppression } from '../src/modules/automation/n8n.models.js';
import { liveSendBlock } from '../src/modules/automation/n8nDelivery.js';
import { policyFor, providerIdempotencyKey } from '../src/modules/automation/providerPolicy.js';
import { processEvents, recoverExpiredJobs } from '../src/modules/automation/worker.js';
import { loadEnv } from '../src/config/env.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { op } from '../src/utils/query.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp, SERVICE_TOKEN } from './automationHelpers.js';
import { book, selection, stockedEquipment } from './reservationHelpers.js';

/**
 * Automation Phase 4 — RentFlow's side of REAL Brevo delivery: the live-send gate (off by
 * default, authorised test recipients only), acceptance vs delivery, no automatic resend of an
 * ambiguous live submission, receipts and suppression. Nothing here contacts Brevo.
 */

const RECEIPTS_TOKEN = 'test-n8n-receipts-token-fedcba9876543210fedcba';
const MINUTE = 60_000;
const BASE = Date.now();
let off; // live sending switched off (the default)
let on; // live sending switched on for one authorised test address
let vendor;
const allowlist = [];
let authorised; // customer whose address is the authorised live test recipient
let other; // allowlisted customer whose address is NOT an authorised live recipient

beforeAll(async () => {
  await connectTestDatabase();
  off = await createAutomationApp({
    DELIVERY_OWNER: 'n8n',
    N8N_RECEIPTS_TOKEN: RECEIPTS_TOKEN,
    N8N_AUTH_FAILURE_LIMIT: '1000',
  });
  vendor = await signedIn(off.app, 'vendor');
  await transferDeliveryOwner('n8n', { env: off.env });
  await setEventRouting('n8n', { env: off.env });
  await updateDeliveryControl(
    {
      quietHours: { enabled: false },
      recipientLimits: { email: { perDay: 100 }, whatsapp: { perDay: 50 } },
    },
    { env: off.env },
  );
  authorised = await newCustomer(off.app);
  other = await newCustomer(off.app);
  on = await createAutomationApp({
    DELIVERY_OWNER: 'n8n',
    N8N_RECEIPTS_TOKEN: RECEIPTS_TOKEN,
    N8N_AUTH_FAILURE_LIMIT: '1000',
    N8N_LIVE_EMAIL_ENABLED: 'true',
    // Mixed case and spaces: the comparison is normalised.
    N8N_LIVE_EMAIL_TEST_RECIPIENTS: ` ${authorised.email.toUpperCase()} , someone@else.example `,
  });
});
afterAll(async () => {
  await dropTestDatabase();
  await off.cleanup();
  await on.cleanup();
});

// ---- helpers ------------------------------------------------------------------------------

function n8n(app, method, path, body, { token = SERVICE_TOKEN } = {}) {
  const url = `/api/v1/integrations/n8n${path}`;
  const raw = body === undefined ? '' : JSON.stringify(body);
  const timestamp = String(Date.now());
  const nonce = randomUUID().replaceAll('-', '');
  const signature = signIntegrationRequestV2(token, {
    timestamp,
    nonce,
    method,
    path: url,
    rawBody: raw,
  });
  const req = request(app)
    [method](url)
    .set('Authorization', `Bearer ${token}`)
    .set('X-RentFlow-Timestamp', timestamp)
    .set('X-RentFlow-Signature-Version', '2')
    .set('X-RentFlow-Nonce', nonce)
    .set('X-RentFlow-Signature', signature);
  return body === undefined ? req : req.set('Content-Type', 'application/json').send(raw);
}

async function newCustomer(app) {
  const api = await signedIn(app, 'customer');
  const user = await User.findOne({ role: 'customer' }).sort({ createdAt: -1, _id: -1 }).lean();
  allowlist.push(String(user._id));
  await updateDeliveryControl(
    { channels: { email: { allowlist }, whatsapp: { allowlist } } },
    { env: off.env },
  );
  return { api, id: user._id, email: user.email };
}

async function isolate() {
  await BusinessEvent.updateMany(
    { 'handoff.state': op({ $in: ['ready', 'claimed'] }) },
    { $set: { 'handoff.state': 'expired' } },
  );
  await NotificationJob.updateMany(
    { status: op({ $in: ['pending', 'retry', 'deferred', 'processing'] }) },
    { $set: { status: 'suppressed' } },
  );
  await AutomationControl.updateOne(
    { _id: 'delivery' },
    {
      $set: {
        'pacing.whatsapp.nextAllowedAt': null,
        'pacing.whatsapp.transportNextAllowedAt': null,
      },
    },
  );
}

/** A claimed, dispatched e-mail for `customer` (what S4 receives). */
async function claimedEmail(app, customer, channels = ['email']) {
  await isolate();
  const stock = await stockedEquipment(vendor, { units: 1 });
  const booked = await expectStatus(
    book(customer.api, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
    201,
  );
  const reservation = await Reservation.findOne({ reference: booked.body.reservation.reference });
  await processEvents({ env: off.env });
  const event = await BusinessEvent.findOne({
    reservation: reservation._id,
    type: 'reservation.created',
  }).lean();
  const claim = await expectStatus(n8n(app, 'post', `/events/${event._id}/claim`, {}), 200);
  await expectStatus(
    n8n(app, 'post', `/events/${event._id}/dispatch`, {
      claimToken: claim.body.item.claimToken,
      template: 'reservation_received',
      templateVersion: '1',
      channels,
    }),
    200,
  );
  const channel = channels[0];
  const res = await expectStatus(
    n8n(app, 'post', '/jobs/claim', {
      limit: 5,
      channels: [channel],
      origin: 'dispatch',
      eventId: String(event._id),
    }),
    200,
  );
  return res.body.items[0];
}

const checkpoint = (app, item, mode, provider = 'brevo') =>
  n8n(app, 'post', `/jobs/${item.jobId}/sending`, {
    claimToken: item.claimToken,
    provider,
    mode,
    executionId: 'exec-p4',
  });
const result = (app, item, body) =>
  n8n(app, 'post', `/jobs/${item.jobId}/result`, {
    claimToken: item.claimToken,
    provider: 'brevo',
    environment: 'live',
    providerHost: 'api.brevo.com',
    templateId: 'reservation_received',
    templateVersion: '1',
    ...body,
  });
const receipt = (app, messageId, status, minutes) =>
  n8n(
    app,
    'post',
    '/receipts',
    {
      provider: 'brevo',
      providerMessageId: messageId,
      status,
      providerEvent: status,
      occurredAt: new Date(BASE + minutes * MINUTE).toISOString(),
    },
    { token: RECEIPTS_TOKEN },
  );

// ---- configuration --------------------------------------------------------------------------

describe('live e-mail configuration', () => {
  it('is off by default and needs an explicit list of valid test recipients', () => {
    expect(testEnv().N8N_LIVE_EMAIL_ENABLED).toBe(false);
    expect(() => testEnv({ N8N_LIVE_EMAIL_ENABLED: 'true' })).toThrow(
      /N8N_LIVE_EMAIL_TEST_RECIPIENTS/,
    );
    expect(() =>
      testEnv({ N8N_LIVE_EMAIL_ENABLED: 'true', N8N_LIVE_EMAIL_TEST_RECIPIENTS: 'not-an-address' }),
    ).toThrow(/N8N_LIVE_EMAIL_TEST_RECIPIENTS/);
    expect(typeof loadEnv).toBe('function');
  });

  it('liveSendBlock: e-mail only, switched on, authorised address only', () => {
    const env = on.env;
    expect(liveSendBlock(off.env, 'email', authorised.email)).toBe('LIVE_DELIVERY_DISABLED');
    // Milestone B: WhatsApp has its own live gate (N8N_LIVE_WHATSAPP_ENABLED, off here).
    expect(liveSendBlock(env, 'whatsapp', '+923001112223')).toBe('LIVE_DELIVERY_DISABLED');
    expect(liveSendBlock(env, 'sms', authorised.email)).toBe('LIVE_CHANNEL_NOT_ALLOWED');
    expect(liveSendBlock(env, 'email', other.email)).toBe('LIVE_RECIPIENT_NOT_AUTHORIZED');
    expect(liveSendBlock(env, 'email', '')).toBe('LIVE_RECIPIENT_NOT_AUTHORIZED');
    expect(liveSendBlock(env, 'email', ` ${authorised.email.toUpperCase()} `)).toBeNull();
  });

  it('allows eligible public delivery only on channels switched on for live sending', () => {
    const env = testEnv({
      N8N_LIVE_RECIPIENT_MODE: 'public',
      N8N_LIVE_EMAIL_ENABLED: 'true',
      N8N_LIVE_WHATSAPP_ENABLED: 'true',
    });
    expect(liveSendBlock(env, 'email', other.email)).toBeNull();
    expect(liveSendBlock(env, 'whatsapp', 'lid:123456789012')).toBeNull();
    expect(liveSendBlock(env, 'whatsapp', '')).toBe('LIVE_RECIPIENT_NOT_AUTHORIZED');
    expect(
      liveSendBlock({ ...env, N8N_LIVE_WHATSAPP_ENABLED: false }, 'whatsapp', '+923001112223'),
    ).toBe('LIVE_DELIVERY_DISABLED');
    expect(() =>
      testEnv({
        N8N_LIVE_RECIPIENT_MODE: 'public',
        N8N_LIVE_EMAIL_TEST_RECIPIENTS: other.email,
      }),
    ).toThrow(/N8N_LIVE_EMAIL_TEST_RECIPIENTS/);
  });
});

// ---- the live-send gate at the checkpoint --------------------------------------------------

describe('live-send gate (pre-send checkpoint)', () => {
  it('refuses a live send while live delivery is switched off (certainly not sent)', async () => {
    const item = await claimedEmail(off.app, authorised);
    const res = await expectStatus(checkpoint(off.app, item, 'live'), 200);
    expect(res.body).toEqual({
      proceed: false,
      status: 'deferred',
      reason: 'LIVE_DELIVERY_DISABLED',
    });
    const job = await NotificationJob.findById(item.jobId).lean();
    expect(job.status).toBe('deferred');
    expect(job.attempts.at(-1).providerCalledAt).toBeFalsy();
  });

  it('refuses an allowlisted customer who is not an authorised live test recipient', async () => {
    const item = await claimedEmail(on.app, other);
    const res = await expectStatus(checkpoint(on.app, item, 'live'), 200);
    expect(res.body).toMatchObject({
      proceed: false,
      status: 'suppressed',
      reason: 'LIVE_RECIPIENT_NOT_AUTHORIZED',
    });
    const job = await NotificationJob.findById(item.jobId).lean();
    expect(job.status).toBe('suppressed');
    expect(job.attempts.every((a) => !a.providerCalledAt)).toBe(true);
  });

  it('refuses live WhatsApp while its own live gate is off (Milestone B), certainly not sent', async () => {
    await User.updateOne(
      { _id: authorised.id },
      {
        $set: {
          phone: '+923001112223',
          phoneVerifiedAt: new Date(),
          'notificationPreferences.whatsappOptIn': true,
          'notificationPreferences.whatsappOptInAt': new Date(),
        },
      },
    );
    const item = await claimedEmail(on.app, authorised, ['whatsapp']);
    const res = await expectStatus(checkpoint(on.app, item, 'live', 'waha'), 200);
    expect(res.body).toMatchObject({ proceed: false, reason: 'LIVE_DELIVERY_DISABLED' });
    const job = await NotificationJob.findById(item.jobId).lean();
    expect(job.attempts.every((a) => !a.providerCalledAt)).toBe(true);
  });

  it('simulated mode is unchanged (idempotent Brevo policy, repeat allowed)', async () => {
    const item = await claimedEmail(on.app, other);
    const go = await expectStatus(checkpoint(on.app, item, 'simulated'), 200);
    expect(go.body).toMatchObject({ proceed: true, mode: 'simulated', idempotent: true });
    const job = await NotificationJob.findById(item.jobId).lean();
    expect(policyFor(job).name).toBe('brevo');
  });
});

// ---- an authorised live send -----------------------------------------------------------------

describe('authorised live send', () => {
  it('proceeds once, is not idempotent, and records acceptance (not delivery)', async () => {
    const item = await claimedEmail(on.app, authorised);
    const go = await expectStatus(checkpoint(on.app, item, 'live'), 200);
    expect(go.body).toMatchObject({
      proceed: true,
      provider: 'brevo',
      mode: 'live',
      idempotent: false,
    });
    expect(go.body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/); // still sent to Brevo as a header
    let job = await NotificationJob.findById(item.jobId).lean();
    expect(job.idempotencyProvider).toBe('brevo_live');
    expect(job.attempts.at(-1)).toMatchObject({ provider: 'brevo', idempotentProvider: false });
    expect(go.body.idempotencyKey).toBe(providerIdempotencyKey(job, 'brevo'));

    // A second checkpoint for the same claim (e.g. an n8n node retry) is refused.
    const again = await checkpoint(on.app, item, 'live');
    expect(again.status).toBe(409);
    // …also when it pretends to be simulated.
    expect((await checkpoint(on.app, item, 'simulated')).status).toBe(409);

    const messageId = `${randomUUID()}@smtp-relay.mailin.fr`;
    const done = await expectStatus(
      result(on.app, item, { outcome: 'delivered', providerMessageId: messageId }),
      200,
    );
    expect(done.body).toEqual({ accepted: true, duplicate: false, status: 'delivered' });
    job = await NotificationJob.findById(item.jobId).lean();
    expect(job).toMatchObject({
      provider: 'brevo',
      providerMessageId: messageId,
      environment: 'live',
      providerStatus: { state: 'accepted', rank: 1 },
      confirmedDeliveredAt: null,
    });

    // Duplicate result: recognised, nothing changes.
    const dup = await expectStatus(
      result(on.app, item, { outcome: 'delivered', providerMessageId: messageId }),
      200,
    );
    expect(dup.body).toMatchObject({ accepted: false, duplicate: true });

    // Webhook: delivered, then a late (out-of-order) deferred and a repeat.
    await expectStatus(receipt(on.app, messageId, 'delivered', 2), 200);
    await expectStatus(receipt(on.app, messageId, 'deferred', 1), 200);
    const repeat = await expectStatus(receipt(on.app, messageId, 'delivered', 2), 200);
    expect(repeat.body).toEqual({ accepted: false, duplicate: true });
    job = await NotificationJob.findById(item.jobId).lean();
    expect(job.providerStatus.state).toBe('delivered');
    expect(job.confirmedDeliveredAt).toBeTruthy();
  });

  it('a receipt for an unknown message is kept, unmatched, and harms nothing', async () => {
    const res = await expectStatus(receipt(on.app, `${randomUUID()}@relay`, 'delivered', 0), 200);
    expect(res.body).toEqual({ accepted: true, duplicate: false, matched: false });
  });

  it('an ambiguous live outcome (timeout / 5xx) stays uncertain and is never resent', async () => {
    const item = await claimedEmail(on.app, authorised);
    await expectStatus(checkpoint(on.app, item, 'live'), 200);
    const res = await expectStatus(
      result(on.app, item, { outcome: 'uncertain', errorCode: 'TIMEOUT_OR_NETWORK' }),
      200,
    );
    expect(res.body.status).toBe('uncertain');
    // Even a "retryable" report after a live checkpoint is not trusted without proof of no send.
    const item2 = await claimedEmail(on.app, authorised);
    await expectStatus(checkpoint(on.app, item2, 'live'), 200);
    const res2 = await expectStatus(
      result(on.app, item2, { outcome: 'retryable', errorCode: 'HTTP_503' }),
      200,
    );
    expect(res2.body.status).toBe('uncertain');
  });

  it('answers that prove nothing was sent (401 key/IP, 429) are retried later', async () => {
    const item = await claimedEmail(on.app, authorised);
    await expectStatus(checkpoint(on.app, item, 'live'), 200);
    const res = await expectStatus(
      result(on.app, item, {
        outcome: 'deferred',
        errorCode: 'HTTP_401',
        errorMessage: 'Brevo refused the request: this IP address is not authorised (203.0.113.9)',
        retryAfterMs: 900_000,
      }),
      200,
    );
    expect(res.body.status).toBe('deferred');
    const job = await NotificationJob.findById(item.jobId).lean();
    expect(job.lastError.message).not.toContain('203.0.113.9'); // redacted
    const item2 = await claimedEmail(on.app, authorised);
    await expectStatus(checkpoint(on.app, item2, 'live'), 200);
    const res2 = await expectStatus(
      result(on.app, item2, {
        outcome: 'retryable',
        errorCode: 'RATE_LIMITED',
        retryAfterMs: 45_000,
      }),
      200,
    );
    expect(res2.body.status).toBe('retry');
  });

  it('a live send interrupted after the checkpoint is recovered as uncertain, not retried', async () => {
    const item = await claimedEmail(on.app, authorised);
    await expectStatus(checkpoint(on.app, item, 'live'), 200);
    await NotificationJob.updateOne(
      { _id: item.jobId },
      { $set: { leaseUntil: new Date(Date.now() - 1000) } },
    );
    await recoverExpiredJobs();
    const job = await NotificationJob.findById(item.jobId).lean();
    expect(job.status).toBe('uncertain');
  });

  it('a hard bounce on a live message suppresses the address for later messages', async () => {
    const item = await claimedEmail(on.app, authorised);
    await expectStatus(checkpoint(on.app, item, 'live'), 200);
    const messageId = `${randomUUID()}@smtp-relay.mailin.fr`;
    await expectStatus(
      result(on.app, item, { outcome: 'delivered', providerMessageId: messageId }),
      200,
    );
    await expectStatus(receipt(on.app, messageId, 'hard_bounce', 1), 200);
    expect(
      await DeliverySuppression.countDocuments({ user: authorised.id, reason: 'hard_bounce' }),
    ).toBe(1);
    await isolate();
    const stock = await stockedEquipment(vendor, { units: 1 });
    await expectStatus(
      book(
        authorised.api,
        selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] }),
      ),
      201,
    );
    await processEvents({ env: off.env });
    const event = await BusinessEvent.findOne({ 'handoff.state': 'ready' })
      .sort({ _id: -1 })
      .lean();
    const claim = await expectStatus(n8n(on.app, 'post', `/events/${event._id}/claim`, {}), 200);
    const dispatched = await expectStatus(
      n8n(on.app, 'post', `/events/${event._id}/dispatch`, {
        claimToken: claim.body.item.claimToken,
        template: 'reservation_received',
        templateVersion: '1',
        channels: ['email'],
      }),
      200,
    );
    expect(dispatched.body.skipped).toEqual([{ channel: 'email', reason: 'SUPPRESSED_ADDRESS' }]);
  });
});
