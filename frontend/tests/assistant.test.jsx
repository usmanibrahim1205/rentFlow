import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, customerUser, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { CART_ITEM, makeQuote, PERIOD, seedCart } from './rentalFixtures.js';

beforeEach(() => {
  resetCsrfToken();
  sessionStorage.clear();
});

const signedInCustomer = { 'GET /auth/me': { body: { user: customerUser } } };
const bodyOf = (call) => JSON.parse(call[1].body);
const STATUS = {
  body: {
    status: {
      enabled: true,
      source: 'mock',
      isRealAi: false,
      model: 'rentflow-mock-1',
      maxMessageChars: 2000,
    },
  },
};
const conversation = (overrides = {}) => ({
  id: 'c1',
  title: 'Camera for a wedding',
  messageCount: 2,
  lastMessageAt: '2026-11-25T05:00:00.000Z',
  createdAt: '2026-11-25T05:00:00.000Z',
  updatedAt: '2026-11-25T05:00:00.000Z',
  ...overrides,
});
const card = (slug, name, dailyRate = 6500) => ({
  slug,
  name,
  brand: 'Sony',
  model: 'A7',
  category: { name: 'Cameras', slug: 'cameras' },
  imageUrl: null,
  pricing: { currency: 'PKR', dailyRate, hourlyRate: null, securityDeposit: 50000 },
  includedAccessories: ['Battery'],
});
const ISO_START = '2026-12-10T05:00:00.000Z';
const ISO_END = '2026-12-11T05:00:00.000Z';

function answer(structured, overrides = {}) {
  return {
    id: 'm2',
    role: 'assistant',
    text: structured.message ?? 'Here you go.',
    source: 'mock',
    model: 'rentflow-mock-1',
    status: 'ok',
    toolsUsed: ['searchEquipment'],
    createdAt: '2026-11-25T05:00:01.000Z',
    structured: {
      message: 'Here you go.',
      recommendations: [],
      bundle: null,
      comparison: null,
      missingEssentials: [],
      alternatives: [],
      followUpQuestions: [],
      actions: [],
      supportEscalation: null,
      quote: null,
      extensionQuote: null,
      ...structured,
    },
    ...overrides,
  };
}
const userMessage = (text) => ({
  id: 'm1',
  role: 'user',
  text,
  createdAt: '2026-11-25T05:00:00.000Z',
});

/** A customer with an empty assistant whose next answer is `reply`. */
function assistantApi(reply, extra = {}) {
  let items = [];
  return mockApi({
    ...signedInCustomer,
    'GET /customer/ai/status': STATUS,
    'GET /customer/ai/conversations': () => ({
      body: { items, pagination: { page: 1, limit: 30, total: items.length, totalPages: 1 } },
    }),
    'POST /customer/ai/conversations': () => ({
      status: 201,
      body: { conversation: conversation({ messageCount: 0, title: 'New conversation' }) },
    }),
    'GET /customer/ai/conversations/c1': () => ({
      body: { conversation: conversation(), messages: [] },
    }),
    'POST /customer/ai/conversations/c1/messages': (init) => {
      items = [conversation()];
      const r = typeof reply === 'function' ? reply(init) : reply;
      if (r.status && r.status >= 400) return r;
      return {
        body: {
          conversation: conversation(),
          messages: [userMessage(JSON.parse(init.body).text), r],
        },
      };
    },
    ...extra,
  });
}

