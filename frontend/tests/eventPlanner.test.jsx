/**
 * Batch D — Flo AI Event Planner in Ask RentFlow: the "Plan an event" starter in
 * both chats, the event plan card (server-priced estimate, customization through
 * the revise API, stale/changed plan handling, preparing and confirming the
 * rental request), Flo's mascot states and the pure plan logic.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import AssistantAvatar from '../src/features/assistant/AssistantAvatar.jsx';
import { ASSISTANT_MASCOT, MASCOT_STATES } from '../src/features/assistant/assistantMascot.js';
import { normalizeStructured } from '../src/features/assistant/structured.js';
import { clearConversationLifecycle } from '../src/features/assistant/chat/conversationLifecycle.js';
import {
  initialDraft,
  messageMascotState,
  normalizeEventPlan,
  planMascotState,
  proposeBlocker,
  reviseBodyFromDraft,
} from '../src/features/assistant/eventPlan/eventPlanModel.js';
import { callsTo, customerUser, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeEach(() => {
  resetCsrfToken();
  sessionStorage.clear();
  clearConversationLifecycle();
});

const V1 = 'a'.repeat(64);
const V2 = 'b'.repeat(64);

const row = (over = {}) => ({
  kind: 'equipment',
  slug: 'alpha-camera',
  name: 'Alpha Camera',
  brand: 'Sony',
  category: { name: 'Cameras', slug: 'cameras' },
  quantity: 2,
  role: 'essential',
  purpose: 'Ceremony and reception coverage',
  dailyRate: 6500,
  hourlyRate: 1200,
  unitDeposit: 50000,
  billing: '1 day (daily rate)',
  rentalCharge: 13000,
  depositTotal: 100000,
  includedAccessories: [],
  imageUrl: null,
  components: [],
  availability: { available: true, availableQuantity: 3, requestedQuantity: 2 },
  alternatives: [],
  ...over,
});

const LIGHT = row({
  slug: 'soft-light',
  name: 'Soft Light',
  category: { name: 'Lighting', slug: 'lighting' },
  quantity: 1,
  role: 'optional',
  purpose: 'Reception lighting',
  dailyRate: 2000,
  unitDeposit: 10000,
  rentalCharge: 2000,
  depositTotal: 10000,
  availability: { available: true, availableQuantity: 2, requestedQuantity: 1 },
});

function makePlan(over = {}) {
  return {
    id: 'plan1',
    status: 'current',
    current: true,
    stale: false,
    planVersion: V1,
    validUntil: '2026-12-10T10:30:00.000Z',
    supersededBy: null,
    proposal: null,
    estimate: true,
    label: 'Estimate — not a reservation',
    title: 'Wedding equipment plan',
    summary: {
      eventType: 'wedding',
      guestCount: 150,
      venue: 'outdoor',
      existingEquipment: [],
      preferences: [],
    },
    period: {
      startAt: '2026-12-20T05:00:00.000Z',
      endAt: '2026-12-21T05:00:00.000Z',
      text: 'Sun 20 Dec 2026, 10:00 PKT → Mon 21 Dec 2026, 10:00 PKT',
      billableHours: 24,
      duration: '1 day',
    },
    items: [row(), LIGHT],
    totals: {
      currency: 'PKR',
      rentalSubtotal: 15000,
      depositTotal: 110000,
      totalPayable: 125000,
      essential: { rentalSubtotal: 13000, depositTotal: 100000, totalPayable: 113000 },
      optional: { rentalSubtotal: 2000, depositTotal: 10000, totalPayable: 12000 },
      additionalCharges: [],
    },
    budget: {
      amount: 20000,
      basis: 'rental',
      status: 'within',
      explanation: 'The estimated rental charge is within your Rs 20,000 budget.',
    },
    availability: { allAvailable: true, unavailableCount: 0 },
    packageComparisons: [],
    limitations: ['Weather resistance is not recorded for Alpha Camera; check with the shop.'],
    notes: [],
    unresolved: [],
    pricedAt: '2026-12-10T10:00:00.000Z',
    quoteVersion: 'c'.repeat(64),
    ...over,
  };
}

const PROPOSAL = {
  id: 'p1',
  status: 'proposed',
  confirmable: true,
  quoteVersion: 'd'.repeat(64),
  startAt: '2026-12-20T05:00:00.000Z',
  endAt: '2026-12-21T05:00:00.000Z',
  period: 'Sun 20 Dec 2026, 10:00 PKT → Mon 21 Dec 2026, 10:00 PKT',
  billableHours: 24,
  duration: '1 day',
  lines: [
    {
      equipment: 'alpha-camera',
      name: 'Alpha Camera',
      package: null,
      quantity: 2,
      billing: '1 day (daily rate)',
      dailyRate: 6500,
      hourlyRate: 1200,
      unitCharge: 6500,
      rentalCharge: 13000,
      deposit: 100000,
    },
  ],
  availability: [],
  available: true,
  totals: {
    currency: 'PKR',
    rentalSubtotal: 13000,
    depositTotal: 100000,
    additionalCharges: [],
    totalPayable: 113000,
  },
  items: [{ equipment: 'alpha-camera', quantity: 2 }],
  packages: [],
  reservation: null,
  failure: null,
};

// ---- a small assistant backend ---------------------------------------------------------------

const signedInCustomer = { 'GET /auth/me': { body: { user: customerUser } } };
const STATUS = {
  body: {
    status: { enabled: true, source: 'mock', isRealAi: false, model: null, maxMessageChars: 2000 },
  },
};
const conv = (id) => ({ id, title: 'Wedding plan', messageCount: 2 });
const planMessage = (plan) => ({
  id: 'a1',
  role: 'assistant',
  text: 'Here is an estimated equipment plan for your wedding. This is an estimate, not a reservation.',
  source: 'mock',
  status: 'ok',
  toolsUsed: ['findEventEquipment', 'planEvent'],
  structured: { message: 'Here is an estimated plan.', eventPlan: plan },
  createdAt: '2026-12-10T10:00:01.000Z',
});

function chat(plan = makePlan(), extra = {}) {
  return mockApi({
    ...signedInCustomer,
    'GET /catalog/equipment': {
      body: { items: [], pagination: { page: 1, limit: 8, total: 0, pages: 0 } },
    },
    'GET /catalog/packages': { body: { items: [] } },
    'GET /customer/ai/status': STATUS,
    'GET /customer/ai/conversations': { body: { items: [], pagination: {} } },
    'POST /customer/ai/conversations': {
      status: 201,
      body: { conversation: conv('c1') },
    },
    'GET /customer/ai/conversations/c1': {
      body: { conversation: conv('c1'), messages: [planMessage(plan)] },
    },
    'POST /customer/ai/conversations/c1/messages': () => ({
      body: {
        conversation: conv('c1'),
        messages: [
          {
            id: 'u1',
            role: 'user',
            text: 'Plan my wedding',
            createdAt: '2026-12-10T10:00:00.000Z',
          },
          planMessage(plan),
        ],
      },
    }),
    ...extra,
  });
}

const launcher = () => screen.findByRole('button', { name: 'Ask RentFlow AI chat' });
async function sendInMini(text) {
  const box = await screen.findByLabelText('Message the assistant');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}
async function planInMini(plan, extra) {
  const api = chat(plan, extra);
  renderApp('/equipment');
  fireEvent.click(await launcher());
  await sendInMini('Plan my wedding');
  const card = await screen.findByRole('region', { name: 'Event plan' });
  return { api, card };
}
const body = (api, route, index = 0) => JSON.parse(callsTo(api, route)[index][1].body);
const floState = (card) => card.querySelector('[data-assistant-avatar]').dataset.state;

// ---- entry points ---------------------------------------------------------------------------

describe('Plan an event entry points', () => {
  it('the mini chat offers a "Plan an event" starter that sends the event intent', async () => {
    const api = chat();
    renderApp('/equipment');
    fireEvent.click(await launcher());
    fireEvent.click(await screen.findByRole('button', { name: /Plan an event/ }));
    expect(await screen.findByText(/Using context: event planner/)).toBeTruthy();
    await sendInMini('Help me plan the equipment for my event: a wedding on 20 Dec');
    await screen.findByRole('region', { name: 'Event plan' });
    expect(body(api, 'POST /customer/ai/conversations/c1/messages')).toMatchObject({
      context: { intent: 'event' },
    });
  });

  it('the full Ask RentFlow page offers the same starter', async () => {
    chat();
    renderApp('/assistant');
    const starters = await screen.findByRole('list', { name: 'Starting points' });
    fireEvent.click(within(starters).getByRole('button', { name: /Plan an event/ }));
    expect(await screen.findByText(/Using context: event planner/)).toBeTruthy();
    expect(screen.getByLabelText('Message the assistant').value).toMatch(/plan the equipment/i);
  });

  it('a natural request needs no starter: the plan from the server is rendered', async () => {
    const { card } = await planInMini();
    expect(within(card).getByText('Estimate — not a reservation')).toBeTruthy();
  });
});

// ---- the plan card --------------------------------------------------------------------------

describe('event plan card', () => {
  it('shows the server-priced estimate, deposits, budget and limitations — never a booking', async () => {
    const { api, card } = await planInMini();
    expect(within(card).getByText('Wedding equipment plan')).toBeTruthy();
    expect(within(card).getByText(/150 guests/)).toBeTruthy();
    expect(within(card).getByText('Outdoor')).toBeTruthy();
    const charges = within(card).getByRole('list', { name: 'Planned equipment' });
    expect(within(charges).getByRole('link', { name: '2 × Alpha Camera' })).toBeTruthy();
    expect(within(charges).getByText('Essential')).toBeTruthy();
    expect(within(charges).getByText('Optional')).toBeTruthy();
    const totals = within(card).getByLabelText('Estimated charges');
    expect(within(totals).getByText(/15,000/)).toBeTruthy();
    expect(within(totals).getByText(/110,000/)).toBeTruthy();
    expect(within(totals).getByText(/125,000/)).toBeTruthy();
    expect(within(card).getByText(/Essentials only/)).toBeTruthy();
    expect(within(card).getByText('Within budget')).toBeTruthy();
    expect(within(card).getByText(/Weather resistance is not recorded/)).toBeTruthy();
    expect(within(card).queryByText(/confirmed booking|reserved for you|guaranteed/i)).toBeNull();
    // Nothing is sent until the customer acts.
    expect(callsTo(api, 'POST /customer/ai/event-plans/plan1/propose')).toHaveLength(0);
    expect(floState(card)).toBe('excited');
  });

  it('unavailable items block preparing the request and offer available alternatives', async () => {
    const plan = makePlan({
      items: [
        row({
          availability: { available: false, availableQuantity: 1, requestedQuantity: 2 },
          alternatives: [
            {
              equipment: 'gamma-camera',
              name: 'Gamma Camera',
              quantity: 2,
              availableQuantity: 2,
              dailyRate: 5000,
              unitDeposit: 30000,
              rentalCharge: 10000,
              depositTotal: 60000,
            },
          ],
        }),
      ],
      availability: { allAvailable: false, unavailableCount: 1 },
      budget: null,
    });
    const replaced = makePlan({
      id: 'plan2',
      planVersion: V2,
      items: [row({ slug: 'gamma-camera', name: 'Gamma Camera', rentalCharge: 10000 })],
      budget: null,
    });
    const { api, card } = await planInMini(plan, {
      'POST /customer/ai/event-plans/plan1/revise': { status: 201, body: { plan: replaced } },
    });
    expect(within(card).getByText('Not available (1 of 2 free)')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Prepare rental request' }).disabled).toBe(
      true,
    );
    expect(within(card).getByText(/Remove or replace the unavailable items first/)).toBeTruthy();
    expect(floState(card)).toBe('error');

    fireEvent.click(
      within(card).getByRole('button', { name: 'Use Gamma Camera instead of Alpha Camera' }),
    );
    expect(await within(card).findByText(/Replaced Alpha Camera with Gamma Camera/)).toBeTruthy();
    expect(body(api, 'POST /customer/ai/event-plans/plan1/revise')).toEqual({
      planVersion: V1,
      replace: { from: { kind: 'equipment', slug: 'alpha-camera' }, to: 'gamma-camera' },
    });
    expect(within(card).getByRole('link', { name: '2 × Gamma Camera' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Prepare rental request' }).disabled).toBe(
      false,
    );
  });

  it('quantity, removal and essential/optional edits are sent together as one re-priced revision', async () => {
    const revised = makePlan({ id: 'plan2', planVersion: V2, items: [row({ quantity: 3 })] });
    const { api, card } = await planInMini(makePlan(), {
      'POST /customer/ai/event-plans/plan1/revise': { status: 201, body: { plan: revised } },
    });
    fireEvent.click(
      within(card).getByRole('button', { name: 'Increase quantity of Alpha Camera' }),
    );
    fireEvent.click(within(card).getByRole('button', { name: 'Remove Soft Light' }));
    expect(within(card).getByRole('button', { name: 'Prepare rental request' }).disabled).toBe(
      true,
    );
    expect(callsTo(api, 'POST /customer/ai/event-plans/plan1/revise')).toHaveLength(0);

    fireEvent.click(within(card).getByRole('button', { name: 'Update estimate' }));
    await within(card).findByRole('link', { name: '3 × Alpha Camera' });
    expect(body(api, 'POST /customer/ai/event-plans/plan1/revise')).toEqual({
      planVersion: V1,
      quantities: [{ kind: 'equipment', slug: 'alpha-camera', quantity: 3 }],
      remove: [{ kind: 'equipment', slug: 'soft-light' }],
    });
    expect(within(card).queryByRole('button', { name: 'Update estimate' })).toBeNull();
  });

  it('undo restores the server plan without any request', async () => {
    const { api, card } = await planInMini();
    fireEvent.click(within(card).getByRole('button', { name: 'Mark optional' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Undo changes' }));
    expect(within(card).queryByRole('button', { name: 'Update estimate' })).toBeNull();
    expect(callsTo(api, 'POST /customer/ai/event-plans/plan1/revise')).toHaveLength(0);
  });

  it('budget and dates are changed through the revise API with the plan version', async () => {
    const revised = makePlan({
      id: 'plan2',
      planVersion: V2,
      budget: {
        amount: 100000,
        basis: 'upfront',
        status: 'exceeds',
        explanation: 'The estimated total upfront payment (Rs 125,000) is over your budget.',
      },
    });
    const { api, card } = await planInMini(makePlan(), {
      'POST /customer/ai/event-plans/plan1/revise': { status: 201, body: { plan: revised } },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Change budget' }));
    const form = within(card).getByRole('form', { name: 'Change budget' });
    fireEvent.change(within(form).getByLabelText('Budget (PKR)'), {
      target: { value: '100000' },
    });
    fireEvent.change(within(form).getByLabelText('The budget covers'), {
      target: { value: 'upfront' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Compare with budget' }));
    expect(await within(card).findByText('Over budget')).toBeTruthy();
    expect(body(api, 'POST /customer/ai/event-plans/plan1/revise')).toEqual({
      planVersion: V1,
      budget: { amount: 100000, basis: 'upfront' },
    });
    expect(floState(card)).toBe('explaining');
  });

  it('a stale plan version is refused: the error shows and the current server state is loaded', async () => {
    const superseded = makePlan({ status: 'superseded', current: false, supersededBy: 'plan9' });
    const { api, card } = await planInMini(makePlan(), {
      'POST /customer/ai/event-plans/plan1/revise': {
        status: 409,
        body: {
          error: {
            code: 'PLAN_NOT_CURRENT',
            message: 'This plan was replaced by a newer one. Use the latest plan.',
          },
        },
      },
      'GET /customer/ai/event-plans/plan1': { body: { plan: superseded } },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Refresh' }));
    expect(await within(card).findByText(/replaced by a newer one/)).toBeTruthy();
    await within(card).findByText('Replaced by a newer plan');
    expect(callsTo(api, 'GET /customer/ai/event-plans/plan1')).toHaveLength(1);
    expect(within(card).queryByRole('button', { name: 'Prepare rental request' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Show the latest plan' })).toBeTruthy();
  });

  it('prepare → the ordinary rental request card → explicit confirm: submitted, pending shop confirmation', async () => {
    const proposed = makePlan({ status: 'proposed', current: false });
    const { api, card } = await planInMini(makePlan(), {
      'POST /customer/ai/event-plans/plan1/propose': {
        status: 201,
        body: { plan: proposed, proposal: PROPOSAL, replayed: false },
      },
      'POST /customer/ai/proposals/p1/confirm': {
        status: 201,
        body: {
          proposal: {
            ...PROPOSAL,
            status: 'submitted',
            confirmable: false,
            reservation: { reference: 'RF-ABC234', status: 'pending_confirmation' },
          },
          reservation: {
            reference: 'RF-ABC234',
            status: 'pending_confirmation',
            pricing: {
              billableHours: 24,
              rentalSubtotal: 13000,
              depositTotal: 100000,
              totalPayable: 113000,
            },
          },
          replayed: false,
        },
      },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Prepare rental request' }));
    const request = await within(card).findByRole('region', { name: 'Updated rental request' });
    expect(body(api, 'POST /customer/ai/event-plans/plan1/propose')).toEqual({ planVersion: V1 });
    expect(within(card).getByText('Rental request prepared')).toBeTruthy();
    // Preparing reserved nothing: confirmation is still the customer's click.
    expect(callsTo(api, 'POST /customer/ai/proposals/p1/confirm')).toHaveLength(0);
    expect(within(card).queryByRole('button', { name: 'Change budget' })).toBeNull();

    fireEvent.click(within(request).getByRole('button', { name: 'Confirm rental request' }));
    expect(await within(request).findByText(/Rental request RF-ABC234 submitted/)).toBeTruthy();
    expect(within(request).getByText(/not a confirmed booking yet/)).toBeTruthy();
    expect(body(api, 'POST /customer/ai/proposals/p1/confirm')).toEqual({
      quoteVersion: PROPOSAL.quoteVersion,
    });
    await waitFor(() => expect(floState(card)).toBe('success'));
  });

  it('changed prices on prepare show the re-priced plan instead of submitting', async () => {
    const repriced = makePlan({
      id: 'plan2',
      planVersion: V2,
      totals: { ...makePlan().totals, rentalSubtotal: 16000, totalPayable: 126000 },
    });
    const { card } = await planInMini(makePlan(), {
      'POST /customer/ai/event-plans/plan1/propose': {
        status: 409,
        body: {
          error: {
            code: 'PLAN_CHANGED',
            message: 'Prices changed since this estimate.',
            details: [{ plan: repriced }],
          },
        },
      },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Prepare rental request' }));
    expect(await within(card).findByText(/Prices changed since this estimate/)).toBeTruthy();
    expect(within(card).getByText(/126,000/)).toBeTruthy();
    expect(within(card).queryByRole('region', { name: 'Updated rental request' })).toBeNull();
  });

  it('a stale estimate must be refreshed before preparing the request', async () => {
    const { card } = await planInMini(makePlan({ status: 'stale', stale: true }));
    expect(within(card).getByText('Prices need refreshing')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Prepare rental request' }).disabled).toBe(
      true,
    );
    expect(within(card).getByText(/refresh the estimate first/)).toBeTruthy();
  });

  it('renders in the full page from conversation history, with its proposal', async () => {
    sessionStorage.setItem(`rentflow.assistant.conversation:${customerUser.id}`, 'c1');
    chat(makePlan({ status: 'proposed', current: false, proposal: PROPOSAL }), {
      'GET /customer/ai/conversations': {
        body: { items: [conv('c1')], pagination: {} },
      },
    });
    renderApp('/assistant', { state: { assistant: { conversationId: 'c1' } } });
    const card = await screen.findByRole('region', { name: 'Event plan' });
    expect(within(card).getByText('Rental request prepared')).toBeTruthy();
    expect(within(card).getByRole('region', { name: 'Updated rental request' })).toBeTruthy();
  });
});

// ---- Flo ------------------------------------------------------------------------------------

describe('Flo mascot', () => {
  it('every state has an approved pose and the avatar exposes the state', () => {
    for (const state of MASCOT_STATES) {
      expect(ASSISTANT_MASCOT.states[state]).toBeTruthy();
      const { container, unmount } = render(<AssistantAvatar state={state} />);
      const avatar = container.querySelector('[data-assistant-avatar]');
      expect(avatar.dataset.state).toBe(state);
      expect(avatar.dataset.assistantAvatar).toBe('mascot');
      expect(container.querySelector('img').getAttribute('alt')).toBe('');
      unmount();
    }
  });

  it('a failed pose falls back to the icon, and another pose still loads', () => {
    const mascot = { src: '/a.webp', states: { thinking: '/b.webp' } };
    const { container, rerender } = render(<AssistantAvatar mascot={mascot} />);
    fireEvent.error(container.querySelector('img'));
    expect(container.querySelector('[data-assistant-avatar]').dataset.assistantAvatar).toBe('icon');
    rerender(<AssistantAvatar mascot={mascot} state="thinking" />);
    expect(container.querySelector('img').getAttribute('src')).toBe('/b.webp');
  });

  it('the pose animation is disabled for reduced motion', () => {
    const css = readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/styles/index.css'),
      'utf8',
    );
    expect(css).toMatch(
      /prefers-reduced-motion: reduce\)\s*\{\s*\.rf-assistant-avatar img\s*\{\s*animation: none;/,
    );
  });

  it('states come from real plan state only', () => {
    const plan = normalizeEventPlan(makePlan());
    expect(planMascotState({ plan, busy: 'revise' })).toBe('searching');
    expect(planMascotState({ plan, busy: 'propose' })).toBe('processing');
    expect(planMascotState({ plan, busy: 'confirm' })).toBe('processing');
    expect(planMascotState({ plan, submitted: true })).toBe('success');
    expect(planMascotState({ plan, error: new Error('x') })).toBe('error');
    expect(planMascotState({ plan })).toBe('excited');
    expect(planMascotState({ plan: { ...plan, budget: null } })).toBe('explaining');
    expect(planMascotState({ plan: { ...plan, availability: { unavailableCount: 1 } } })).toBe(
      'error',
    );
    expect(messageMascotState({ role: 'assistant', status: 'ok', structured: {} })).toBe('idle');
    expect(messageMascotState(planMessage(makePlan()))).toBe('excited');
  });
});

// ---- pure logic -----------------------------------------------------------------------------

describe('event plan model', () => {
  it('rejects malformed plans and drops malformed rows', () => {
    expect(normalizeEventPlan(null)).toBeNull();
    expect(normalizeEventPlan({ ...makePlan(), planVersion: 'nope' })).toBeNull();
    expect(normalizeEventPlan({ ...makePlan(), totals: null })).toBeNull();
    const plan = normalizeEventPlan({
      ...makePlan(),
      items: [row(), { kind: 'equipment', slug: 'Bad Slug!', quantity: 1 }, 'junk'],
      limitations: ['ok', 3, ''],
    });
    expect(plan.items).toHaveLength(1);
    expect(plan.limitations).toEqual(['ok']);
    expect(normalizeStructured({ eventPlan: { id: 'x' } }).eventPlan).toBeNull();
    expect(normalizeStructured({ eventPlan: makePlan() }).eventPlan.id).toBe('plan1');
  });

  it('builds strict revise bodies with only what changed', () => {
    const plan = normalizeEventPlan(makePlan());
    const draft = initialDraft(plan);
    expect(reviseBodyFromDraft(plan, draft)).toEqual({ planVersion: V1 });
    draft['equipment:soft-light'] = { quantity: 1, removed: false, role: 'essential' };
    expect(reviseBodyFromDraft(plan, draft)).toEqual({
      planVersion: V1,
      roles: [{ kind: 'equipment', slug: 'soft-light', role: 'essential' }],
    });
    expect(proposeBlocker(plan, draft)).toMatch(/Update the estimate/);
    expect(proposeBlocker(plan, initialDraft(plan))).toBeNull();
    expect(proposeBlocker({ ...plan, status: 'superseded' }, initialDraft(plan))).toMatch(
      /no longer current/,
    );
  });
});
