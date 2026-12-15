/**
 * Batch AI-4 — daily briefing, inventory intelligence and the intelligent package builder.
 * Real HTTP flow on an isolated synthetic database; the model is scripted (no live Gemini).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { op } from '../src/utils/query.js';
import { AI_TOOLS, toolDeclarations } from '../src/modules/ai/tools.js';
import { AiProviderError } from '../src/modules/ai/providers.js';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { AutomationControl } from '../src/modules/automation/n8n.models.js';
import { prepareMessage, suppressionReason } from '../src/modules/automation/worker.js';
import { runReminders } from '../src/modules/automation/reminders.js';
import { createProviders } from '../src/modules/automation/providers.js';
import { VendorActionProposal } from '../src/modules/businessAi/actions/model.js';
import { planActionCalls } from '../src/modules/businessAi/businessMock.js';
import { validateInsight } from '../src/modules/businessAi/intelligence/interpret.js';
import {
  BriefingDelivery,
  BriefingDeliverySettings,
  BusinessInsight,
} from '../src/modules/businessAi/intelligence/models.js';
import { needsFor } from '../src/modules/businessAi/actions/kinds/packageBuilder.js';
import { runScheduledBriefing } from '../src/modules/businessAi/intelligence/runtime.js';
import { capacityOutlook } from '../src/modules/businessAi/intelligence/shortages.js';
import { addDays, dayBounds, karachiToday } from '../src/modules/businessAi/periods.js';
import { BUSINESS_TOOLS, businessToolDeclarations } from '../src/modules/businessAi/tools/index.js';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { RentalPackage } from '../src/modules/packages/package.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { signInAs, switchableProvider } from './aiHelpers.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { expectStatus, makeCategory, makeEquipment, makeUnit } from './inventoryHelpers.js';
import { confirmedRental, shiftPeriod } from './lifecycleHelpers.js';

let app;
let uploadDir;
let vendor;
let vendorB;
let customer;
const switchable = switchableProvider();
const MIN = 60_000;

beforeAll(async () => {
  await connectTestDatabase();
  uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-ai4-'));
  const env = testEnv({
    UPLOAD_DIR: uploadDir,
    EMAIL_PROVIDER: 'capture',
    WHATSAPP_PROVIDER: 'capture',
    AI_PROVIDER: 'mock',
    AI_USER_REQUESTS_PER_MINUTE: '120',
    AI_USER_REQUESTS_PER_DAY: '10000',
    AI_VENDOR_TEXT_PER_MINUTE: '120',
    AI_VENDOR_TEXT_PER_DAY: '10000',
  });
  app = createApp(env, { providers: createProviders(env), businessAiProvider: switchable });
  vendor = await signInAs(app, 'vendor', 'Shop Owner');
  vendorB = await signInAs(app, 'vendor', 'Second Staff');
  customer = await signInAs(app, 'customer', 'Ayesha Khan');
});
afterAll(async () => {
  await dropTestDatabase();
  await rm(uploadDir, { recursive: true, force: true });
});

// ---- scripted model --------------------------------------------------------------------------

function scripted(steps) {
  const p = {
    kind: 'mock',
    model: 'scripted',
    calls: 0,
    seen: [],
    async generate(request) {
      p.seen.push(structuredClone(request.turns));
      const step = steps[Math.min(p.calls, steps.length - 1)];
      p.calls += 1;
      const value = typeof step === 'function' ? step(request) : step;
      if (value instanceof Error) throw value;
      return {
        text: '',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        attempts: 1,
        ...value,
      };
    },
  };
  return p;
}
const call = (name, args) => ({ calls: [{ id: `${name}-${Math.random()}`, name, args }] });
const publish = (args) => call('publish_insight', args);
/** A grounded interpretation: re-orders whatever keys the facts offered. */
const groundedPublish = (request) => {
  const text = request.turns[0].text;
  const keys = (text.match(/Candidate recommendation keys: (.*)/)?.[1] ?? '')
    .split(', ')
    .filter((k) => k && k !== '(none)');
  return publish({
    headline: 'Focus on the most urgent rentals first.',
    summary: 'The figures below come from your records.',
    priorities: keys.reverse().map((key) => ({ key, reason: 'It affects customers today.' })),
  });
};
const resetInsights = () => BusinessInsight.deleteMany({});