async function sendMessage(text) {
  const box = await screen.findByLabelText('Message the assistant');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

describe('assistant conversation interface', () => {
  it('sends a message and shows both sides, labelled as test output, with history', async () => {
    const fetchMock = assistantApi(
      answer({
        message: 'Here are 1 options.',
        recommendations: [
          {
            equipment: card('sony-a7', 'Sony A7'),
            reason: 'Full-frame',
            availability: { status: 'unchecked' },
          },
        ],
        followUpQuestions: ['What dates do you need it for?'],
      }),
    );
    renderApp('/assistant');
    expect(
      await screen.findByText(/deterministic mock assistant, not a real AI model/),
    ).toBeTruthy();
    await sendMessage('I need a camera for a wedding');
    const messages = await screen.findByRole('list', { name: 'Messages' });
    expect(await within(messages).findByText('I need a camera for a wedding')).toBeTruthy();
    expect(within(messages).getByText('Here are 1 options.')).toBeTruthy();
    expect(
      within(messages).getByText('Test assistant — deterministic mock, not real AI'),
    ).toBeTruthy();
    const body = bodyOf(callsTo(fetchMock, 'POST /customer/ai/conversations/c1/messages')[0]);
    expect(body).toEqual({ text: 'I need a camera for a wedding' });
    // Conversation list refreshes; recommendation card shows verified data.
    expect(await screen.findByRole('button', { name: 'Camera for a wedding' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sony A7' }).getAttribute('href')).toBe(
      '/equipment/sony-a7',
    );
    // The verified catalogue price (not a model-written figure) is shown on the card.
    const recommended = screen.getByRole('link', { name: 'Sony A7' }).closest('li');
    expect(recommended.textContent).toMatch(/Rs\s?6,500\s*\/ day/);
    expect(screen.getByText('Availability not checked')).toBeTruthy();
    expect(screen.getByText(/Recommendations are not reservations/)).toBeTruthy();
  });

  it('deletes a conversation', async () => {
    let items = [conversation()];
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /customer/ai/status': STATUS,
      'GET /customer/ai/conversations': () => ({
        body: { items, pagination: { page: 1, limit: 30, total: items.length, totalPages: 1 } },
      }),
      'DELETE /customer/ai/conversations/c1': () => {
        items = [];
        return { status: 204, body: null };
      },
    });
    renderApp('/assistant');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete conversation Camera for a wedding' }),
    );
    // Phase 9C: deletion is confirmed in a dialog first.
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, 'DELETE /customer/ai/conversations/c1')).toHaveLength(1),
    );
    expect(await screen.findByText('No conversations yet.')).toBeTruthy();
  });

  it('shows an unavailable state when AI is disabled, keeping the rest of the app reachable', async () => {
    mockApi({
      ...signedInCustomer,
      'GET /customer/ai/status': {
        body: {
          status: {
            enabled: false,
            source: 'disabled',
            isRealAi: false,
            model: null,
            maxMessageChars: 2000,
          },
        },
      },
      'GET /customer/ai/conversations': {
        body: { items: [], pagination: { page: 1, limit: 30, total: 0, totalPages: 1 } },
      },
    });
    renderApp('/assistant');
    expect(await screen.findByText('The assistant is not available right now.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'browse equipment' }).getAttribute('href')).toBe(
      '/equipment',
    );
    expect(screen.queryByLabelText('Message the assistant')).toBeNull();
  });

  it('keeps the message and offers Retry after a provider failure', async () => {
    let fail = true;
    const fetchMock = assistantApi(() =>
      fail
        ? {
            status: 503,
            body: {
              error: {
                code: 'AI_PROVIDER_ERROR',
                message: 'The AI service is unavailable right now.',
                details: [{ retryable: true }],
              },
            },
          }
        : answer({ message: 'Back online.' }),
    );
    renderApp('/assistant');
    await sendMessage('Hello');
    expect(await screen.findByText('The AI service is unavailable right now.')).toBeTruthy();
    // The composer cleared on send; the failed message itself keeps the text and Retry.
    expect(screen.getByLabelText('Message the assistant').value).toBe('');
    expect(screen.getByText('Hello').closest('[data-status]').dataset.status).toBe('failed');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Back online.')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /customer/ai/conversations/c1/messages')).toHaveLength(2);
  });
});

