/**
 * Batch C UI: verified reviews (listing pages, customer reviews, shop responses),
 * customer ↔ shop messaging (inbox, thread, send / failed / retry, unread badges,
 * account isolation) and the moderator-only page. jsdom has no EventSource, so the
 * messages pages run in their polling fallback here; the live stream is covered by the
 * backend tests.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, customerUser, mockApi, UNAUTHENTICATED, vendorUser } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeEach(() => resetCsrfToken());

const bodyOf = (call) => JSON.parse(call[1].body);
const queryOf = (call) => Object.fromEntries(new URL(call[0]).searchParams);
const signedInCustomer = { 'GET /auth/me': { body: { user: customerUser } } };

const equipment = {
  slug: 'sony-a7-iv',
  name: 'Sony A7 IV',
  brand: 'Sony',
  model: 'ILCE-7M4',
  category: { name: 'Cameras', slug: 'cameras' },
  pricing: { currency: 'PKR', dailyRate: 6500, hourlyRate: 1200, securityDeposit: 50000 },
  primaryImage: null,
  availability: { inStock: true, availableUnits: 2 },
  description: 'Hybrid full-frame camera.',
  specifications: [],
  includedAccessories: [],
  images: [],
};
const summary = (over = {}) => ({
  average: 4.5,
  count: 2,
  distribution: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1 },
  ...over,
});
const review = (over = {}) => ({
  id: 'rv1',
  rating: 5,
  body: 'Great camera, clean sensor.',
  displayName: 'Casey C.',
  verifiedRental: true,
  publishedAt: '2026-11-20T10:00:00.000Z',
  editedAt: null,
  response: null,
  ...over,
});
const page = (items, total = items.length) => ({
  items,
  pagination: { page: 1, limit: 10, total, totalPages: Math.max(1, Math.ceil(total / 10)) },
});
const shop = {
  body: { shop: { name: 'RentFlow Rentals', rating: summary({ average: 4.8, count: 5 }) } },
};

describe('listing reviews', () => {
  it('shows the rating summary, distribution, verified reviews and the shop response as plain text', async () => {
    const fetchMock = mockApi({
      'GET /catalog/equipment/sony-a7-iv': { body: { equipment } },
      'GET /catalog/shop': shop,
      'GET /catalog/equipment/sony-a7-iv/reviews': {
        body: {
          summary: summary(),
          ...page([
            review(),
            review({
              id: 'rv2',
              rating: 4,
              body: '<img src=x onerror="alert(1)"> fine',
              displayName: 'Dana D.',
              response: {
                body: 'Thanks Dana!',
                at: '2026-11-21T10:00:00.000Z',
                from: 'RentFlow Rentals',
              },
            }),
          ]),
        },
      },
    });
    const { container } = renderApp('/equipment/sony-a7-iv');

    const section = (await screen.findByRole('heading', { name: 'Customer reviews' })).closest(
      'section',
    );
    expect(await within(section).findByText('Great camera, clean sensor.')).toBeTruthy();
    expect(within(section).getAllByText('Verified rental')).toHaveLength(2);
    expect(within(section).getByText('2 verified reviews')).toBeTruthy();
    expect(within(section).getByText('Thanks Dana!')).toBeTruthy();
    expect(within(section).getByText(/Response from RentFlow Rentals/)).toBeTruthy();
    // Markup in a review is shown as text, never rendered.
    expect(within(section).getByText('<img src=x onerror="alert(1)"> fine')).toBeTruthy();
    expect(container.querySelector('img[src="x"]')).toBeNull();
    // Shop rating is separate from the product rating.
    expect(await screen.findByText('Rented from RentFlow Rentals')).toBeTruthy();
    expect(screen.getByText('Shop service rating')).toBeTruthy();

    // Sorting and the rating filter are server-side.
    fireEvent.change(within(section).getByLabelText('Sort reviews'), {
      target: { value: 'lowest' },
    });
    await waitFor(() =>
      expect(
        queryOf(callsTo(fetchMock, 'GET /catalog/equipment/sony-a7-iv/reviews').at(-1)).sort,
      ).toBe('lowest'),
    );
    fireEvent.click(within(section).getByRole('button', { name: /4 star reviews: 1/ }));
    await waitFor(() =>
      expect(
        queryOf(callsTo(fetchMock, 'GET /catalog/equipment/sony-a7-iv/reviews').at(-1)),
      ).toMatchObject({ rating: '4', page: '1' }),
    );
  });

  it('says honestly when there are no reviews yet, and asks signed-out visitors to sign in to message', async () => {
    mockApi({
      'GET /catalog/equipment/sony-a7-iv': { body: { equipment } },
      'GET /catalog/shop': {
        body: { shop: { name: 'RentFlow Rentals', rating: summary({ average: 0, count: 0 }) } },
      },
      'GET /catalog/equipment/sony-a7-iv/reviews': {
        body: { summary: summary({ average: 0, count: 0, distribution: {} }), ...page([]) },
      },
    });
    renderApp('/equipment/sony-a7-iv');
    expect(await screen.findByText(/No reviews yet\. Ratings appear here/)).toBeTruthy();
    expect(screen.queryByText(/verified review/)).toBeNull();
    expect(await screen.findByRole('link', { name: 'Sign in to message the shop' })).toBeTruthy();
  });

  it('starts a conversation about the listing and opens it', async () => {
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /catalog/equipment/sony-a7-iv': { body: { equipment } },
      'GET /catalog/shop': shop,
      'GET /customer/conversations': { body: { items: [], hasMore: false } },
      'POST /customer/conversations': {
        status: 201,
        body: { conversation: { id: 'c1' }, created: true },
      },
      'GET /customer/conversations/c1/messages': {
        body: {
          conversation: conv(),
          items: [msg({ seq: 1, mine: true, body: 'Is it free on Friday?' })],
          hasMore: false,
        },
      },
    });
    const { router } = renderApp('/equipment/sony-a7-iv');
    fireEvent.click(await screen.findByRole('button', { name: 'Message the shop' }));
    fireEvent.change(screen.getByLabelText('Your message'), {
      target: { value: '  Is it free on Friday?  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/account/messages/c1'));
    const sent = bodyOf(callsTo(fetchMock, 'POST /customer/conversations')[0]);
    expect(sent.context).toEqual({ kind: 'equipment', slug: 'sony-a7-iv' });
    expect(sent.message.body).toBe('Is it free on Friday?');
    expect(sent.message.clientId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});

// ---- messaging --------------------------------------------------------------------------------

function conv(over = {}) {
  return {
    id: 'c1',
    context: { kind: 'equipment', label: 'Sony A7 IV', slug: 'sony-a7-iv', reference: null },
    status: 'open',
    startedBy: 'customer',
    lastMessageAt: '2026-12-01T10:00:00.000Z',
    lastSenderRole: 'vendor',
    preview: 'Yes, it is available.',
    lastSeq: 2,
    unread: 1,
    lastReadSeq: 1,
    otherLastReadSeq: 1,
    ...over,
  };
}
function msg(over = {}) {
  return {
    id: `m${over.seq ?? 1}`,
    seq: 1,
    senderRole: over.mine ? 'customer' : 'vendor',
    senderName: over.mine ? 'Casey Customer' : 'RentFlow Rentals',
    mine: false,
    body: 'Hello',
    hidden: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    ...over,
  };
}

describe('customer messages', () => {
  it('lists conversations, shows the thread as plain text and marks it read', async () => {
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /customer/messages/unread': { body: { unread: { messages: 1, conversations: 1 } } },
      'GET /customer/conversations': { body: { items: [conv()], hasMore: false } },
      'GET /customer/conversations/c1/messages': {
        body: {
          conversation: conv(),
          items: [
            msg({ seq: 1, mine: true, body: 'Is it free?' }),
            msg({ seq: 2, body: '<script>alert(1)</script> Yes, it is available.' }),
          ],
          hasMore: false,
        },
      },
      'POST /customer/conversations/c1/read': {
        body: { conversation: conv({ unread: 0, lastReadSeq: 2 }) },
      },
    });
    const { container } = renderApp('/account/messages/c1');

    const account = await screen.findByRole('button', { name: /^Messages/ });
    expect(await within(account).findByText('1')).toBeTruthy();
    const list = await screen.findByRole('list', { name: 'Conversations' });
    expect(within(list).getByText('Sony A7 IV')).toBeTruthy();
    expect(within(list).getByLabelText('1 unread')).toBeTruthy();

    expect(await screen.findByText('<script>alert(1)</script> Yes, it is available.')).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText('RentFlow Rentals')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sony A7 IV' }).getAttribute('href')).toBe(
      '/equipment/sony-a7-iv',
    );
    await waitFor(() =>
      expect(bodyOf(callsTo(fetchMock, 'POST /customer/conversations/c1/read')[0])).toEqual({
        upToSeq: 2,
      }),
    );
  });

  it('shows a failed send with Retry, and retries with the same client id', async () => {
    let attempts = 0;
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /customer/conversations': { body: { items: [conv({ unread: 0 })], hasMore: false } },
      'GET /customer/conversations/c1/messages': {
        body: {
          conversation: conv({ unread: 0, lastReadSeq: 2 }),
          items: [msg({ seq: 2 })],
          hasMore: false,
        },
      },
      'POST /customer/conversations/c1/messages': (init) => {
        attempts += 1;
        if (attempts === 1)
          return { status: 503, body: { error: { code: 'TRY_AGAIN', message: 'Try again' } } };
        const sent = JSON.parse(init.body);
        return {
          status: 201,
          body: {
            conversation: conv({ unread: 0, lastSeq: 3 }),
            message: msg({ seq: 3, mine: true, body: sent.body, clientId: sent.clientId }),
            replayed: false,
          },
        };
      },
    });
    renderApp('/account/messages/c1');

    const box = await screen.findByLabelText('Message');
    fireEvent.change(box, { target: { value: 'Can I pick up at 9?' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await screen.findByText('Not sent')).toBeTruthy();
    expect(screen.getByText('Can I pick up at 9?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('Not sent')).toBeNull());
    expect(screen.getAllByText('Can I pick up at 9?')).toHaveLength(1);

    const [first, second] = callsTo(fetchMock, 'POST /customer/conversations/c1/messages').map(
      bodyOf,
    );
    expect(second.clientId).toBe(first.clientId);
    expect(first.body).toBe('Can I pick up at 9?');
  });

  it('a locked conversation cannot be written to', async () => {
    mockApi({
      ...signedInCustomer,
      'GET /customer/conversations': {
        body: { items: [conv({ status: 'locked' })], hasMore: false },
      },
      'GET /customer/conversations/c1/messages': {
        body: {
          conversation: conv({ status: 'locked', unread: 0 }),
          items: [msg()],
          hasMore: false,
        },
      },
    });
    renderApp('/account/messages/c1');
    expect(await screen.findByText(/closed by a moderator/)).toBeTruthy();
    expect(screen.queryByLabelText('Message')).toBeNull();
  });

  it('never shows one account’s conversations to the next account on this device', async () => {
    const alice = { ...customerUser, id: '64b0000000000000000000a1', fullName: 'Alice Account' };
    const bob = { ...customerUser, id: '64b0000000000000000000b2', fullName: 'Bob Account' };
    let current = alice;
    mockApi({
      'GET /auth/me': () => (current ? { body: { user: current } } : UNAUTHENTICATED),
      'POST /auth/logout': () => {
        current = null;
        return { status: 204 };
      },
      'POST /auth/login': () => {
        current = bob;
        return { body: { user: bob } };
      },
      'GET /customer/conversations': () =>
        current === alice
          ? {
              body: {
                items: [conv({ context: { kind: 'equipment', label: 'Alice private lens' } })],
                hasMore: false,
              },
            }
          : current === bob
            ? { body: { items: [], hasMore: false } }
            : UNAUTHENTICATED,
    });
    const { router } = renderApp('/account/messages');
    expect(await screen.findByText('Alice private lens')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Alice Account/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Profile' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign in' }));
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'bob@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'correct horse battery' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('button', { name: /Bob Account/ });

    await router.navigate({ to: '/account/messages' });
    expect(await screen.findByText('No conversations')).toBeTruthy();
    expect(screen.queryByText('Alice private lens')).toBeNull();
  });
});

// ---- customer reviews -----------------------------------------------------------------------------

describe('my reviews', () => {
  it('writes a review for a completed rental and lists the customer’s reviews', async () => {
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /customer/reviews/eligible': {
        body: {
          pending: 1,
          items: [
            {
              reference: 'RF-ABC234',
              completedAt: '2026-11-30T10:00:00.000Z',
              targets: [
                {
                  targetType: 'equipment',
                  slug: 'sony-a7-iv',
                  name: 'Sony A7 IV',
                  canReview: true,
                },
                { targetType: 'shop', slug: null, name: 'RentFlow Rentals', canReview: false },
              ],
            },
          ],
        },
      },
      'GET /customer/reviews': {
        body: page([
          {
            ...review({ id: 'mine1', body: 'Lovely service overall.' }),
            targetType: 'shop',
            target: { name: 'RentFlow Rentals', slug: null },
            reservation: 'RF-ABC234',
            status: 'published',
            hidden: null,
            canEdit: true,
          },
        ]),
      },
      'POST /customer/reviews': { status: 201, body: { review: review() } },
    });
    renderApp('/account/reviews');

    expect(await screen.findByText('Lovely service overall.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Write a review' }));
    // A rating is required.
    fireEvent.change(screen.getByLabelText('Your review'), {
      target: { value: 'Sharp, clean and well packed.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publish review' }));
    expect(await screen.findByText('Choose a rating from 1 to 5')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /customer/reviews')).toHaveLength(0);

    fireEvent.click(screen.getByLabelText('4 stars'));
    fireEvent.click(screen.getByRole('button', { name: 'Publish review' }));
    await waitFor(() => expect(callsTo(fetchMock, 'POST /customer/reviews')).toHaveLength(1));
    expect(bodyOf(callsTo(fetchMock, 'POST /customer/reviews')[0])).toEqual({
      reservation: 'RF-ABC234',
      targetType: 'equipment',
      target: 'sony-a7-iv',
      rating: 4,
      body: 'Sharp, clean and well packed.',
    });
  });
});

// ---- shop staff -------------------------------------------------------------------------------------

describe('vendor reviews and moderation', () => {
  const vendorReview = {
    ...review({ body: 'Battery was low.', rating: 3 }),
    targetType: 'equipment',
    target: { name: 'Sony A7 IV', slug: 'sony-a7-iv' },
    reservation: 'RF-ABC234',
    status: 'published',
    openReports: 0,
    hidden: null,
  };

  it('responds publicly to a review without changing it', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/reviews': {
        body: { ...page([vendorReview]), shop: { name: 'RentFlow Rentals', rating: summary() } },
      },
      'PUT /vendor/reviews/rv1/response': { body: { review: vendorReview } },
    });
    renderApp('/vendor/reviews');
    expect(await screen.findByText('Battery was low.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
    fireEvent.change(screen.getByLabelText('Public response'), {
      target: { value: 'Sorry — we now charge every battery before pickup.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Publish response' }));
    await waitFor(() =>
      expect(bodyOf(callsTo(fetchMock, 'PUT /vendor/reviews/rv1/response')[0])).toEqual({
        body: 'Sorry — we now charge every battery before pickup.',
      }),
    );
    // There is no way for staff to edit or delete the customer's review.
    expect(screen.queryByRole('button', { name: /Delete review|Edit review/ })).toBeNull();
  });

  it('shows Moderation only to staff with the moderator capability', async () => {
    mockApi({
      'GET /auth/me': {
        body: { user: { ...vendorUser, capabilities: ['moderator'] } },
      },
      'GET /moderation/access': { body: { moderator: true } },
      'GET /moderation/reports': {
        body: {
          items: [
            {
              id: 'rep1',
              subjectType: 'message',
              subject: 'm1',
              conversation: 'c1',
              reporterRole: 'customer',
              reason: 'harassment',
              note: '',
              status: 'open',
              createdAt: '2026-12-01T10:00:00.000Z',
              resolution: null,
            },
          ],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        },
      },
    });
    renderApp('/vendor/moderation');
    const nav = await screen.findByRole('navigation', { name: 'Vendor portal' });
    expect(within(nav).getByRole('link', { name: 'Moderation' })).toBeTruthy();
    expect(await screen.findByText('Message · Harassment or abuse')).toBeTruthy();
    // Opening a reported conversation needs a recorded reason.
    fireEvent.click(screen.getByRole('button', { name: 'Review case' }));
    expect(await screen.findByLabelText('Why are you opening it?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open conversation' }).disabled).toBe(true);
  });

  it('explains when the account is not a moderator', async () => {
    mockApi({
      ...signedInVendor,
      'GET /moderation/access': {
        status: 403,
        body: { error: { code: 'FORBIDDEN', message: 'Forbidden' } },
      },
    });
    renderApp('/vendor/moderation');
    expect(await screen.findByText('Moderation is not available')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Vendor portal' });
    expect(within(nav).queryByRole('link', { name: 'Moderation' })).toBeNull();
  });
});