// ---- briefing --------------------------------------------------------------------------------

describe('daily briefing', () => {
  it('uses Asia/Karachi day boundaries and matches the dashboard counts', async () => {
    await resetInsights();
    const now = new Date();
    const today = karachiToday(now);
    const [, todayEnd] = dayBounds(today);
    const late = await confirmedRental(vendor.api, customer.api);
    await shiftPeriod(late.id, {
      startAt: new Date(todayEnd - 30 * MIN),
      endAt: new Date(todayEnd.getTime() + 24 * 60 * MIN),
    });
    const tomorrow = await confirmedRental(vendor.api, customer.api);
    await shiftPeriod(tomorrow.id, {
      startAt: new Date(todayEnd.getTime() + 30 * MIN),
      endAt: new Date(todayEnd.getTime() + 26 * 60 * MIN),
    });
    switchable.use(scripted([groundedPublish]));
    const res = await expectStatus(vendor.api.get('/vendor/business-ai/briefing'), 200);
    const b = res.body.briefing;
    expect(b.day).toBe(today);
    const lateRef = (await Reservation.findById(late.id)).reference;
    const tomorrowRef = (await Reservation.findById(tomorrow.id)).reference;
    expect(b.facts.pickups.map((p) => p.reference)).toContain(lateRef);
    expect(b.facts.pickups.map((p) => p.reference)).not.toContain(tomorrowRef);
    const dash = (await expectStatus(vendor.api.get('/vendor/dashboard'), 200)).body;
    expect(b.facts.counts.pickupsToday).toBe(dash.counts.pickupsToday);
    expect(b.facts.counts.pendingRequests).toBe(dash.counts.pending);
    expect(b.facts.counts.pickupsTomorrow).toBeGreaterThanOrEqual(1);
    // Recommendations only for issues present in the facts; AI order applied.
    expect(b.recommendations.find((r) => r.key === 'preparation')).toBeTruthy();
    if (!b.facts.counts.overdueRentals)
      expect(b.recommendations.find((r) => r.key === 'overdue')).toBeFalsy();
    expect(b.source).toBe('mock');
    expect(b.recommendations[0].reason).toBe('It affects customers today.');
    expect(addDays(today, 1) > today).toBe(true);
  });

  it('is cached per day; refresh is rate-protected and leased (one model call)', async () => {
    await resetInsights();
    const provider = switchable.use(scripted([groundedPublish]));
    const first = await expectStatus(vendor.api.get('/vendor/business-ai/briefing'), 200);
    expect(first.body.cached).toBe(false);
    const second = await expectStatus(vendor.api.get('/vendor/business-ai/briefing'), 200);
    expect(second.body.cached).toBe(true);
    expect(second.body.briefing.generatedAt).toBe(first.body.briefing.generatedAt);
    expect(provider.calls).toBe(1);
    const soon = await expectStatus(
      vendor.api.post('/vendor/business-ai/briefing/refresh', {}),
      200,
    );
    expect(soon.body.throttled).toBe(true);
    expect(provider.calls).toBe(1);
    await BusinessInsight.updateOne(
      { kind: 'briefing' },
      { $set: { generatedAt: new Date(Date.now() - 5 * MIN) } },
    );
    const [a, b] = await Promise.all([
      vendor.api.post('/vendor/business-ai/briefing/refresh', {}),
      vendor.api.post('/vendor/business-ai/briefing/refresh', {}),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(provider.calls).toBe(2); // the concurrent refresh did not start a second model call
    expect([a.body, b.body].filter((x) => x.cached === false)).toHaveLength(1);
  });

  it('falls back deterministically when Gemini is unavailable or ungrounded', async () => {
    await resetInsights();
    switchable.use(scripted([new AiProviderError('UNAVAILABLE', 'down')]));
    const down = (await expectStatus(vendor.api.get('/vendor/business-ai/briefing'), 200)).body
      .briefing;
    expect(down.source).toBe('fallback');
    expect(down.fallbackReason).toBe('UNAVAILABLE');
    expect(down.headline).toMatch(/action|Nothing/);
    await resetInsights();
    switchable.use(
      scripted([
        publish({ headline: 'You earned Rs 987,654 today.', summary: 'x', priorities: [] }),
      ]),
    );
    const invented = (await expectStatus(vendor.api.get('/vendor/business-ai/briefing'), 200)).body
      .briefing;
    expect(invented.source).toBe('fallback');
    expect(invented.headline).not.toMatch(/987/);
  });

  it('validates interpretation keys and figures', () => {
    const facts = { counts: { pickupsToday: 3 }, money: { outstandingReceivables: 45000 } };
    expect(
      validateInsight(
        {
          headline: 'h',
          summary: 'Rs 45,000 outstanding',
          priorities: [{ key: 'pending', reason: 'r' }],
        },
        { facts, candidateKeys: ['pending'] },
      ).response,
    ).toBeTruthy();
    expect(
      validateInsight(
        { headline: 'h', summary: 's', priorities: [{ key: 'invent', reason: 'r' }] },
        { facts, candidateKeys: ['pending'] },
      ).problems,
    ).toBeTruthy();
    expect(
      validateInsight(
        { headline: 'h', summary: 'Revenue will grow to Rs 45,000', priorities: [] },
        { facts, candidateKeys: [] },
      ).problems,
    ).toBeTruthy();
  });

  it('is vendor-only', async () => {
    await expectStatus(customer.api.get('/vendor/business-ai/briefing'), 403);
    await expectStatus(customer.api.get('/vendor/business-ai/inventory-insights'), 403);
    await expectStatus(
      customer.api.put('/vendor/business-ai/briefing/delivery', { version: 1 }),
      403,
    );
  });
});

// ---- WhatsApp delivery -----------------------------------------------------------------------

describe('daily WhatsApp briefing delivery', () => {
  it('requires an active staff recipient with a verified WhatsApp number', async () => {
    const { settings } = (
      await expectStatus(vendor.api.get('/vendor/business-ai/briefing/delivery'), 200)
    ).body;
    await expectStatus(
      vendor.api.put('/vendor/business-ai/briefing/delivery', {
        version: settings.version,
        enabled: true,
        recipientId: String(vendorB.user._id),
        time: '00:00',
      }),
      422,
    );
    await expectStatus(
      vendor.api.put('/vendor/business-ai/briefing/delivery', {
        version: settings.version,
        enabled: true,
        recipientId: String(customer.user._id),
        time: '00:00',
      }),
      422,
    );
    await User.updateOne(
      { _id: vendorB.user._id },
      { $set: { phone: '+923001234567', phoneVerifiedAt: new Date() } },
    );
    const ok = await expectStatus(
      vendor.api.put('/vendor/business-ai/briefing/delivery', {
        version: settings.version,
        enabled: true,
        recipientId: String(vendorB.user._id),
        time: '00:00',
      }),
      200,
    );
    expect(ok.body.settings).toMatchObject({
      enabled: true,
      time: '00:00',
      recipientId: String(vendorB.user._id),
    });
    await expectStatus(
      vendor.api.put('/vendor/business-ai/briefing/delivery', {
        version: settings.version,
        enabled: false,
      }),
      409,
    );
    const list = (await expectStatus(vendor.api.get('/vendor/business-ai/briefing/delivery'), 200))
      .body;
    expect(JSON.stringify(list)).not.toContain('+923001234567'); // masked
  });

  it('skips (audited) when n8n is not the delivery owner, and queues once per day otherwise', async () => {
    await BriefingDelivery.deleteMany({});
    await NotificationJob.deleteMany({ template: 'vendor_daily_briefing' });
    switchable.use(scripted([groundedPublish]));
    expect(await runScheduledBriefing()).toBe(0);
    const skipped = await BriefingDelivery.findOne({ day: karachiToday() }).lean();
    expect(skipped.status).toBe('skipped');
    await BriefingDelivery.deleteMany({});

    const control = await AutomationControl.findOne({}).lean();
    await AutomationControl.updateOne(
      { _id: control._id },
      {
        $set: {
          deliveryOwner: 'n8n',
          'channels.whatsapp.enabled': true,
          'channels.whatsapp.audience': 'allowlist',
          'channels.whatsapp.allowlist': [vendorB.user._id],
        },
      },
    );
    const results = await Promise.all([
      runScheduledBriefing(),
      runScheduledBriefing(),
      runReminders(),
    ]);
    expect(results[0] + results[1] + results[2].dailyBriefing).toBe(1);
    expect(await runScheduledBriefing()).toBe(0);
    const jobs = await NotificationJob.find({ template: 'vendor_daily_briefing' }).lean();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ channel: 'whatsapp', origin: 'dispatch', owner: 'n8n' });
    expect(String(jobs[0].recipient)).toBe(String(vendorB.user._id));
    expect(jobs[0].vars.message).not.toContain('Ayesha'); // no customer names on WhatsApp

    // Checkpoint re-checks: content for the staff recipient; stale day / changed recipient.
    const prepared = await prepareMessage(
      jobs[0],
      { APP_BASE_URL: 'http://localhost:5173' },
      { control: await AutomationControl.findById(control._id).lean() },
    );
    expect(prepared.message.to).toBe('+923001234567');
    expect(prepared.message.text).toContain('Daily briefing');
    expect(await suppressionReason(jobs[0])).toBeNull();
    expect(
      await suppressionReason({ ...jobs[0], vars: { ...jobs[0].vars, day: '2020-01-01' } }),
    ).toMatch(/earlier day/);
    await BriefingDeliverySettings.updateOne({ _id: 'briefing' }, { $set: { enabled: false } });
    expect(await suppressionReason(jobs[0])).toMatch(/turned off/);
    expect(await runScheduledBriefing()).toBe(0);

    const acceptedAt = new Date();
    await NotificationJob.updateOne(
      { _id: jobs[0]._id },
      { $set: { status: 'delivered', deliveredAt: acceptedAt, 'providerStatus.state': 'accepted' } },
    );
    const deliveryPath = '/vendor/business-ai/briefing/delivery';
    const accepted = await expectStatus(vendor.api.get(deliveryPath), 200);
    expect(accepted.body.history[0]).toMatchObject({
      status: 'accepted',
      acceptedAt: acceptedAt.toISOString(),
      deliveredAt: null,
    });
    const confirmedAt = new Date(acceptedAt.getTime() + 1000);
    await NotificationJob.updateOne(
      { _id: jobs[0]._id },
      { $set: { 'providerStatus.state': 'delivered', confirmedDeliveredAt: confirmedAt } },
    );
    const delivered = await expectStatus(vendor.api.get(deliveryPath), 200);
    expect(delivered.body.history[0]).toMatchObject({
      status: 'delivered',
      deliveredAt: confirmedAt.toISOString(),
    });
  });
});