describe('structured content', () => {
  it('renders comparison tables with unknown values and separates AI interpretation', async () => {
    assistantApi(
      answer({
        message: 'Comparison.',
        comparison: {
          items: [
            {
              ...card('sony-a7', 'Sony A7'),
              availability: { status: 'available', availableQuantity: 1, requestedQuantity: 1 },
              periodPrice: { rentalCharge: 6500 },
            },
            {
              ...card('canon-r50', 'Canon R50', 3000),
              availability: { status: 'unavailable', availableQuantity: 0, requestedQuantity: 1 },
              periodPrice: null,
            },
          ],
          rows: [
            { key: 'Daily rate (PKR)', values: [6500, 3000], source: 'catalogue' },
            { key: 'Video', values: ['4K 60p', null], source: 'catalogue' },
          ],
          notes: [
            {
              equipment: 'sony-a7',
              strengths: ['Better video'],
              limitations: [],
              bestFor: 'events',
            },
          ],
          recommended: 'sony-a7',
          reasoning: 'Available for your dates.',
        },
      }),
    );
    renderApp('/assistant');
    await sendMessage('Compare');
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Unknown')).toBeTruthy();
    expect(within(table).getByText('4K 60p')).toBeTruthy();
    expect(within(table).getByText('Suggested')).toBeTruthy();
    expect(within(table).getByText(/Not available \(0 of 1 free\)/)).toBeTruthy();
    expect(screen.getByText('Assistant’s interpretation')).toBeTruthy();
    expect(screen.getByText(/\+ Better video/)).toBeTruthy();
  });

  it('lets the customer edit a bundle and add it to the cart with the checked period', async () => {
    assistantApi(
      answer({
        message: 'Kit.',
        bundle: {
          title: 'Interview kit',
          useCase: 'interviews',
          items: [
            {
              equipment: card('sony-a7', 'Sony A7'),
              quantity: 1,
              purpose: 'Main camera',
              availability: { status: 'available', availableQuantity: 1, requestedQuantity: 1 },
            },
            {
              equipment: card('rode-mic', 'Rode Mic', 2000),
              quantity: 1,
              purpose: 'Audio',
              availability: { status: 'available', availableQuantity: 2, requestedQuantity: 1 },
            },
            {
              equipment: card('led-light', 'LED Light', 1800),
              quantity: 1,
              purpose: 'Light',
              availability: { status: 'available', availableQuantity: 1, requestedQuantity: 1 },
            },
          ],
          quote: {
            quoteVersion: 'v1',
            startAt: ISO_START,
            endAt: ISO_END,
            billableHours: 24,
            lines: [],
            totals: {
              currency: 'PKR',
              rentalSubtotal: 10300,
              depositTotal: 70000,
              totalPayable: 80300,
            },
            available: true,
          },
        },
      }),
    );
    renderApp('/assistant');
    await sendMessage('Build a kit');
    const bundle = await screen.findByRole('region', { name: 'Suggested bundle' });
    expect(within(bundle).getByText(/Rs\s?70,000/)).toBeTruthy();
    fireEvent.click(within(bundle).getByRole('button', { name: 'Remove LED Light' }));
    fireEvent.change(within(bundle).getByLabelText('Quantity for Rode Mic'), {
      target: { value: '2' },
    });
    expect(within(bundle).getByText(/your edited bundle is re-quoted in the cart/)).toBeTruthy();
    fireEvent.click(within(bundle).getByRole('button', { name: 'Add 2 items to rental cart' }));
    expect(
      await within(bundle).findByText(/the price and availability are checked again there/),
    ).toBeTruthy();
    const cart = JSON.parse(sessionStorage.getItem('rentflow.rental'));
    expect(cart.items).toEqual([
      { slug: 'sony-a7', name: 'Sony A7', quantity: 1 },
      { slug: 'rode-mic', name: 'Rode Mic', quantity: 2 },
    ]);
    expect(cart.period.start).toMatch(/^2026-12-10T10:00$/); // Karachi wall time of the checked period
  });

  it('missing essentials can be dismissed and say when compatibility is unknown', async () => {
    assistantApi(
      answer({
        message: 'Possibly missing.',
        missingEssentials: [
          {
            need: 'Memory card',
            level: 'essential',
            reason: 'Storage',
            equipment: card('sd-card', 'SD Card', 300),
            compatibility: 'unknown',
          },
          {
            need: 'Tripod',
            level: 'recommended',
            reason: 'Stability',
            equipment: null,
            compatibility: 'unknown',
          },
        ],
      }),
    );
    renderApp('/assistant');
    await sendMessage('What am I missing?');
    const section = await screen.findByRole('region', { name: 'Possibly missing essentials' });
    expect(within(section).getAllByText(/Compatibility not confirmed/)).toHaveLength(2);
    expect(within(section).getByText('No matching item in the catalogue.')).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: 'Dismiss Tripod' }));
    expect(within(section).queryByText('Tripod')).toBeNull();
    expect(sessionStorage.getItem('rentflow.rental')).toBeNull(); // nothing added automatically
  });

  it('renders only allowlisted internal links, built by the browser', async () => {
    assistantApi(
      answer({
        message: 'Links.',
        actions: [
          {
            type: 'view_reservation',
            label: 'View reservation',
            params: { reference: 'RF-ABC234' },
          },
          { type: 'view_reservation', label: 'Bad', params: { reference: '../../admin' } },
          { type: 'external', label: 'Evil', params: { url: 'https://evil.example' } },
          { type: 'browse_catalog', label: 'Browse equipment', params: {} },
        ],
      }),
    );
    renderApp('/assistant');
    await sendMessage('Links');
    const list = await screen.findByRole('list', { name: 'Suggested next steps' });
    const hrefs = within(list)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/account/reservations/RF-ABC234', '/equipment']);
    expect(screen.queryByText('Evil')).toBeNull();
  });
});

