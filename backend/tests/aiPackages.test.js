/**
 * Flo and vendor packages (live finding at the catalogue launch): a package returned by
 * searchPackages is a verified record. An answer may recommend it and quote its totals,
 * and a package-only quote is accepted. Invented packages and invented amounts are
 * still rejected. Scripted providers drive the real orchestration, tools and validation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScriptedAiProvider } from '../src/modules/ai/providers.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus } from './inventoryHelpers.js';
import { at, iso } from './reservationHelpers.js';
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

const WITHHELD = /could not verify that answer/;

let ctx;
let ai;
let alice;
let pkg;

beforeAll(async () => {
  await connectTestDatabase();
  ai = switchableProvider();
  ctx = await createAiApp({ aiProvider: ai });
  const vendor = await signInAs(ctx.app, 'vendor');
  alice = await signInAs(ctx.app, 'customer', 'Alice Packages');
  const catalog = await seedCatalog(vendor.api, { units: 2 });
  // Beta Camera 3,000/day (20,000 deposit) + Wireless Microphone 2,000/day (10,000 deposit).
  pkg = (
    await expectStatus(
      vendor.api.post('/vendor/packages', {
        name: `Seminar Kit ${catalog.tag}`,
        description: 'Camera and microphone for a seminar.',
        components: [
          { equipment: catalog.items.budgetCamera.id, quantity: 1 },
          { equipment: catalog.items.microphone.id, quantity: 1 },
        ],
      }),
      201,
    )
  ).body.package;
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

describe('Flo answers about packages', () => {
  it('accepts a package from searchPackages as a recommendation, with its totals', async () => {
    ai.use(
      createScriptedAiProvider([
        callTool('searchPackages', { query: 'seminar' }),
        respondWith({
          message: `The ${pkg.name} costs Rs 5,000 per day, with Rs 30,000 in refundable deposits.`,
          recommendations: [{ equipment: pkg.slug, quantity: 1, reason: 'Fits a seminar' }],
        }),
      ]),
    );
    const answer = answerOf(await ask(alice.api, 'Which package suits a seminar?'));
    expect(answer.text).not.toMatch(WITHHELD);
    expect(answer.text).toContain('Rs 5,000 per day');
    expect(answer.structured.recommendations).toEqual([]);
    expect(answer.structured.actions).toContainEqual(
      expect.objectContaining({ type: 'view_package', params: { package: pkg.slug } }),
    );
  });

  it('accepts the totals of a package named only in the text', async () => {
    ai.use(
      createScriptedAiProvider([
        callTool('searchPackages', { query: 'seminar' }),
        respondWith({
          message: `${pkg.name}: Rs 5,000 a day plus a Rs 30,000 refundable deposit.`,
        }),
      ]),
    );
    const answer = answerOf(await ask(alice.api, 'How much is the seminar package?'));
    expect(answer.text).not.toMatch(WITHHELD);
  });

  it('accepts a package-only quote (no individual items)', async () => {
    const period = { startAt: iso(at(500)), endAt: iso(at(548)) }; // two days
    ai.use(
      createScriptedAiProvider([
        callTool('searchPackages', { query: 'seminar' }),
        callTool('calculateQuote', { packages: [{ package: pkg.slug, quantity: 1 }], ...period }),
        respondWith({
          message: `For two days the ${pkg.name} has a rental charge of Rs 10,000 and a refundable deposit of Rs 30,000, so Rs 40,000 is payable in total.`,
          actions: [{ type: 'view_package', package: pkg.slug }],
        }),
      ]),
    );
    const answer = answerOf(await ask(alice.api, 'Quote the seminar package for two days'));
    expect(answer.text).not.toMatch(WITHHELD);
    expect(answer.text).toContain('Rs 40,000');
  });

  it('still rejects an amount that is not the package total', async () => {
    const wrong = respondWith({
      message: `The ${pkg.name} costs Rs 4,000 per day.`,
      recommendations: [{ equipment: pkg.slug, quantity: 1 }],
    });
    const scripted = ai.use(
      createScriptedAiProvider([callTool('searchPackages', { query: 'seminar' }), wrong, wrong]),
    );
    const answer = answerOf(await ask(alice.api, 'Price of the seminar package?'));
    expect(answer.text).toMatch(WITHHELD);
    const rejection = scripted.requests[2].turns.at(-1).results[0].response.error;
    expect(rejection.problems.join(' ')).toMatch(/4000 is not a verified figure/);
  });

  it('still rejects a package that no tool returned', async () => {
    const invented = respondWith({
      message: 'Try our Mega Wedding package.',
      recommendations: [{ equipment: 'mega-wedding-package', quantity: 1 }],
    });
    ai.use(
      createScriptedAiProvider([
        callTool('searchPackages', { query: 'seminar' }),
        invented,
        invented,
      ]),
    );
    const answer = answerOf(await ask(alice.api, 'Any wedding package?'));
    expect(answer.text).toMatch(WITHHELD);
  });
});
