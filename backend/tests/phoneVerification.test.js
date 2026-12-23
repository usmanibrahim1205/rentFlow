import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AccountChallenge,
  SecurityAuditEvent,
} from '../src/modules/accountSecurity/accountSecurity.models.js';
import { issueChallenge } from '../src/modules/accountSecurity/challenges.js';
import { phoneCodeBlock } from '../src/modules/accountSecurity/phone.service.js';
import { openPayload } from '../src/modules/accountSecurity/secrets.js';
import { CapturedMessage, NotificationJob } from '../src/modules/automation/automation.models.js';
import { updateDeliveryControl } from '../src/modules/automation/control.js';
import { customerChannels } from '../src/modules/automation/planner.js';
import { deliverJobs } from '../src/modules/automation/worker.js';
import { User } from '../src/modules/users/user.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { client, expectStatus } from './inventoryHelpers.js';
import { createAutomationApp } from './automationHelpers.js';

/**
 * Milestone C — phone verification by WhatsApp code, and WhatsApp consent. Delivery uses the
 * capture provider (nothing leaves the machine); the code is read back from the sealed delivery
 * payload exactly as a delivery mechanism would receive it.
 */

const PASSWORD = 'phone verification password';
let ctx;
let n = 0;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
});
beforeEach(async () => {
  await updateDeliveryControl(
    {
      quietHours: { enabled: false },
      channels: { whatsapp: { paused: false, enabled: true } },
    },
    { env: ctx.env },
  );
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

describe('WhatsApp delivery window on the preferences', () => {
  it('tells the customer when quiet hours hold WhatsApp updates', async () => {
    const api = client(ctx.app);
    await expectStatus(
      api.post('/auth/register', {
        fullName: 'Pat Window',
        email: `window.${Date.now()}@example.test`,
        password: PASSWORD,
      }),
      201,
    );
    const off = await expectStatus(api.get('/users/me/preferences'), 200);
    expect(off.body.preferences.whatsappSchedule).toEqual({ quietHours: null });

    await updateDeliveryControl(
      { quietHours: { enabled: true, start: '21:00', end: '09:00' } },
      { env: ctx.env },
    );
    const on = await expectStatus(api.get('/users/me/preferences'), 200);
    expect(on.body.preferences.whatsappSchedule.quietHours).toEqual({
      start: '21:00',
      end: '09:00',
      timezone: 'Asia/Karachi',
    });
    const saved = await expectStatus(
      api.put('/users/me/preferences', { notificationPreferences: { emailUpdates: true } }),
      200,
    );
    expect(saved.body.preferences.whatsappSchedule.quietHours.start).toBe('21:00');
  });
});

const phoneFor = () => `+92300${String(1000000 + (++n % 8999999)).padStart(7, '0')}`;

async function customer({ phone = phoneFor(), optIn = false } = {}) {
  const api = client(ctx.app);
  const email = `phone.${Date.now()}.${++n}@example.test`;
  const res = await expectStatus(
    api.post('/auth/register', { fullName: 'Pat Phone', email, password: PASSWORD }),
    201,
  );
  if (phone) {
    await expectStatus(
      api.put('/users/me/preferences', {
        phone,
        notificationPreferences: { whatsappOptIn: optIn },
      }),
      200,
    );
  }
  return { api, id: res.body.user.id, phone };
}

async function latestCode(userId) {
  const job = await NotificationJob.findOne({
    recipient: userId,
    'security.purpose': 'phone_verification',
  })
    .sort({ _id: -1 })
    .select('+secret')
    .lean();
  return openPayload(ctx.env, job?.secret)?.code ?? null;
}

/** HH:MM in Pakistan time, `minutes` from now. */
const pkt = (minutes) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(Date.now() + minutes * 60_000));

describe('requesting a WhatsApp code', () => {
  it('needs a number, and refuses one that is already confirmed', async () => {
    const none = await customer({ phone: null });
    const res = await expectStatus(none.api.post('/users/me/phone/verification'), 422);
    expect(res.body.error.details[0].path).toBe('phone');

    const done = await customer();
    await User.updateOne({ _id: done.id }, { $set: { phoneVerifiedAt: new Date() } });
    const again = await expectStatus(done.api.post('/users/me/phone/verification'), 409);
    expect(again.body.error.code).toBe('PHONE_ALREADY_VERIFIED');
  });

  it('queues one sealed WhatsApp code to the current number; the code is never in a response', async () => {
    const c = await customer();
    const res = await expectStatus(c.api.post('/users/me/phone/verification'), 202);
    expect(res.body.verification).toMatchObject({ sent: true, channel: 'whatsapp' });
    const code = await latestCode(c.id);
    expect(code).toMatch(/^\d{6}$/);
    const challenge = await AccountChallenge.findOne({ user: c.id, purpose: 'phone_verification' })
      .select('+target +secretHash')
      .lean();
    expect(challenge.target).toBe(c.phone);
    expect(challenge.secretHash).not.toContain(code);
    const job = await NotificationJob.findOne({ 'security.challenge': challenge._id }).lean();
    expect(job).toMatchObject({
      channel: 'whatsapp',
      origin: 'security',
      template: 'account_phone_verification',
    });
    expect(JSON.stringify(job.vars ?? {})).not.toContain(code);
  });

  it('enforces the resend cooldown', async () => {
    const c = await customer();
    await expectStatus(c.api.post('/users/me/phone/verification'), 202);
    const res = await expectStatus(c.api.post('/users/me/phone/verification'), 429);
    expect(res.body.error.code).toBe('CHALLENGE_COOLDOWN');
  });

  it('never during quiet hours, while WhatsApp is paused, or when nothing could send it', async () => {
    const c = await customer();
    await updateDeliveryControl(
      { quietHours: { enabled: true, start: pkt(-60), end: pkt(60) } },
      { env: ctx.env },
    );
    const quiet = await expectStatus(c.api.post('/users/me/phone/verification'), 409);
    expect(quiet.body.error.code).toBe('WHATSAPP_QUIET_HOURS');
    expect(quiet.body.error.details.retryAt).toBeTruthy();
    // The hours in the message come from the delivery control, not fixed text.
    expect(quiet.body.error.message).toMatch(
      /between \d{1,2}:\d{2} [ap]m and \d{1,2}:\d{2} [ap]m \(Pakistan time\)/,
    );

    await updateDeliveryControl(
      { quietHours: { enabled: false }, channels: { whatsapp: { paused: true } } },
      { env: ctx.env },
    );
    const paused = await expectStatus(c.api.post('/users/me/phone/verification'), 409);
    expect(paused.body.error.code).toBe('WHATSAPP_UNAVAILABLE');
    expect(
      await AccountChallenge.countDocuments({ user: c.id, purpose: 'phone_verification' }),
    ).toBe(0);

    await updateDeliveryControl({ channels: { whatsapp: { paused: false } } }, { env: ctx.env });
    // Express owns delivery and no WhatsApp provider is configured.
    expect(await phoneCodeBlock({ ...ctx.env, WHATSAPP_PROVIDER: 'disabled' })).toMatchObject({
      code: 'WHATSAPP_UNAVAILABLE',
    });
    const audits = await SecurityAuditEvent.find({
      user: c.id,
      action: 'phone_verification_throttled',
    }).lean();
    expect(audits.map((a) => a.reason).sort()).toEqual([
      'WHATSAPP_QUIET_HOURS',
      'WHATSAPP_UNAVAILABLE',
    ]);
  });
});

describe('confirming the number', () => {
  it('delivers through capture with the code withheld, then confirms with the right code', async () => {
    const c = await customer();
    await expectStatus(c.api.post('/users/me/phone/verification'), 202);
    const code = await latestCode(c.id);
    await deliverJobs({ env: ctx.env, providers: ctx.providers });
    const job = await NotificationJob.findOne({
      recipient: c.id,
      'security.purpose': 'phone_verification',
    })
      .select('+secret')
      .lean();
    expect(job.status).toBe('delivered');
    expect(job.secret).toBeUndefined();
    const captured = await CapturedMessage.findOne({ job: job._id }).lean();
    expect(JSON.stringify(captured)).not.toContain(code);

    const wrong = code === '000000' ? '111111' : '000000';
    const bad = await expectStatus(c.api.post('/users/me/phone/verify', { code: wrong }), 400);
    expect(bad.body.error).toMatchObject({ code: 'CODE_INCORRECT', details: { attemptsLeft: 4 } });
    const ok = await expectStatus(c.api.post('/users/me/phone/verify', { code }), 200);
    expect(ok.body.preferences).toMatchObject({ phone: c.phone, phoneVerified: true });
    const reuse = await expectStatus(c.api.post('/users/me/phone/verify', { code }), 400);
    expect(['CODE_NOT_FOUND', 'CODE_USED']).toContain(reuse.body.error.code);
    const audit = await SecurityAuditEvent.findOne({ user: c.id, action: 'phone_verified' }).lean();
    expect(audit.addressHash).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain(c.phone);
  });

  it('locks the code after five wrong attempts', async () => {
    const c = await customer();
    await expectStatus(c.api.post('/users/me/phone/verification'), 202);
    const code = await latestCode(c.id);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i += 1)
      await expectStatus(c.api.post('/users/me/phone/verify', { code: wrong }), 400);
    const locked = await expectStatus(c.api.post('/users/me/phone/verify', { code: wrong }), 429);
    expect(locked.body.error.code).toBe('CODE_LOCKED');
    const after = await expectStatus(c.api.post('/users/me/phone/verify', { code }), 400);
    expect(after.body.error.code).toBe('CODE_NOT_FOUND');
    expect((await User.findById(c.id).lean()).phoneVerifiedAt).toBeNull();
  });

  it('a code for an old number cannot confirm a new one; changing the number ends the code', async () => {
    const c = await customer();
    await expectStatus(c.api.post('/users/me/phone/verification'), 202);
    const code = await latestCode(c.id);
    await expectStatus(c.api.put('/users/me/preferences', { phone: phoneFor() }), 200);
    const res = await expectStatus(c.api.post('/users/me/phone/verify', { code }), 400);
    expect(res.body.error.code).toBe('CODE_NOT_FOUND');
    const challenge = await AccountChallenge.findOne({
      user: c.id,
      purpose: 'phone_verification',
    }).lean();
    expect(challenge.status).toBe('cancelled');
    const job = await NotificationJob.findOne({ 'security.challenge': challenge._id })
      .select('+secret')
      .lean();
    expect(job.status).toBe('suppressed');
    expect(job.secret).toBeUndefined();
  });

  it('never delivers a code that could only arrive after it expires', async () => {
    const c = await customer();
    const user = await User.findById(c.id);
    const issued = await issueChallenge(
      { env: ctx.env, user, purpose: 'phone_verification', target: c.phone },
      new Date(Date.now() - 9.5 * 60_000), // 10-minute code, 30 s left
    );
    await deliverJobs({ env: ctx.env, providers: ctx.providers });
    const job = await NotificationJob.findOne({ 'security.challenge': issued.challengeId })
      .select('+secret')
      .lean();
    expect(job.status).toBe('suppressed');
    expect(job.suppressedReason).toBe('CHALLENGE_EXPIRED');
    expect(await CapturedMessage.countDocuments({ job: job._id })).toBe(0);
  });
});