// ---- inventory intelligence ------------------------------------------------------------------

describe('inventory intelligence', () => {
  it('separates insufficient history from idle, and finds shortages and maintenance conflicts', async () => {
    await resetInsights();
    const category = await makeCategory(vendor.api, { name: 'Insight Cameras' });
    const fresh = await makeEquipment(vendor.api, category.id, { name: 'Brand New Gimbal X1' });
    await makeUnit(vendor.api, fresh.id);
    const old = await makeEquipment(vendor.api, category.id, { name: 'Old Unused Slider S2' });
    const oldUnit = await makeUnit(vendor.api, old.id);
    await EquipmentUnit.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(String(oldUnit.id)) },
      { $set: { createdAt: new Date(Date.now() - 60 * 86_400_000) } },
    );
    // A confirmed booking whose only unit then goes into maintenance → shortage + conflict.
    const booked = await confirmedRental(vendor.api, customer.api);
    const r = await Reservation.findById(booked.id).lean();
    await EquipmentUnit.collection.updateMany(
      { _id: { $in: r.allocatedUnits } },
      { $set: { status: 'maintenance' } },
    );
    const outlook = await capacityOutlook({ days: 14 });
    expect(outlook.rows.find((x) => x.equipmentId === String(r.items[0].equipment))).toMatchObject({
      level: 'shortage',
      committedPeak: 1,
      inServiceUnits: 0,
    });

    switchable.use(scripted([new AiProviderError('UNAVAILABLE', 'down')]));
    const res = await expectStatus(
      vendor.api.get('/vendor/business-ai/inventory-insights?period=last_30_days'),
      200,
    );
    const v = res.body.insights;
    expect(v.source).toBe('fallback');
    const row = (name) => v.rows.find((x) => x.name === name);
    expect(row('Brand New Gimbal X1').labels).toContain('insufficient_history');
    expect(row('Brand New Gimbal X1').labels).not.toContain('idle');
    expect(row('Brand New Gimbal X1').history.utilizationPercent).toBeNull();
    expect(row('Old Unused Slider S2').labels).toContain('idle');
    const shortRow = v.rows.find((x) => x.equipmentId === String(r.items[0].equipment));
    expect(shortRow.labels).toEqual(expect.arrayContaining(['shortage', 'maintenance_conflict']));
    expect(shortRow.current.inMaintenance).toBe(1);
    expect(v.recommendations.map((x) => x.kind)).toEqual(
      expect.arrayContaining(['shortage', 'maintenance', 'idle']),
    );
    expect(v.recommendations.every((x) => x.link.startsWith('/vendor/inventory/'))).toBe(true);
    // Revenue shares come from attributed rental revenue (no deposits) and add up.
    const share = v.rows.reduce((s, x) => s + x.history.revenue, 0);
    expect(share).toBe(v.fleet.attributedRevenue);
    // Cached per period; bad period refused.
    const again = await expectStatus(
      vendor.api.get('/vendor/business-ai/inventory-insights?period=last_30_days'),
      200,
    );
    expect(again.body.cached).toBe(true);
    await expectStatus(
      vendor.api.get('/vendor/business-ai/inventory-insights?period=next_year'),
      422,
    );
    // Nothing was changed by the analysis.
    expect((await Equipment.findById(old.id).lean()).status).toBe('active');
  });

  it('Flo reads the briefing and insights read-only', async () => {
    expect(BUSINESS_TOOLS.find((t) => t.name === 'dailyBriefing').readOnly).toBe(true);
    expect(BUSINESS_TOOLS.find((t) => t.name === 'inventoryInsights').readOnly).toBe(true);
    expect(planActionCalls('brief me')).toBeNull();
  });
});

