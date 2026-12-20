import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { callsTo, customerUser, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { customerReservation } from './rentalFixtures.js';

/** Phase 9C: customer authentication, account, rentals, support and the AI workspace. */

beforeEach(() => {
  resetCsrfToken();
  sessionStorage.clear();
});

const asCustomer = { 'GET /auth/me': { body: { user: customerUser } } };
const bodyOf = (call) => JSON.parse(call[1].body);

const charges = (overrides = {}) => ({
  summary: {
    currency: 'PKR',
    charges: {
      rental: 13200,
      extensions: 0,
      lateFees: 0,
      damage: 0,
      missingAccessories: 0,
      adjustments: 0,
      total: 13200,
    },
    paid: 13200,
    paidFromDeposit: 0,
    refunded: 0,
    balance: 0,
    expectedBalance: 0,
    deposit: { required: 40000, collected: 40000, deducted: 0, refunded: 0, held: 40000 },
    ...overrides.summary,
  },
  lateFees: {
    finalized: 0,
    estimated: 0,
    estimatedUnits: 0,
    overdueMinutes: 0,
    policy: { graceMinutes: 30, hourlyFeePerUnit: 100 },
    ...overrides.lateFees,
  },
  entries: overrides.entries ?? [],
});
const lifecycle = (withCustomer, returned) => ({
  checkedOutAt: '2099-01-01T05:10:00.000Z',
  lines: [
    {
      equipment: { name: 'Sony A7 IV', slug: 'sony-a7-iv' },
      quantity: withCustomer + returned,
      withCustomer,
      returned,
      lastReturnedAt: null,
    },
  ],
});
const history = (...statuses) =>
  statuses.map((to, i) => ({
    from: i === 0 ? null : statuses[i - 1],
    to,
    at: `2099-01-01T0${i}:00:00.000Z`,
    by: 'vendor',
    reason: '',
  }));

function renderReservation(reservation, chargesBody = charges(), extra = {}) {
  const fetchMock = mockApi({
    ...asCustomer,
    'GET /customer/reservations/RF-ABC234': { body: { reservation } },
    'GET /customer/reservations/RF-ABC234/charges': { body: chargesBody },
    'GET /customer/reservations/RF-ABC234/extension-requests': { body: { items: [] } },
    'GET /customer/reservations/RF-ABC234/documents': { body: { items: [] } },
    'GET /customer/reservations/RF-ABC234/handover-credentials': {
      body: { purpose: null, active: null },
    },
    'GET /customer/reservations/RF-ABC234/timeline': {
      body: {
        timeline: { reference: 'RF-ABC234', historyIncomplete: false, events: [], upcoming: [] },
      },
    },
    ...extra,
  });
  renderApp('/account/reservations/RF-ABC234');
  return fetchMock;
}

describe('customer authentication screens', () => {
  it('has a show/hide password control and keeps the cart message and redirect state', async () => {
    mockApi();
    const { router } = renderApp('/login');
    const password = await screen.findByLabelText('Password');
    expect(password.getAttribute('type')).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(password.getAttribute('type')).toBe('text');
    expect(screen.getByRole('button', { name: 'Hide' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('link', { name: 'Create an account' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/register'));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Create your account' }),
    ).toBeTruthy();
  });

  it('tells customers coming from the cart that their selection is kept', async () => {
    mockApi();
    const { router } = renderApp('/rental');
    await router.navigate({ to: '/login', state: { from: { pathname: '/rental' } } });
    expect(await screen.findByText(/Your rental selection is kept/)).toBeTruthy();
  });

  it('shows accessible validation errors without calling the API', async () => {
    const fetchMock = mockApi();
    renderApp('/register');
    fireEvent.click(await screen.findByRole('button', { name: 'Create account' }));
    const name = screen.getByLabelText('Full name');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(callsTo(fetchMock, 'POST /auth/register')).toHaveLength(0);
  });
});

describe('customer account', () => {
  it('offers the existing account destinations with the current page marked', async () => {
    mockApi({
      ...asCustomer,
      'GET /customer/reservations': {
        body: { items: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 0 } },
      },
    });
    renderApp('/account/reservations');
    const nav = await screen.findByRole('navigation', { name: 'Account' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['My rentals', '/account/reservations'],
      ['Wishlist', '/account/wishlist'],
      ['Messages', '/account/messages'],
      ['Reviews', '/account/reviews'],
      ['Notifications', '/account/notifications'],
      ['Availability alerts', '/account/waitlist'],
      ['Support', '/account/support'],
      ['Profile', '/account'],
    ]);
    expect(within(nav).getByRole('link', { name: 'My rentals' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(await screen.findByText('No rentals yet')).toBeTruthy();
  });

  it('edits the profile name with success feedback', async () => {
    const fetchMock = mockApi({
      ...asCustomer,
      'PATCH /users/me': { body: { user: { ...customerUser, fullName: 'Casey Renamed' } } },
    });
    renderApp('/account');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit your name' }));
    const field = screen.getByLabelText('Full name');
    fireEvent.change(field, { target: { value: 'Casey Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Profile updated.')).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'PATCH /users/me')[0])).toEqual({
      fullName: 'Casey Renamed',
    });
  });

  it('lists rentals with status and an accurate next step, filtered by the API', async () => {
    const fetchMock = mockApi({
      ...asCustomer,
      'GET /customer/reservations': {
        body: {
          items: [
            customerReservation({ reference: 'RF-AAAAAA', status: 'overdue' }),
            customerReservation({ reference: 'RF-BBBBBB', status: 'expired' }),
          ],
          pagination: { page: 1, limit: 10, total: 2, totalPages: 1 },
        },
      },
    });
    renderApp('/account/reservations');
    const list = await screen.findByRole('list', { name: 'Reservations' });
    // Rows only: each row also holds a step tracker made of list items.
    const [overdue, expired] = [...list.children];
    expect(within(overdue).getByText('Overdue')).toBeTruthy();
    expect(within(overdue).getByText(/^Return was due/)).toBeTruthy();
    const progress = within(overdue).getByRole('list', { name: 'Rental progress' });
    expect([...progress.children].map((step) => step.tagName)).toEqual(['LI', 'LI', 'LI', 'LI']);
    expect(progress.querySelector('[aria-current="step"]')?.textContent).toContain('Picked up');
    expect(within(expired).getByText('Expired')).toBeTruthy();
    expect(within(expired).getByText('Expired — equipment released')).toBeTruthy();
    expect(within(overdue).getByRole('link', { name: 'RF-AAAAAA' }).getAttribute('href')).toBe(
      '/account/reservations/RF-AAAAAA',
    );

    const filters = screen.getByRole('combobox', { name: 'Filter by status' });
    expect(filters.value).toBe('all');
    fireEvent.change(filters, { target: { value: 'completed' } });
    await waitFor(() =>
      expect(String(callsTo(fetchMock, 'GET /customer/reservations').at(-1)[0])).toMatch(
        /status=completed/,
      ),
    );
    expect(filters.value).toBe('completed');
  });
});

describe('reservation details', () => {
  it('keeps the rental and payment confirmation visible after refreshing the paid booking', async () => {
    const fetchMock = renderReservation(
      customerReservation({ status: 'confirmed', canPayOnline: true }),
      charges(),
      {
        'GET /customer/reservations/RF-ABC234/payments': {
          body: {
            available: true,
            payable: { total: 0 },
            intent: { state: 'confirmed', purpose: 'balance', amount: 2485 },
          },
        },
      },
    );
    await screen.findByText(/Payment of Rs 2,485 verified/);
    await waitFor(() => {
      expect(callsTo(fetchMock, 'GET /customer/reservations/RF-ABC234')).toHaveLength(2);
      expect(screen.queryByText('Loading reservation')).toBeNull();
      expect(screen.getByRole('heading', { name: 'RF-ABC234' })).toBeTruthy();
    });
  });

  it('describes a pending request accurately, without claiming confirmation', async () => {
    renderReservation(customerReservation());
    expect(
      await screen.findByRole('heading', { name: 'Your request is awaiting confirmation.' }),
    ).toBeTruthy();
    const progress = screen.getByRole('list', { name: 'Rental progress' });
    expect(
      within(progress)
        .getByText(/Waiting for confirmation/)
        .closest('li'),
    ).toHaveProperty('ariaCurrent', 'step');
    expect(within(progress).queryByText(/Request confirmed \(done\)/)).toBeNull();
    expect(screen.queryByTestId('customer-charges')).toBeNull();
  });

  it('ends the timeline at a terminal outcome instead of a linear progression', async () => {
    renderReservation(
      customerReservation({
        status: 'cancelled',
        canCancel: false,
        statusHistory: history('pending_confirmation', 'cancelled'),
      }),
    );
    const progress = await screen.findByRole('list', { name: 'Rental progress' });
    const steps = within(progress)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(steps).toHaveLength(2);
    expect(steps[1]).toMatch(/Reservation cancelled \(final outcome\)/);
    expect(within(progress).queryByText(/Rental completed/)).toBeNull();
  });

  it('keeps overdue units distinct and shows the late fee as an estimate', async () => {
    renderReservation(
      customerReservation({
        status: 'overdue',
        canCancel: false,
        canExtend: false,
        lifecycle: lifecycle(2, 0),
        statusHistory: history('pending_confirmation', 'confirmed', 'ready_for_pickup', 'active'),
        extensions: [],
      }),
      charges({ lateFees: { estimated: 400, overdueMinutes: 95 } }),
    );
    expect(await screen.findByRole('heading', { name: 'Your return is overdue.' })).toBeTruthy();
    expect(screen.getByText('2 with you')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Rental progress' }).textContent).toMatch(
      /Return overdue \(current step\)/,
    );
    expect(screen.getByText(/cannot be extended online/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check price' })).toBeNull();
    const money = await screen.findByTestId('customer-charges');
    expect(within(money).getByText(/estimate — the final amount is set at return/)).toBeTruthy();
    // The estimate is never added to the charges.
    expect(within(money).queryByText('Late fees (final)')).toBeNull();
  });

  it('shows a partial return as its own state', async () => {
    renderReservation(
      customerReservation({
        status: 'partially_returned',
        canCancel: false,
        canExtend: true,
        lifecycle: lifecycle(1, 1),
        extensions: [],
      }),
    );
    expect(await screen.findByText('1 with you · 1 returned')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Rental progress' }).textContent).toMatch(
      /Partly returned \(current step\)/,
    );
  });

  it('reports an extension conflict without offering to confirm it', async () => {
    renderReservation(
      customerReservation({
        status: 'active',
        canCancel: false,
        canExtend: true,
        lifecycle: lifecycle(1, 0),
        extensions: [],
      }),
      charges(),
      {
        'POST /customer/reservations/RF-ABC234/extension-quote': {
          body: {
            quote: {
              fromEndAt: '2099-01-02T07:00:00.000Z',
              toEndAt: '2099-01-03T07:00:00.000Z',
              additionalHours: 24,
              lines: [{ equipment: { name: 'Sony A7 IV' }, quantity: 1, charge: 6500 }],
              totalCharge: 6500,
              available: false,
              quoteVersion: 'v'.repeat(64),
            },
          },
        },
      },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Check price' }));
    const quote = await screen.findByTestId('extension-quote');
    expect(within(quote).getByText(/Additional charge: Rs\s?6,500/)).toBeTruthy();
    expect(within(quote).getByText(/cannot be accommodated/)).toBeTruthy();
    expect(within(quote).queryByRole('button', { name: 'Send extension request' })).toBeNull();
  });

  it('separates charges, deposit and an outstanding balance on a completed rental', async () => {
    renderReservation(
      customerReservation({
        status: 'completed',
        canCancel: false,
        completion: { at: '2099-01-03T05:00:00.000Z', financialStatus: 'outstanding' },
        lifecycle: lifecycle(0, 1),
        extensions: [],
      }),
      charges({
        summary: {
          charges: {
            rental: 13200,
            extensions: 6500,
            lateFees: 300,
            damage: 2000,
            missingAccessories: 0,
            adjustments: 0,
            total: 22000,
          },
          paid: 13200,
          expectedBalance: 8800,
          deposit: { required: 40000, collected: 40000, deducted: 0, refunded: 40000, held: 0 },
        },
      }),
    );
    expect(
      await screen.findByText('Rental closed. A balance is still owed — you can pay it online below or at the shop.'),
    ).toBeTruthy();
    const money = await screen.findByTestId('customer-charges');
    for (const label of ['Extensions', 'Late fees (final)', 'Damage', 'Returned to you']) {
      expect(within(money).getByText(label)).toBeTruthy();
    }
    expect(within(money).getByText('Balance to pay').closest('div').textContent).toMatch(/8,800/);
    expect(within(money).getByText('Held by the shop').closest('div').textContent).toMatch(
      /Rs\s?0/,
    );
  });

  it('asks for confirmation before cancelling and keeps the server outcome', async () => {
    const fetchMock = renderReservation(customerReservation(), charges(), {
      'POST /customer/reservations/RF-ABC234/cancel': {
        body: {
          reservation: customerReservation({
            status: 'cancelled',
            canCancel: false,
            statusHistory: history('pending_confirmation', 'cancelled'),
          }),
        },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel reservation' }));
    const dialog = screen.getByRole('dialog', { name: /Cancel reservation RF-ABC234/ });
    expect(callsTo(fetchMock, 'POST /customer/reservations/RF-ABC234/cancel')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, cancel' }));
    expect(await screen.findByText(/This reservation was cancelled/)).toBeTruthy();
  });
});

describe('notifications, waitlist and support', () => {
  it('marks a notification read and refreshes the header count', async () => {
    let unread = 1;
    mockApi({
      ...asCustomer,
      'GET /notifications/unread-count': () => ({ body: { unread } }),
      'GET /notifications': {
        body: {
          items: [
            {
              id: 'n1',
              title: 'Reservation RF-ABC234 confirmed',
              message: 'See you at pickup.',
              link: '/account/reservations/RF-ABC234',
              read: false,
              createdAt: new Date().toISOString(),
            },
          ],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        },
      },
      'POST /notifications/n1/read': () => {
        unread = 0;
        return {
          body: {
            notification: {
              id: 'n1',
              title: 'Reservation RF-ABC234 confirmed',
              message: 'See you at pickup.',
              link: '/account/reservations/RF-ABC234',
              read: true,
              createdAt: new Date().toISOString(),
            },
          },
        };
      },
    });
    renderApp('/account/notifications');
    expect(await screen.findByRole('link', { name: 'Notifications, 1 unread' })).toBeTruthy();
    expect(screen.getByText('(unread)', { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(
      screen.getByRole('button', { name: 'Mark read: Reservation RF-ABC234 confirmed' }),
    );
    expect(await screen.findByRole('link', { name: 'Notifications' })).toBeTruthy();
  });

  it('explains that a waitlist notification is not a reservation', async () => {
    mockApi({
      ...asCustomer,
      'GET /customer/waitlist': {
        body: {
          items: [
            {
              id: 'w1',
              status: 'notified',
              startAt: '2099-01-01T05:00:00.000Z',
              endAt: '2099-01-02T05:00:00.000Z',
              items: [{ slug: 'sony-a7-iv', name: 'Sony A7 IV', quantity: 1 }],
              packages: [],
              selection: { items: [{ equipment: 'sony-a7-iv', quantity: 1 }], packages: [] },
              history: [],
              fulfilledBy: null,
            },
          ],
          pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
        },
      },
    });
    renderApp('/account/waitlist');
    const entry = await screen.findByTestId('waitlist-entry');
    expect(within(entry).getByText('Available — reserve now')).toBeTruthy();
    expect(within(entry).getByText(/It is not held — submit a reservation request/)).toBeTruthy();
    expect(screen.getByRole('list', { name: 'How availability alerts work' })).toBeTruthy();
  });

  it('shows the approved AI summary only when one was sent', async () => {
    const issue = (aiSummary) => ({
      reference: 'SUP-ABC234',
      category: 'deposit',
      status: 'in_progress',
      description: 'When is my deposit refunded?',
      aiSummary,
      reservation: 'RF-ABC234',
      responses: [
        { message: 'After inspection.', at: '2099-01-02T05:00:00.000Z', by: 'RentFlow team' },
      ],
      statusHistory: [],
      resolvedAt: null,
      createdAt: '2099-01-01T05:00:00.000Z',
    });
    mockApi({
      ...asCustomer,
      'GET /customer/support/issues/SUP-ABC234': { body: { issue: issue('Deposit question') } },
    });
    const { unmount } = renderApp('/account/support/SUP-ABC234');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Support request SUP-ABC234' }),
    ).toBeTruthy();
    expect(screen.getByText('Assistant-prepared summary you sent')).toBeTruthy();
    expect(screen.getByText('After inspection.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'RF-ABC234' }).getAttribute('href')).toBe(
      '/account/reservations/RF-ABC234',
    );
    unmount();
    mockApi({
      ...asCustomer,
      'GET /customer/support/issues/SUP-ABC234': { body: { issue: issue(null) } },
    });
    renderApp('/account/support/SUP-ABC234');
    await screen.findByText('When is my deposit refunded?');
    expect(screen.queryByText('Assistant-prepared summary you sent')).toBeNull();
  });
});

describe('AI assistant workspace', () => {
  const status = (enabled) => ({
    body: {
      status: { enabled, source: 'mock', isRealAi: false, model: null, maxMessageChars: 2000 },
    },
  });
  const conversations = (items) => ({ body: { items } });

  it('offers starting points that only prefill the composer', async () => {
    const fetchMock = mockApi({
      ...asCustomer,
      'GET /customer/ai/status': status(true),
      'GET /customer/ai/conversations': conversations([]),
    });
    renderApp('/assistant');
    expect(await screen.findByRole('heading', { name: 'Hey! I’m Flo.' })).toBeTruthy();
    const starters = screen.getByRole('list', { name: 'Starting points' });
    // Six starting points plus Batch D's “Plan an event”.
    expect(within(starters).getAllByRole('button')).toHaveLength(7);
    expect(within(starters).getByRole('button', { name: /Plan an event/ })).toBeTruthy();
    fireEvent.click(within(starters).getByRole('button', { name: /Compare equipment/ }));
    expect(screen.getByLabelText('Message the assistant').value).toMatch(/Compare two cameras/);
    expect(screen.getByText(/Using context: equipment comparison/)).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /customer/ai/conversations')).toHaveLength(0);
  });

  it('offers no conversation controls when the provider is unavailable', async () => {
    mockApi({
      ...asCustomer,
      'GET /customer/ai/status': status(false),
      'GET /customer/ai/conversations': conversations([]),
    });
    renderApp('/assistant');
    expect(await screen.findByText('The assistant is not available right now.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New conversation' })).toBeNull();
    expect(screen.queryByLabelText('Message the assistant')).toBeNull();
  });

  it('opens conversation history in a drawer on small screens', async () => {
    mockApi({
      ...asCustomer,
      'GET /customer/ai/status': status(true),
      'GET /customer/ai/conversations': conversations([
        {
          id: 'c1',
          title: 'Podcast kit',
          messageCount: 2,
          lastMessageAt: '2099-01-01T05:00:00.000Z',
          createdAt: '2099-01-01T05:00:00.000Z',
          updatedAt: '2099-01-01T05:00:00.000Z',
        },
      ]),
      'GET /customer/ai/conversations/c1': {
        body: { conversation: { id: 'c1', title: 'Podcast kit' }, messages: [] },
      },
    });
    renderApp('/assistant');
    fireEvent.click(await screen.findByRole('button', { name: 'Conversations' }));
    const drawer = screen.getByRole('dialog', { name: 'Conversations' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Podcast kit' }));
    await waitFor(() =>
      expect(
        screen.getAllByRole('button', { name: 'Podcast kit' })[0].getAttribute('aria-current'),
      ).toBe('true'),
    );
  });

  it('shows a provider failure with a retry that resends the same message', async () => {
    let attempts = 0;
    const fetchMock = mockApi({
      ...asCustomer,
      'GET /customer/ai/status': status(true),
      'GET /customer/ai/conversations': conversations([]),
      'POST /customer/ai/conversations': {
        status: 201,
        body: { conversation: { id: 'c9', title: 'New conversation' } },
      },
      // The conversation exists (only the provider failed), so its history loads.
      'GET /customer/ai/conversations/c9': {
        body: { conversation: { id: 'c9', title: 'New conversation' }, messages: [] },
      },
      'POST /customer/ai/conversations/c9/messages': () => {
        attempts += 1;
        return attempts === 1
          ? {
              status: 503,
              body: {
                error: {
                  code: 'AI_PROVIDER_ERROR',
                  message: 'The AI service is unavailable right now. Please try again later.',
                  details: [{ retryable: true }],
                },
              },
            }
          : {
              body: {
                messages: [
                  { id: 'u1', role: 'user', text: 'Hello', createdAt: '2099-01-01T05:00:00.000Z' },
                  {
                    id: 'a1',
                    role: 'assistant',
                    text: 'Hi — how can I help?',
                    source: 'mock',
                    status: 'ok',
                    createdAt: '2099-01-01T05:00:01.000Z',
                  },
                ],
              },
            };
      },
    });
    renderApp('/assistant');
    fireEvent.change(await screen.findByLabelText('Message the assistant'), {
      target: { value: 'Hello' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(
      await screen.findByText('The AI service is unavailable right now. Please try again later.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Hi — how can I help?')).toBeTruthy();
    const sends = callsTo(fetchMock, 'POST /customer/ai/conversations/c9/messages');
    expect(sends.map((c) => bodyOf(c).text)).toEqual(['Hello', 'Hello']);
    expect(screen.getByText('The RentFlow assistant replied.')).toBeTruthy();
  });

  it('renders Urdu-script messages with automatic text direction', async () => {
    mockApi({
      ...asCustomer,
      'GET /customer/ai/status': status(true),
      'GET /customer/ai/conversations': conversations([
        {
          id: 'c1',
          title: 'کیمرہ',
          messageCount: 2,
          lastMessageAt: '2099-01-01T05:00:00.000Z',
          createdAt: '2099-01-01T05:00:00.000Z',
          updatedAt: '2099-01-01T05:00:00.000Z',
        },
      ]),
      'GET /customer/ai/conversations/c1': {
        body: {
          conversation: { id: 'c1', title: 'کیمرہ' },
          messages: [
            {
              id: 'u1',
              role: 'user',
              text: 'مجھے شادی کے لیے کیمرہ چاہیے',
              createdAt: '2099-01-01T05:00:00.000Z',
            },
          ],
        },
      },
    });
    renderApp('/assistant');
    fireEvent.click(await screen.findByRole('button', { name: 'کیمرہ' }));
    const bubble = await screen.findByText('مجھے شادی کے لیے کیمرہ چاہیے', { exact: false });
    expect(bubble.closest('[dir="auto"]')).toBeTruthy();
  });
});