describe('support escalation', () => {
  it('the customer reviews, edits and explicitly submits the prepared request', async () => {
    const fetchMock = assistantApi(
      answer({
        message: 'I cannot resolve this myself.',
        supportEscalation: {
          category: 'damage',
          summary: 'Customer report: cracked lens hood',
          reference: 'RF-ABC234',
        },
      }),
      {
        'POST /customer/support/issues': {
          status: 201,
          body: { issue: { reference: 'SUP-ABC234' } },
        },
        'GET /customer/support/issues/SUP-ABC234': {
          body: {
            issue: {
              reference: 'SUP-ABC234',
              category: 'damage',
              status: 'open',
              description: 'The lens hood is cracked.',
              aiSummary: 'Customer report: cracked lens hood',
              reservation: 'RF-ABC234',
              responses: [],
              statusHistory: [],
              resolvedAt: null,
              createdAt: '2026-11-25T05:00:00.000Z',
              updatedAt: '2026-11-25T05:00:00.000Z',
            },
          },
        },
      },
    );
    renderApp('/assistant');
    await sendMessage('My lens is damaged');
    fireEvent.click(await screen.findByRole('button', { name: 'Review support request' }));
    expect(callsTo(fetchMock, 'POST /customer/support/issues')).toHaveLength(0);
    const form = screen.getByRole('form', { name: 'Support request' });
    fireEvent.change(within(form).getByLabelText('Describe the problem'), {
      target: { value: 'The lens hood is cracked.' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Submit support request' }));
    expect(await screen.findByRole('heading', { name: 'Support request SUP-ABC234' })).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /customer/support/issues')[0])).toEqual({
      category: 'damage',
      description: 'The lens hood is cracked.',
      aiSummary: 'Customer report: cracked lens hood',
      reservation: 'RF-ABC234',
    });
  });
});

describe('entry points and cart context', () => {
  it('the rental cart opens the assistant prefilled with its selection — not sent automatically', async () => {
    seedCart({ items: [CART_ITEM] });
    const fetchMock = assistantApi(answer({ message: 'ok' }), {
      'POST /catalog/quotes': { body: { quote: makeQuote() } },
    });
    renderApp('/rental');
    fireEvent.click(await screen.findByRole('link', { name: 'Check missing essentials' }));
    const box = await screen.findByLabelText('Message the assistant');
    expect(box.value).toBe('Check my rental selection for missing essentials.');
    expect(
      screen.getByText(/Using context: your rental cart · 1 cart item\(s\) · rental dates/),
    ).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /customer/ai/conversations/c1/messages')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /customer/ai/conversations/c1/messages')).toHaveLength(1),
    );
    const body = bodyOf(callsTo(fetchMock, 'POST /customer/ai/conversations/c1/messages')[0]);
    expect(body.context).toMatchObject({
      intent: 'missing_essentials',
      selection: { items: [{ equipment: 'sony-a7-iv', quantity: 2 }] },
    });
    expect(body.context.selection.startAt).toBe(`${PERIOD.start}:00+05:00`);
    expect(JSON.stringify(body)).not.toMatch(/price|dailyRate/);
  });

  it('the home page offers the assistant; staff accounts do not see customer entry points', async () => {
    mockApi(signedInCustomer);
    const { unmount } = renderApp('/');
    expect(
      (await screen.findByRole('link', { name: 'Help me choose equipment' })).getAttribute('href'),
    ).toBe('/assistant');
    unmount();
    mockApi(signedInVendor);
    renderApp('/');
    // Staff reach their portal from the profile menu.
    fireEvent.click(await screen.findByRole('button', { name: /^Profile for / }));
    screen.getByRole('menuitem', { name: 'Vendor portal' });
    expect(screen.queryByRole('link', { name: 'Help me choose equipment' })).toBeNull();
  });
});