describe('WhatsApp consent', () => {
  it('WhatsApp is planned only for a confirmed number of a customer who opted in', () => {
    const base = {
      status: 'active',
      phone: '+923001234567',
      notificationPreferences: { whatsappOptIn: true },
    };
    const on = { emailEnabled: true, whatsappEnabled: true };
    expect(customerChannels(base, 'reservation_confirmed', on).whatsapp).toBe(false);
    expect(
      customerChannels({ ...base, phoneVerifiedAt: new Date() }, 'reservation_confirmed', on)
        .whatsapp,
    ).toBe(true);
    expect(
      customerChannels(
        { ...base, phoneVerifiedAt: new Date(), notificationPreferences: { whatsappOptIn: false } },
        'reservation_confirmed',
        on,
      ).whatsapp,
    ).toBe(false);
  });

  it('a new number clears the confirmation and withdraws consent; history records each step', async () => {
    const c = await customer({ optIn: true });
    await User.updateOne({ _id: c.id }, { $set: { phoneVerifiedAt: new Date() } });
    const marketing = await expectStatus(
      c.api.put('/users/me/preferences', { notificationPreferences: { whatsappMarketing: true } }),
      200,
    );
    expect(marketing.body.preferences.notificationPreferences).toMatchObject({
      whatsappOptIn: true,
      whatsappMarketing: true,
    });
    const changed = await expectStatus(
      c.api.put('/users/me/preferences', { phone: phoneFor() }),
      200,
    );
    expect(changed.body.preferences).toMatchObject({ phoneVerified: false });
    expect(changed.body.preferences.notificationPreferences).toMatchObject({
      whatsappOptIn: false,
      whatsappMarketing: false,
    });
    const history = (await expectStatus(c.api.get('/users/me/consents'), 200)).body.items;
    const actions = history.map((h) => h.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'whatsapp_consent_granted',
        'whatsapp_marketing_changed',
        'phone_changed',
        'whatsapp_consent_withdrawn',
      ]),
    );
    expect(JSON.stringify(history)).not.toMatch(/addressHash|ipHash|\+92/);
  });

  it('marketing needs the transactional opt-in and is stored separately from it', async () => {
    const c = await customer();
    const res = await expectStatus(
      c.api.put('/users/me/preferences', { notificationPreferences: { whatsappMarketing: true } }),
      200,
    );
    expect(res.body.preferences.notificationPreferences.whatsappMarketing).toBe(false);
    const both = await expectStatus(
      c.api.put('/users/me/preferences', {
        notificationPreferences: { whatsappOptIn: true, whatsappMarketing: true },
      }),
      200,
    );
    expect(both.body.preferences.notificationPreferences).toMatchObject({
      whatsappOptIn: true,
      whatsappMarketing: true,
    });
    const off = await expectStatus(
      c.api.put('/users/me/preferences', { notificationPreferences: { whatsappMarketing: false } }),
      200,
    );
    // Withdrawing marketing leaves transactional updates on.
    expect(off.body.preferences.notificationPreferences).toMatchObject({
      whatsappOptIn: true,
      whatsappMarketing: false,
    });
  });

  it('consent and suppression are separate controls', async () => {
    const c = await customer({ optIn: true });
    // Suppression (RentFlow-side, e.g. after a provider block) does not change consent.
    const { DeliverySuppression } = await import('../src/modules/automation/n8n.models.js');
    await DeliverySuppression.create({
      channel: 'whatsapp',
      addressHash: 'x'.repeat(64),
      user: c.id,
      reason: 'blocked',
      provider: 'waha',
    });
    const prefs = (await expectStatus(c.api.get('/users/me/preferences'), 200)).body.preferences;
    expect(prefs.notificationPreferences.whatsappOptIn).toBe(true);
  });
});