// ---- package builder -------------------------------------------------------------------------

async function seedEventCatalogue() {
  const audio = await makeCategory(vendor.api, { name: 'Event Audio' });
  const light = await makeCategory(vendor.api, { name: 'Event Lighting' });
  const visual = await makeCategory(vendor.api, { name: 'Presentation' });
  const make = async (cat, name, units, dailyRate, securityDeposit) => {
    const e = await makeEquipment(vendor.api, cat.id, {
      name,
      pricing: { dailyRate, hourlyRate: null, securityDeposit },
    });
    for (let i = 0; i < units; i += 1) await makeUnit(vendor.api, e.id);
    return e;
  };
  return {
    speaker: await make(audio, 'Party PA Speaker', 4, 3000, 10000),
    mic: await make(audio, 'Wireless Microphone Kit', 6, 1000, 5000),
    light: await make(light, 'LED Panel Light', 8, 1500, 4000),
    projector: await make(visual, 'HD Projector', 2, 4000, 15000),
  };
}

async function newConversation(api = vendor.api) {
  return (await expectStatus(api.post('/vendor/business-ai/conversations', {}), 201)).body
    .conversation.id;
}
async function turn(conversation, name, args, api = vendor.api) {
  const provider = switchable.use(
    scripted([
      call(name, args),
      call('respond', {
        message: 'A draft card is ready for your review. Nothing has changed yet.',
      }),
    ]),
  );
  const res = await expectStatus(
    api.post(`/vendor/business-ai/conversations/${conversation}/messages`, { text: 'Please.' }),
    200,
  );
  const answer = res.body.messages[1];
  return {
    action: answer.structured.actions?.[0] ?? null,
    model: provider.seen[1]?.find((t) => t.role === 'tool')?.results?.[0]?.response,
  };
}
const confirm = (action, api = vendor.api) =>
  api.post(`/vendor/business-ai/actions/${action.id}/confirm`, { version: action.version });

