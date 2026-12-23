import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { getDeliveryControl } from '../src/modules/automation/control.js';
import { AutomationControl, AutomationHealth } from '../src/modules/automation/n8n.models.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp, SERVICE_TOKEN } from './automationHelpers.js';

/**
 * The Automation page's status cards describe the ACTIVE sender. In production n8n sends while
 * this process is configured `EMAIL_PROVIDER=capture` / `WHATSAPP_PROVIDER=disabled`; the cards
 * must not call those channels captured or disabled.
 */

const MINUTE = 60_000;
const LIVE = {
  EMAIL_PROVIDER: 'capture',
  WHATSAPP_PROVIDER: 'disabled',
  N8N_LIVE_RECIPIENT_MODE: 'public',
  N8N_LIVE_EMAIL_ENABLED: 'true',
  N8N_LIVE_WHATSAPP_ENABLED: 'true',
};
let live; // production's shape: n8n's live gates open to every eligible customer
let simulated; // the same senders with the live gates off (the default)
let vendor;
let simulatedVendor;

beforeAll(async () => {
  await connectTestDatabase();
  live = await createAutomationApp(LIVE);
  simulated = await createAutomationApp({ EMAIL_PROVIDER: 'capture' });
  vendor = await signedIn(live.app, 'vendor');
  simulatedVendor = await signedIn(simulated.app, 'vendor');
  await getDeliveryControl(live.env);
});
afterAll(async () => {
  await dropTestDatabase();
  await live.cleanup();
  await simulated.cleanup();
});
beforeEach(async () => {
  await AutomationHealth.deleteMany({});
  await NotificationJob.deleteMany({});
  await setControl({
    deliveryOwner: 'n8n',
    'pause.all': false,
    'quietHours.enabled': false,
    'channels.email': { enabled: true, paused: false, audience: 'verified' },
    'channels.whatsapp': { enabled: true, paused: false, audience: 'verified' },
  });
});

const setControl = (set) => AutomationControl.updateOne({ _id: 'delivery' }, { $set: set });
const status = async (as = vendor) =>
  (await expectStatus(as.get('/vendor/automation/status'), 200)).body;

function report(kind, name, state, { channel = null, minutesAgo = 1 } = {}) {
  const at = new Date(Date.now() - minutesAgo * MINUTE);
  return AutomationHealth.create({
    _id: `${kind}:${name}`,
    kind,
    name,
    channel,
    state,
    checkedAt: at,
    receivedAt: at,
  });
}
const brevo = (state, options) =>
  report('provider', 'brevo', state, { channel: 'email', ...options });
const waha = (state, options) =>
  report('provider', 'waha', state, { channel: 'whatsapp', ...options });

function acceptedJob(channel, deliveredAt, environment = 'live') {
  const id = String(new mongoose.Types.ObjectId());
  return NotificationJob.create({
    jobKey: `status:${id}`,
    template: 'reservation_confirmed',
    channel,
    recipient: new mongoose.Types.ObjectId(),
    owner: 'n8n',
    status: 'delivered',
    environment,
    deliveredAt,
    notBefore: deliveredAt,
    nextAttemptAt: deliveredAt,
    idempotencyKey: id,
    vars: {},
  });
}

describe('while n8n is the sender', () => {
  it('reports live channels, not this process’s unused capture / disabled adapters', async () => {
    const older = new Date(Date.now() - 60 * MINUTE);
    const latest = new Date(Date.now() - 5 * MINUTE);
    await brevo('unknown'); // the production key may not read the account
    await waha('healthy');
    await acceptedJob('email', latest);
    await acceptedJob('email', older);

    const body = await status();
    expect(body.providers.email).toMatchObject({
      provider: 'brevo',
      state: 'live_unchecked',
      lastAcceptedAt: latest.toISOString(),
    });
    expect(body.providers.email.detail).toMatch(/through Brevo.*could not be checked/);
    expect(body.providers.whatsapp).toMatchObject({
      provider: 'waha',
      state: 'live',
      lastAcceptedAt: null,
    });
    expect(body.providers.inApp.state).toBe('active');
    expect(body.n8n).toMatchObject({ state: 'running', lastReportAt: expect.any(String) });
    expect(JSON.stringify(body)).not.toContain(SERVICE_TOKEN);
  });

  it('never claims live from configuration alone', async () => {
    await brevo('unknown');
    await acceptedJob('email', new Date(), 'mock'); // a simulator's acceptance proves nothing
    expect((await status()).providers.email).toMatchObject({
      state: 'configured',
      lastAcceptedAt: null,
    });
  });

  it('says messages are simulated while the live gates are off', async () => {
    await brevo('healthy');
    const { providers } = await status(simulatedVendor);
    expect(providers.email.state).toBe('mock');
    expect(providers.whatsapp.state).toBe('mock');
  });

  it('marks an approved-recipients-only audience as limited', async () => {
    await brevo('healthy');
    await setControl({ 'channels.email.audience': 'allowlist' });
    expect((await status()).providers.email.state).toBe('limited');
  });

  it('shows pauses, switched-off channels and provider problems', async () => {
    await brevo('unavailable');
    await waha('degraded');
    let { providers } = await status();
    expect(providers.email.state).toBe('unavailable');
    expect(providers.whatsapp.state).toBe('degraded');

    await setControl({
      'channels.email.paused': true,
      'channels.email.pausedReason': 'Provider incident',
      'channels.whatsapp.enabled': false,
    });
    ({ providers } = await status());
    expect(providers.email.state).toBe('paused');
    expect(providers.email.detail).toContain('Provider incident');
    expect(providers.whatsapp.state).toBe('disabled');
  });

  it('mentions WhatsApp quiet hours only while they are active', async () => {
    await waha('healthy');
    expect((await status()).providers.whatsapp.detail).not.toMatch(/Quiet hours/);
    // A window around the current time (Pakistan has no daylight saving time: UTC+5).
    const hhmm = (offset) =>
      new Date(Date.now() + 5 * 60 * MINUTE + offset * MINUTE).toISOString().slice(11, 16);
    const end = hhmm(60);
    await setControl({
      quietHours: { enabled: true, start: hhmm(-60), end, timezone: 'Asia/Karachi' },
    });
    const { whatsapp } = (await status()).providers;
    expect(whatsapp.state).toBe('live');
    expect(whatsapp.detail).toContain(`Quiet hours until ${end}`);
  });

  it('notices when n8n stops reporting, has never reported, or reports a failing workflow', async () => {
    let body = await status();
    expect(body.n8n).toMatchObject({ state: 'configured', lastReportAt: null });
    expect(body.providers.email.state).toBe('silent');

    await brevo('healthy', { minutesAgo: 30 });
    body = await status();
    expect(body.n8n.state).toBe('silent');
    expect(body.providers.email.state).toBe('silent');

    await report('workflow', 'whatsapp-dispatcher', 'unavailable');
    body = await status();
    expect(body.n8n.state).toBe('degraded');
    expect(body.n8n.detail).toContain('whatsapp-dispatcher');
  });
});

describe('while RentFlow is the sender', () => {
  it('describes this process’s own adapters', async () => {
    await setControl({ deliveryOwner: 'express' });
    await brevo('healthy');
    const body = await status();
    expect(body.providers.email.state).toBe('capture');
    expect(body.providers.whatsapp.state).toBe('disabled');
    expect(body.n8n.state).toBe('running');
    expect(body.n8n.detail).toContain('the RentFlow worker delivers jobs');
  });
});