describe('vendor support queue', () => {
  it('lists requests with AI status and lets staff respond', async () => {
    let issue = {
      id: 'i1',
      reference: 'SUP-ABC234',
      category: 'deposit',
      status: 'open',
      description: 'When is my deposit returned?',
      aiSummary: null,
      reservation: null,
      reservationId: null,
      customer: { id: 'u1', name: 'Casey Customer' },
      responses: [],
      statusHistory: [
        { from: null, to: 'open', at: '2026-11-25T05:00:00.000Z', by: 'customer', note: '' },
      ],
      resolvedAt: null,
      createdAt: '2026-11-25T05:00:00.000Z',
      updatedAt: '2026-11-25T05:00:00.000Z',
    };
    const usage = {
      requests: 4,
      failures: 1,
      distinctCustomers: 2,
      toolCalls: 8,
      providerCalls: 8,
      inputTokens: 0,
      outputTokens: 0,
      avgDurationMs: 30,
      errors: [{ code: 'AI_PROVIDER_ERROR', count: 1 }],
    };
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/support/issues': () => ({
        body: { items: [issue], pagination: { page: 1, limit: 50, total: 1, totalPages: 1 } },
      }),
      'GET /vendor/support/issues/SUP-ABC234': () => ({ body: { issue } }),
      'POST /vendor/support/issues/SUP-ABC234/respond': (init) => {
        issue = {
          ...issue,
          status: 'in_progress',
          responses: [
            {
              message: JSON.parse(init.body).message,
              at: '2026-11-25T06:00:00.000Z',
              by: 'Val Vendor',
            },
          ],
        };
        return { body: { issue } };
      },
      'GET /vendor/ai/status': {
        body: {
          status: {
            enabled: true,
            source: 'mock',
            provider: 'mock',
            model: 'rentflow-mock-1',
            state: 'mock',
            detail: 'Deterministic test assistant.',
            isRealAi: false,
            limits: {
              perUserPerMinute: 6,
              perUserPerDay: 60,
              maxToolCallsPerRequest: 6,
              maxMessageChars: 2000,
            },
          },
        },
      },
      'GET /vendor/ai/usage': { body: { usage: { last24h: usage, last7d: usage } } },
    });
    const { router } = renderApp('/vendor/support');
    // Phase 9E: AI status and usage moved to Settings; the queue is a captioned table.
    expect(await screen.findByRole('table', { name: 'Support requests' })).toBeTruthy();
    expect(screen.getByText('No reply yet')).toBeTruthy();
    fireEvent.click(await screen.findByText('SUP-ABC234'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/vendor/support/SUP-ABC234'));
    fireEvent.change(await screen.findByLabelText('Reply to the customer'), {
      target: { value: 'Deposits are returned after inspection.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText('Deposits are returned after inspection.')).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/support/issues/SUP-ABC234/respond')[0])).toEqual(
      {
        message: 'Deposits are returned after inspection.',
      },
    );
  });
});

describe('verified facts (Phase 8)', () => {
  it('shows backend-written budget and quote facts separately from the AI text', async () => {
    assistantApi(
      answer({
        message: 'Here is an interview kit.',
        facts: [
          {
            kind: 'quote',
            text: 'Quote for Thu, 3 Dec 2026, 00:00 PKT → Fri, 4 Dec 2026, 00:00 PKT: rental Rs 6,800, refundable deposit Rs 39,000, total upfront Rs 45,800.',
          },
          {
            kind: 'budget',
            text: 'Verified quote: rental Rs 6,800 (Rs 6,800 per day), refundable deposit Rs 39,000, total upfront Rs 45,800. The rental charge is over your Rs 5,000 per day budget.',
          },
        ],
        verification: { autoFetched: ['calculateQuote'], incomplete: [] },
      }),
    );
    renderApp('/assistant');
    await sendMessage('Interview kit, budget 5000 per day');
    const facts = await screen.findByRole('list', { name: 'Verified facts' });
    expect(within(facts).getByText(/over your Rs 5,000 per day budget/)).toBeTruthy();
    expect(within(facts).getAllByRole('listitem')).toHaveLength(2);
  });

  it('says when availability was not checked for lack of dates', async () => {
    assistantApi(
      answer({
        message: 'Try this.',
        verification: { autoFetched: [], incomplete: ['availability_not_checked_no_dates'] },
      }),
    );
    renderApp('/assistant');
    await sendMessage('Something cheaper?');
    expect(
      await screen.findByText('Availability was not checked because no rental dates were given.'),
    ).toBeTruthy();
  });
});