describe('intelligent package builder', () => {
  let cat;
  beforeAll(async () => {
    cat = await seedEventCatalogue();
  });

  it('asks for missing facts instead of guessing', async () => {
    const c = await newConversation();
    const { action, model } = await turn(c, 'buildPackageDraft', { eventType: 'wedding' });
    expect(action).toBeNull();
    expect(model.data.missingInformation).toContain('guestCount');
  });

  it('recommends actual catalogue equipment with real prices, stock and deposits', async () => {
    const c = await newConversation();
    const { action } = await turn(c, 'buildPackageDraft', {
      eventType: 'birthday party',
      guestCount: 30,
      requirements: ['no camera'],
    });
    expect(action.kind).toBe('build_package');
    const doc = await VendorActionProposal.findById(action.id).lean();
    const { components } = doc.params.payload;
    const equipment = await Equipment.find({
      _id: op({ $in: components.map((x) => x.equipment) }),
    }).lean();
    expect(equipment).toHaveLength(components.length); // only real records
    let day = 0;
    let deposit = 0;
    for (const comp of components) {
      const e = equipment.find((x) => String(x._id) === String(comp.equipment));
      expect(comp.quantity).toBeLessThanOrEqual(e.unitCounts.available);
      expect(e.name).not.toMatch(/camera/i);
      day += e.pricing.dailyRate * comp.quantity;
      deposit += e.pricing.securityDeposit * comp.quantity;
    }
    expect(action.preview.money[0].amount).toBe(day);
    expect(action.preview.money.at(-1).amount).toBe(deposit);
    expect(action.preview.items.rows.reduce((s, r) => s + r.amount, 0)).toBe(day);
    expect(action.preview.warnings.join(' ')).toMatch(/compatibility/i);
    expect(action.preview.title).toMatch(/Package draft/);
  });

  it('fits a budget or says it cannot, and refines conversationally', async () => {
    const c = await newConversation();
    const { action: first } = await turn(c, 'buildPackageDraft', {
      eventType: 'university seminar',
      guestCount: 80,
      budget: 30_000,
      requirements: ['projector'],
    });
    const total = first.preview.money[0].amount;
    expect(total <= 30_000 || /above the budget/.test(first.preview.warnings.join(' '))).toBe(true);
    expect(first.preview.items.rows.some((r) => /Projector/.test(r.label))).toBe(true);

    const { action: added } = await turn(c, 'buildPackageDraft', {
      refine: true,
      add: [{ equipment: 'LED Panel Light', quantity: 2 }],
      name: 'Seminar Basic',
    });
    expect(added.preview.items.rows.some((r) => /LED Panel Light/.test(r.label))).toBe(true);
    expect(added.preview.facts.find((f) => f.label === 'Name').value).toBe('Seminar Basic');
    expect((await VendorActionProposal.findById(first.id).lean()).status).toBe('superseded');

    const { action: qty } = await turn(c, 'buildPackageDraft', {
      refine: true,
      setQuantities: [{ equipment: 'LED Panel Light', quantity: 3 }],
    });
    expect(qty.preview.items.rows.find((r) => /LED Panel Light/.test(r.label)).label).toMatch(
      /^3 ×/,
    );
    const { action: removed } = await turn(c, 'buildPackageDraft', {
      refine: true,
      remove: ['LED Panel Light'],
    });
    expect(removed.preview.items.rows.some((r) => /LED Panel Light/.test(r.label))).toBe(false);
    const { action: cheaper } = await turn(c, 'buildPackageDraft', { refine: true, budget: 6000 });
    expect(
      cheaper.preview.money[0].amount <= 6000 ||
        /above the budget/.test(cheaper.preview.warnings.join(' ')),
    ).toBe(true);

    // "Prepare again" rebuilds the same draft (refinements are not applied twice).
    const refreshed = (
      await expectStatus(
        vendor.api.post(`/vendor/business-ai/actions/${cheaper.id}/refresh`, {}),
        201,
      )
    ).body.action;
    expect(refreshed.preview.items.rows.map((r) => r.label)).toEqual(
      cheaper.preview.items.rows.map((r) => r.label),
    );
  });

  it('creates and publishes only on the staff confirmation, never a rental request', async () => {
    const c = await newConversation();
    const { action } = await turn(c, 'buildPackageDraft', {
      eventType: 'wedding',
      guestCount: 100,
      name: 'Wedding 100 Draft',
    });
    expect(await RentalPackage.exists({ name: 'Wedding 100 Draft' })).toBeNull();
    const rentalsBefore = await Reservation.countDocuments({});
    await expectStatus(confirm(action, vendorB.api), 404); // another staff member's card
    await expectStatus(
      customer.api.post(`/vendor/business-ai/actions/${action.id}/confirm`, {
        version: action.version,
      }),
      403,
    );
    const res = await expectStatus(confirm(action), 201);
    expect(res.body.action.status).toBe('executed');
    const pkg = await RentalPackage.findOne({ name: 'Wedding 100 Draft' }).lean();
    expect(pkg.status).toBe('active');
    expect(pkg.components.length).toBe(action.preview.items.rows.length);
    expect(await Reservation.countDocuments({})).toBe(rentalsBefore);
  });

  it('refuses a stale draft after an item price changed', async () => {
    const c = await newConversation();
    const { action } = await turn(c, 'buildPackageDraft', {
      eventType: 'party',
      guestCount: 40,
      name: 'Stale Party Draft',
    });
    const doc = await VendorActionProposal.findById(action.id).lean();
    await Equipment.updateOne(
      { _id: doc.params.payload.components[0].equipment },
      { $inc: { 'pricing.dailyRate': 100 } },
    );
    await expectStatus(confirm(action), 409);
    expect(await RentalPackage.exists({ name: 'Stale Party Draft' })).toBeNull();
    expect(cat.speaker).toBeTruthy();
  });

  it('keeps vendor tools out of customer Flo', () => {
    const customerNames = [
      ...AI_TOOLS.map((t) => t.name),
      ...toolDeclarations().map((t) => t.name),
    ];
    for (const name of ['buildPackageDraft', 'dailyBriefing', 'inventoryInsights'])
      expect(customerNames).not.toContain(name);
    expect(businessToolDeclarations().map((t) => t.name)).toEqual(
      expect.arrayContaining(['buildPackageDraft', 'dailyBriefing', 'inventoryInsights']),
    );
    expect(needsFor('photography shoot', ['professional']).needs.map((n) => n.need)).toEqual([
      'camera',
      'lighting',
      'tripod',
      'gimbal',
    ]);
    expect(planActionCalls('Create a wedding package for 100 guests')[0]).toMatchObject({
      name: 'buildPackageDraft',
      args: { eventType: 'wedding', guestCount: 100 },
    });
  });
});
