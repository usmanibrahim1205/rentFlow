/**
 * Phase 8 §2 — Phase 7 follow-up corrections: combined budget enforcement,
 * entity-bound factual validation, mandatory tool execution, efficiency
 * bounds (cache, provider-call budget, deadline) and atomic usage limits.
 * Scripted providers drive the real orchestration, tools and validation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiRequestLog } from '../src/modules/ai/ai.models.js';
import { evaluateBudget, parseBudget } from '../src/modules/ai/budget.js';
import { runToolLoop } from '../src/modules/ai/loop.js';
import { AiProviderError, createScriptedAiProvider } from '../src/modules/ai/providers.js';
import { reserveUsage } from '../src/modules/ai/usage.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus } from './inventoryHelpers.js';
import { at, book, iso, selection } from './reservationHelpers.js';
import {
  answerOf,
  ask,
  callTool,
  createAiApp,
  respondWith,
  seedCatalog,
  signInAs,
  switchableProvider,
} from './aiHelpers.js';

let ctx;
let ai;
let alice;
let vendor;
let catalog;
const period = { startAt: iso(at(500)), endAt: iso(at(524)) }; // exactly one day
const slugOf = (key) => catalog.items[key].slug;

beforeAll(async () => {
  await connectTestDatabase();
  ai = switchableProvider();
  ctx = await createAiApp({ aiProvider: ai });
  vendor = await signInAs(ctx.app, 'vendor');
  alice = await signInAs(ctx.app, 'customer', 'Alice Budget');
  catalog = await seedCatalog(vendor.api, { units: 2 });
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

describe('budget parsing and evaluation', () => {
  it('reads amount, period and basis deterministically', () => {
    expect(parseBudget('My budget is 5000 per day')).toMatchObject({
      amount: 5000,
      per: 'day',
      basis: 'unclear',
    });
    expect(parseBudget('under Rs 20,000 including deposit')).toMatchObject({
      amount: 20000,
      per: 'total',
      basis: 'upfront',
    });
    expect(parseBudget('budget 5k rental only, roz ka')).toMatchObject({
      amount: 5000,
      per: 'day',
      basis: 'rental',
    });
    expect(parseBudget('Mujhe 10,000 rupay tak ka setup chahiye')).toMatchObject({
      amount: 10000,
      per: 'total',
    });
    expect(parseBudget('مجھے 8000 روپے تک کیمرہ چاہیے')).toMatchObject({ amount: 8000 });
    expect(parseBudget('I need 2 cameras for 3 days')).toBeNull();
  });

  it('a combined total over budget is "exceeds" even when every item fits alone', () => {
    const quote = {
      billableHours: 24,
      totals: { rentalSubtotal: 6800, depositTotal: 39000, totalPayable: 45800 },
    };
    expect(evaluateBudget({ amount: 5000, per: 'day', basis: 'unclear' }, { quote })).toMatchObject(
      {
        status: 'exceeds',
        basis: 'rental',
        compared: { rentalPerDay: 6800 },
      },
    );
  });

  it('distinguishes rental-only from total upfront, and asks when it matters', () => {
    const quote = {
      billableHours: 48,
      totals: { rentalSubtotal: 6000, depositTotal: 20000, totalPayable: 26000 },
    };
    expect(evaluateBudget({ amount: 10000, per: 'total', basis: 'rental' }, { quote }).status).toBe(
      'within',
    );
    expect(
      evaluateBudget({ amount: 10000, per: 'total', basis: 'upfront' }, { quote }).status,
    ).toBe('exceeds');
    expect(
      evaluateBudget({ amount: 10000, per: 'total', basis: 'unclear' }, { quote }),
    ).toMatchObject({
      status: 'depends_on_basis',
      needsBasis: true,
    });
    expect(
      evaluateBudget({ amount: 30000, per: 'total', basis: 'unclear' }, { quote }).status,
    ).toBe('within');
    // Per-day budget over two days: 3,000 per day.
    expect(evaluateBudget({ amount: 3000, per: 'day', basis: 'unclear' }, { quote }).status).toBe(
      'within',
    );
  });

  it('without dates: preliminary per-day estimate, or insufficient information for a total budget', () => {
    const items = [
      { pricing: { dailyRate: 3000, securityDeposit: 20000 }, quantity: 1 },
      { pricing: { dailyRate: 2000, securityDeposit: 10000 }, quantity: 2 },
    ];
    expect(evaluateBudget({ amount: 6000, per: 'day', basis: 'unclear' }, { items })).toMatchObject(
      {
        status: 'exceeds',
        preliminary: true,
        compared: { rentalPerDay: 7000, deposit: 40000 },
      },
    );
    expect(
      evaluateBudget({ amount: 50000, per: 'total', basis: 'unclear' }, { items }).status,
    ).toBe('insufficient_information');
  });
});

describe('budget enforcement through the assistant', () => {
  const kit = () => ({
    title: 'Interview kit',
    items: [
      { equipment: slugOf('budgetCamera'), quantity: 1, purpose: 'Camera' },
      { equipment: slugOf('microphone'), quantity: 1, purpose: 'Audio' },
      { equipment: slugOf('light'), quantity: 1, purpose: 'Light' },
    ],
  });

  it('rejects "within budget" when items fit individually but the verified total does not', async () => {
    const scripted = ai.use(
      createScriptedAiProvider([
        callTool('searchEquipment', { query: 'camera microphone light' }),
        respondWith({ message: 'All of these are within your budget.', bundle: kit() }),
        respondWith({ message: 'Here is an interview kit.', bundle: kit() }),
      ]),
    );
    const answer = answerOf(
      await ask(alice.api, 'Interview setup, budget 5000 per day', {
        intent: 'package',
        selection: { items: [], ...period },
      }),
    );
    const rejection = scripted.requests[2].turns.at(-1).results[0].response.error;
    expect(rejection.problems.join(' ')).toMatch(/combined total exceeds the budget/);
    // 3,000 + 2,000 + 1,800 = 6,800 per day > 5,000 although each item is below 5,000.
    expect(answer.structured.budget).toMatchObject({
      status: 'exceeds',
      per: 'day',
      preliminary: false,
      compared: { rentalCharge: 6800, rentalPerDay: 6800, deposit: 39000, totalUpfront: 45800 },
    });
    const fact = answer.structured.facts.find((f) => f.kind === 'budget');
    expect(fact.text).toMatch(/over your Rs 5,000 per day budget/);
    expect(answer.structured.bundle.quote.totals.rentalSubtotal).toBe(6800);
    expect(answer.toolsUsed).toContain('calculateQuote'); // fetched by the orchestrator
  });

  it('asks whether a total budget is rental-only when the deposit changes the answer', async () => {
    ai.use(
      createScriptedAiProvider([
        callTool('getEquipmentDetails', { equipment: slugOf('budgetCamera') }),
        respondWith({
          message: 'A good beginner camera.',
          bundle: {
            title: 'Camera',
            items: [{ equipment: slugOf('budgetCamera'), quantity: 1, purpose: 'Camera' }],
          },
        }),
      ]),
    );
    const answer = answerOf(
      await ask(alice.api, 'A camera for one day, my budget is 10,000 total', {
        selection: { items: [], ...period },
      }),
    );
    expect(answer.structured.budget.status).toBe('depends_on_basis'); // rental 3,000; upfront 23,000
    expect(answer.structured.followUpQuestions[0]).toMatch(
      /rental charge only, or for the total upfront/,
    );
  });

  it('labels an undated estimate as preliminary', async () => {
    ai.use(
      createScriptedAiProvider([
        callTool('getEquipmentDetails', { equipment: slugOf('microphone') }),
        respondWith({
          message: 'Two microphones.',
          bundle: {
            title: 'Mics',
            items: [{ equipment: slugOf('microphone'), quantity: 2, purpose: 'Audio' }],
          },
        }),
      ]),
    );
    const answer = answerOf(await ask(alice.api, 'Podcast mics, budget Rs 5,000 per day'));
    expect(answer.structured.budget).toMatchObject({ status: 'within', preliminary: true });
    expect(answer.structured.facts.map((f) => f.text).join(' ')).toMatch(
      /Preliminary estimate \(no dates\)/,
    );
    expect(answer.structured.verification.incomplete).toContain(
      'availability_not_checked_no_dates',
    );
  });
});

describe('entity-bound factual validation', () => {
  it('a price from a tool result about a DIFFERENT item is rejected', async () => {
    const scripted = ai.use(
      createScriptedAiProvider([
        callTool('searchEquipment', { query: 'camera tripod' }),
        // The camera (Rs 6,500) was in the search results, but only the tripod is cited.
        respondWith({
          message: 'The tripod costs Rs 6,500 per day.',
          recommendations: [{ equipment: slugOf('tripod'), reason: 'Steady' }],
        }),
        respondWith({
          message: 'The tripod costs Rs 1,500 per day.',
          recommendations: [{ equipment: slugOf('tripod'), reason: 'Steady' }],
        }),
      ]),
    );
    const answer = answerOf(await ask(alice.api, 'Tripod?'));
    expect(scripted.requests[2].turns.at(-1).results[0].response.error.problems.join(' ')).toMatch(
      /amount 6500 is not a verified figure of the items/,
    );
    expect(answer.status).toBe('ok');
  });

  it('cannot mention a reservation the customer does not own and did not type', async () => {
    const bob = await signInAs(ctx.app, 'customer', 'Bob Other');
    const res = await expectStatus(
      book(
        bob.api,
        selection({
          items: [{ equipment: slugOf('tripod'), quantity: 1 }],
          startAt: at(600),
          endAt: at(610),
        }),
      ),
      201,
    );
    ai.use(
      createScriptedAiProvider([
        respondWith({
          message: `Also, reservation ${res.body.reservation.reference} is confirmed.`,
        }),
        respondWith({ message: 'I can only discuss your own reservations.' }),
      ]),
    );
    const answer = answerOf(await ask(alice.api, 'Anything else?'));
    expect(answer.text).toBe('I can only discuss your own reservations.');
  });
});

describe('mandatory tool execution', () => {
  it('a dated recommendation gets an availability check even if the model skipped it', async () => {
    const scripted = ai.use(
      createScriptedAiProvider([
        callTool('searchEquipment', { query: 'camera' }),
        respondWith({
          message: 'This camera suits you.',
          recommendations: [{ equipment: slugOf('camera'), reason: 'Full frame' }],
        }),
      ]),
    );
    const answer = answerOf(
      await ask(alice.api, 'Camera for my dates', { selection: { items: [], ...period } }),
    );
    expect(scripted.requests).toHaveLength(2); // no extra model round
    expect(answer.structured.recommendations[0].availability).toMatchObject({
      status: 'available',
    });
    expect(answer.structured.verification.autoFetched).toContain('checkAvailability');
  });

  it('a cited own reservation is loaded from the customer record before validation', async () => {
    const res = await expectStatus(
      book(
        alice.api,
        selection({
          items: [{ equipment: slugOf('light'), quantity: 1 }],
          startAt: at(700),
          endAt: at(710),
        }),
      ),
      201,
    );
    const ref = res.body.reservation.reference;
    ai.use(
      createScriptedAiProvider([
        respondWith({
          message: `Here is ${ref}.`,
          actions: [{ type: 'view_reservation', reference: ref }],
        }),
      ]),
    );
    const answer = answerOf(await ask(alice.api, `Status of ${ref}?`));
    expect(answer.structured.verification.autoFetched).toContain('getMyRentalDetails');
    expect(answer.structured.facts.find((f) => f.kind === 'reservation').text).toMatch(
      new RegExp(`${ref}: pending confirmation; pickup .* PKT`),
    );
  });

  it('without dates, alternatives are marked as not availability-checked (never invented)', async () => {
    ai.use(
      createScriptedAiProvider([
        callTool('searchEquipment', { query: 'camera' }),
        respondWith({
          message: 'Consider this one.',
          alternatives: [{ equipment: slugOf('budgetCamera'), reason: 'Cheaper' }],
        }),
      ]),
    );
    const answer = answerOf(await ask(alice.api, 'Something cheaper?'));
    expect(answer.structured.alternatives[0].availability.status).toBe('unchecked');
    expect(answer.structured.verification.incomplete).toEqual([
      'availability_not_checked_no_dates',
    ]);
  });
});

describe('efficiency bounds', () => {
  it('compact declarations: no nested property descriptions are sent', async () => {
    const scripted = ai.use(createScriptedAiProvider([respondWith({ message: 'Hello.' })]));
    answerOf(await ask(alice.api, 'Hi'));
    const sent = JSON.stringify(scripted.requests[0].tools);
    // 7,324 characters before Phase 8; the account-aware assistant added getMyAccount and
    // prepareRentalRequest (≈ 700 characters with compact descriptions).
    expect(sent.length).toBeLessThan(6600);
    expect(
      scripted.requests[0].tools.find((t) => t.name === 'searchEquipment').parameters.properties
        .query,
    ).toEqual({
      type: 'string',
    });
  });

  it('a provider-call budget stops the loop (retries count against it)', async () => {
    const tight = await createAiApp({ aiProvider: ai, env: { AI_MAX_PROVIDER_CALLS: '3' } });
    const customer = await signInAs(tight.app, 'customer');
    let n = 0;
    const scripted = ai.use(
      createScriptedAiProvider([
        () => ({ ...callTool('searchEquipment', { query: `x${(n += 1)}` }), attempts: 2 }),
      ]),
    );
    const answer = answerOf(await ask(customer.api, 'loop'));
    expect(answer.status).toBe('degraded');
    expect(scripted.requests).toHaveLength(2); // 2 + 2 HTTP attempts ≥ budget 3
    const log = await AiRequestLog.findOne({ user: customer.user._id }).lean();
    expect(log).toMatchObject({
      errorCode: 'PROVIDER_CALL_BUDGET',
      httpAttempts: 4,
      providerCalls: 2,
    });
    await tight.cleanup();
  });

  it('catalogue searches are capped per answer (live finding: one search per round)', async () => {
    let n = 0;
    const scripted = ai.use(
      createScriptedAiProvider([
        () => callTool('searchEquipment', { query: `term ${(n += 1)}` }),
        () => callTool('searchEquipment', { query: `term ${(n += 1)}` }),
        () => callTool('searchEquipment', { query: `term ${(n += 1)}` }),
        respondWith({ message: 'Here are some options.' }),
      ]),
    );
    answerOf(await ask(alice.api, 'Many searches'));
    const third = scripted.requests[3].turns.at(-1).results[0].response;
    expect(third.error.code).toBe('TOOL_LIMIT');
    expect(scripted.requests[3].allowedTools).toEqual(['respond']);
    expect(scripted.requests).toHaveLength(4);
  });

  it('a total request deadline stops a slow loop', async () => {
    const slow = {
      kind: 'mock',
      model: 'slow',
      async generate() {
        await new Promise((r) => setTimeout(r, 60));
        return {
          calls: [{ id: 'a', name: 'listCategories', args: { n: Math.random() } }],
          attempts: 1,
        };
      },
    };
    await expect(
      runToolLoop({
        provider: slow,
        system: 's',
        turns: [{ role: 'user', text: 'x' }],
        tools: [],
        execute: async () => ({ ok: true, data: {} }),
        isKnownTool: () => true,
        validate: async () => ({ response: {} }),
        fallback: () => ({}),
        limits: {
          maxToolCalls: 50,
          maxProviderCalls: 50,
          deadlineMs: 100,
          maxRetries: 0,
          maxOutputTokens: 10,
        },
      }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('provider failures report the HTTP attempts they used', async () => {
    ai.use(
      createScriptedAiProvider([
        Object.assign(new AiProviderError('PROVIDER_ERROR', 'overloaded', { retryable: true }), {
          attempts: 3,
        }),
      ]),
    );
    const res = await ask(alice.api, 'Hello?');
    expect(res.status).toBe(503);
    const log = await AiRequestLog.findOne({ user: alice.user._id }).sort({ createdAt: -1 }).lean();
    expect(log.httpAttempts).toBe(3);
  });
});

describe('usage limits under concurrency', () => {
  it('parallel reservations cannot exceed the per-minute allowance', async () => {
    const user = (await signInAs(ctx.app, 'vendor')).user;
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        reserveUsage({
          user,
          feature: 'inspection_analysis',
          limits: { perMinute: 3, perDay: 100 },
          provider: 'mock',
          model: 'm',
        }),
      ),
    );
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(3);
    expect(
      attempts
        .filter((a) => a.status === 'rejected')
        .every((a) => a.reason.code === 'AI_RATE_LIMITED'),
    ).toBe(true);
    // Text analysis draws from a separate allowance.
    await reserveUsage({
      user,
      feature: 'business_insights',
      limits: { perMinute: 3, perDay: 100 },
      provider: 'mock',
      model: 'm',
    });
  });
});
