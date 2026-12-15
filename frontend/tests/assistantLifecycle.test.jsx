/**
 * Ask RentFlow — one conversation lifecycle for the mini chat and the full page
 * (deletion, synchronisation, reload, account switching, concurrent / late
 * responses, stale conversation recovery), the rental request cards, malformed
 * structured answers, the assistant avatar and the hidden-scrollbar sidebar.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import AssistantAvatar from '../src/features/assistant/AssistantAvatar.jsx';
import { normalizeStructured } from '../src/features/assistant/structured.js';
import {
  conversationDeleted,
  rememberedConversation,
  resetConversationLifecycle,
} from '../src/features/assistant/chat/conversationLifecycle.js';
import { callsTo, customerUser, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeEach(() => {
  resetCsrfToken();
  sessionStorage.clear();
});

const KEY = `rentflow.assistant.conversation:${customerUser.id}`;
const signedInCustomer = { 'GET /auth/me': { body: { user: customerUser } } };
const STATUS = {
  body: {
    status: {
      enabled: true,
      source: 'gemini',
      isRealAi: true,
      model: 'gemini-test',
      maxMessageChars: 2000,
    },
  },
};
const conv = (id, title = 'Wedding camera') => ({ id, title, messageCount: 2 });
const reply = (id, text) => ({
  id,
  role: 'assistant',
  text,
  source: 'gemini',
  status: 'ok',
  toolsUsed: [],
  structured: { message: text },
  createdAt: '2026-12-01T05:00:01.000Z',
});
const user = (id, text) => ({ id, role: 'user', text, createdAt: '2026-12-01T05:00:00.000Z' });
const launcher = () => screen.findByRole('button', { name: 'Ask Flo' });
/** Opens the mini chat (it may still be open from before a navigation). */
async function openMini() {
  const button = await screen.findByRole('button', { name: /Ask Flo|Minimize chat/ });
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
}
const chatWindow = () => screen.findByRole('dialog', { name: 'Flo' });

/** A small in-memory assistant backend: conversations can be created and deleted. */
function backend(extra = {}) {
  const store = new Map();
  let next = 1;
  const handlers = {
    ...signedInCustomer,
    'GET /catalog/equipment': {
      body: { items: [], pagination: { page: 1, limit: 8, total: 0, pages: 0 } },
    },
    'GET /catalog/packages': { body: { items: [] } },
    'GET /customer/ai/status': STATUS,
    'GET /customer/ai/conversations': () => ({
      body: { items: [...store.keys()].map((id) => conv(id)), pagination: {} },
    }),
    'POST /customer/ai/conversations': () => {
      const id = `c${next++}`;
      store.set(id, []);
      return { status: 201, body: { conversation: conv(id, 'New conversation') } };
    },
    ...extra,
  };
  function register(id) {
    handlers[`GET /customer/ai/conversations/${id}`] = () =>
      store.has(id)
        ? { body: { conversation: conv(id), messages: store.get(id) } }
        : {
            status: 404,
            body: { error: { code: 'NOT_FOUND', message: 'Conversation not found' } },
          };
    handlers[`DELETE /customer/ai/conversations/${id}`] = () => {
      store.delete(id);
      return { status: 204, body: null };
    };
    handlers[`POST /customer/ai/conversations/${id}/messages`] ??= (init) => {
      if (!store.has(id)) {
        return {
          status: 404,
          body: { error: { code: 'NOT_FOUND', message: 'Conversation not found' } },
        };
      }
      const text = JSON.parse(init.body).text;
      const n = store.get(id).length;
      const msgs = [user(`${id}-u${n}`, text), reply(`${id}-a${n}`, `Answer in ${id}: ${text}`)];
      store.get(id).push(...msgs);
      return { body: { conversation: conv(id), messages: msgs } };
    };
  }
  // The route table is copied by mockApi: declare every id a test may use up front.
  for (const id of ['c1', 'c2', 'c3', 'c9']) register(id);
  const fetchMock = mockApi(handlers);
  return {
    fetchMock,
    store,
    seed(id, messages) {
      store.set(id, messages);
    },
    dropServerSide(id) {
      store.delete(id);
    },
  };
}

async function sendInMini(text) {
  const box = await screen.findByLabelText('Message the assistant');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

describe('conversation deletion and synchronisation', () => {
  it('deleting on the full page clears the mini chat at once; the next message starts afresh', async () => {
    const api = backend();
    const { router } = renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('First question');
    expect(await screen.findByText('Answer in c1: First question')).toBeTruthy();
    expect(sessionStorage.getItem(KEY)).toBe('c1');

    // Expand: the full page continues the same conversation.
    fireEvent.click(screen.getByRole('link', { name: 'Open full view' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/assistant'));
    expect(await screen.findAllByText('Answer in c1: First question')).toBeTruthy();

    // Delete it on the full page.
    const nav = await screen.findByRole('navigation', { name: 'Conversation history' });
    fireEvent.click(within(nav).getByRole('button', { name: /Delete conversation/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(callsTo(api.fetchMock, 'DELETE /customer/ai/conversations/c1')).toHaveLength(1),
    );
    await waitFor(() => expect(screen.queryByText('Answer in c1: First question')).toBeNull());
    expect(sessionStorage.getItem(KEY)).toBeNull();

    // Back on another page: the mini chat no longer shows the deleted messages.
    await act(() => router.navigate({ to: '/equipment' }));
    await openMini();
    const dialog = await chatWindow();
    expect(within(dialog).queryByText('First question')).toBeNull();
    expect(await within(dialog).findByText(/Hey! I.m Flo\./)).toBeTruthy();

    // A new message creates a new conversation instead of "Conversation not found".
    await sendInMini('Second question');
    expect(await within(dialog).findByText('Answer in c2: Second question')).toBeTruthy();
    expect(callsTo(api.fetchMock, 'POST /customer/ai/conversations/c1/messages')).toHaveLength(1);
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBe('c2');
  });

  it('a remembered conversation deleted elsewhere is not restored after a reload', async () => {
    sessionStorage.setItem(KEY, 'c9');
    const api = backend();
    api.seed('c9', []);
    api.dropServerSide('c9'); // deleted in another tab: the API now answers 404
    renderApp('/equipment');
    fireEvent.click(await launcher());
    const dialog = await chatWindow();
    expect(await within(dialog).findByText(/Hey! I.m Flo\./)).toBeTruthy();
    await waitFor(() => expect(sessionStorage.getItem(KEY)).toBeNull());
    expect(within(dialog).queryByText(/couldn’t load this conversation/)).toBeNull();
  });

  it('stale conversation recovery: a 404 on send moves the message to a new conversation', async () => {
    const api = backend();
    renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('Hello');
    const dialog = await chatWindow();
    expect(await within(dialog).findByText('Answer in c1: Hello')).toBeTruthy();
    api.dropServerSide('c1'); // deleted in another tab
    await sendInMini('Still there?');
    expect(await within(dialog).findByText('Answer in c2: Still there?')).toBeTruthy();
    // The deleted conversation's messages are gone from the mini chat, no error shown.
    expect(within(dialog).queryByText('Answer in c1: Hello')).toBeNull();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBe('c2');
  });

  it('a late answer for a conversation deleted meanwhile is never shown', async () => {
    let release;
    const api = backend({
      'POST /customer/ai/conversations/c1/messages': () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              body: {
                conversation: conv('c1'),
                messages: [user('u1', 'Slow one'), reply('a1', 'Late answer')],
              },
            });
        }),
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('Slow one');
    await waitFor(() => expect(release).toBeTypeOf('function'));
    act(() => conversationDeleted('c1', { userId: customerUser.id }));
    await act(async () => release());
    const dialog = await chatWindow();
    await waitFor(() => expect(within(dialog).queryByText('Sending…')).toBeNull());
    expect(within(dialog).queryByText('Late answer')).toBeNull();
    expect(api.store.has('c1')).toBe(true);
  });

  it('only one request at a time: a second send while answering is ignored', async () => {
    let release;
    const api = backend({
      'POST /customer/ai/conversations/c1/messages': () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              body: { conversation: conv('c1'), messages: [user('u1', 'A'), reply('a1', 'One')] },
            });
        }),
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('A');
    await waitFor(() => expect(release).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: 'B' } });
    fireEvent.keyDown(screen.getByLabelText('Message the assistant'), { key: 'Enter' });
    await act(async () => release());
    expect(await screen.findByText('One')).toBeTruthy();
    expect(callsTo(api.fetchMock, 'POST /customer/ai/conversations/c1/messages')).toHaveLength(1);
  });

  it('messages sent on the full page appear in the mini chat (same conversation)', async () => {
    const api = backend();
    const { router } = renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('Mini question');
    expect(await screen.findByText('Answer in c1: Mini question')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Open full view' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/assistant'));
    const box = await screen.findByLabelText('Message the assistant');
    await screen.findAllByText('Answer in c1: Mini question');
    fireEvent.change(box, { target: { value: 'Page question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Answer in c1: Page question')).toBeTruthy();
    await act(() => router.navigate({ to: '/equipment' }));
    await openMini();
    const dialog = await chatWindow();
    expect(within(dialog).getByText('Answer in c1: Page question')).toBeTruthy();
    expect(within(dialog).getByText('Answer in c1: Mini question')).toBeTruthy();
    expect(api.store.get('c1')).toHaveLength(4);
  });
});

describe('account isolation', () => {
  it('switching account forgets the previous account’s remembered conversation', () => {
    resetConversationLifecycle('user-a');
    rememberedConversation.set('user-a', 'conv-a');
    expect(rememberedConversation.get('user-a')).toBe('conv-a');
    resetConversationLifecycle('user-b');
    expect(sessionStorage.getItem('rentflow.assistant.conversation:user-a')).toBeNull();
    expect(rememberedConversation.get('user-b')).toBeNull();
    rememberedConversation.set('user-b', 'conv-b');
    resetConversationLifecycle(null); // sign-out
    expect(sessionStorage.getItem('rentflow.assistant.conversation:user-b')).toBeNull();
  });

  it('a deleted conversation id can never be remembered again', () => {
    resetConversationLifecycle('user-a');
    conversationDeleted('gone-1', { userId: 'user-a' });
    rememberedConversation.set('user-a', 'gone-1');
    expect(sessionStorage.getItem('rentflow.assistant.conversation:user-a')).toBeNull();
  });

  it('another customer’s remembered conversation is never loaded', async () => {
    sessionStorage.setItem('rentflow.assistant.conversation:someone-else', 'cX');
    const api = backend();
    renderApp('/equipment');
    fireEvent.click(await launcher());
    await chatWindow();
    expect(await screen.findByText(/Hey! I.m Flo\./)).toBeTruthy();
    expect(callsTo(api.fetchMock, 'GET /customer/ai/conversations/cX')).toHaveLength(0);
  });
});

// ---- rental request cards ------------------------------------------------------------------

const PROPOSAL = {
  id: 'p1',
  status: 'proposed',
  confirmable: true,
  quoteVersion: 'a'.repeat(64),
  startAt: '2026-12-20T05:00:00.000Z',
  endAt: '2026-12-21T05:00:00.000Z',
  period: 'Sun 20 Dec 2026, 10:00 PKT → Mon 21 Dec 2026, 10:00 PKT',
  billableHours: 24,
  duration: '1 day',
  lines: [
    {
      equipment: 'sony-a7',
      name: 'Sony A7',
      package: null,
      quantity: 1,
      billing: '1 day (daily rate)',
      dailyRate: 6500,
      hourlyRate: null,
      unitCharge: 6500,
      rentalCharge: 6500,
      deposit: 50000,
    },
  ],
  availability: [
    {
      equipment: 'sony-a7',
      name: 'Sony A7',
      requestedQuantity: 1,
      availableQuantity: 2,
      available: true,
    },
  ],
  available: true,
  totals: {
    currency: 'PKR',
    rentalSubtotal: 6500,
    depositTotal: 50000,
    additionalCharges: [],
    totalPayable: 56500,
  },
  items: [{ equipment: 'sony-a7', quantity: 1 }],
  packages: [],
  reservation: null,
  failure: null,
};

function proposalChat(extra = {}) {
  return backend({
    'POST /customer/ai/conversations/c1/messages': () => ({
      body: {
        conversation: conv('c1'),
        messages: [
          user('u1', 'Book the Sony A7'),
          {
            ...reply('a1', 'I’ve prepared your rental request. Review it and press Confirm.'),
            structured: {
              message: 'I’ve prepared your rental request.',
              rentalProposal: PROPOSAL,
            },
          },
        ],
      },
    }),
    ...extra,
  });
}

describe('rental request cards', () => {
  it('shows the backend quote and submits only on Confirm — never called a confirmed booking', async () => {
    const api = proposalChat({
      'POST /customer/ai/proposals/p1/confirm': (init) => ({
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
              rentalSubtotal: 6500,
              depositTotal: 50000,
              totalPayable: 56500,
            },
            href: '/account/reservations/RF-ABC234',
            echoed: JSON.parse(init.body),
          },
          replayed: false,
        },
      }),
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('Book the Sony A7');
    const card = await screen.findByRole('region', { name: 'Rental request summary' });
    expect(within(card).getByText('Waiting for your confirmation')).toBeTruthy();
    expect(within(card).getByText(/Nothing is reserved until you confirm/)).toBeTruthy();
    expect(within(card).getAllByText(/56,500/).length).toBeGreaterThan(0);
    expect(callsTo(api.fetchMock, 'POST /customer/ai/proposals/p1/confirm')).toHaveLength(0);

    fireEvent.click(within(card).getByRole('button', { name: 'Confirm rental request' }));
    expect(await within(card).findByText(/Rental request RF-ABC234 submitted/)).toBeTruthy();
    expect(within(card).getByText(/not a confirmed booking yet/)).toBeTruthy();
    const [[, init]] = callsTo(api.fetchMock, 'POST /customer/ai/proposals/p1/confirm');
    expect(JSON.parse(init.body)).toEqual({ quoteVersion: PROPOSAL.quoteVersion });
    expect(
      within(card).getByRole('link', { name: 'View request RF-ABC234' }).getAttribute('href'),
    ).toBe('/account/reservations/RF-ABC234');
    expect(within(card).queryByRole('button', { name: 'Confirm rental request' })).toBeNull();
  });

  it('changed terms on confirm show the updated proposal for a new confirmation', async () => {
    const updated = {
      ...PROPOSAL,
      id: 'p2',
      quoteVersion: 'b'.repeat(64),
      totals: { ...PROPOSAL.totals, rentalSubtotal: 7000, totalPayable: 57000 },
    };
    proposalChat({
      'POST /customer/ai/proposals/p1/confirm': {
        status: 409,
        body: {
          error: {
            code: 'PROPOSAL_CHANGED',
            message: 'The price or terms changed.',
            details: [{ proposal: updated, changed: true }],
          },
        },
      },
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('Book the Sony A7');
    const card = await screen.findByRole('region', { name: 'Rental request summary' });
    fireEvent.click(within(card).getByRole('button', { name: 'Confirm rental request' }));
    const fresh = await screen.findByRole('region', { name: 'Updated rental request' });
    expect(within(fresh).getAllByText(/57,000/).length).toBeGreaterThan(0);
    expect(within(fresh).getByRole('button', { name: 'Confirm rental request' })).toBeTruthy();
    expect(within(card).getByText('Replaced by updated terms')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Confirm rental request' })).toBeNull();
  });

  it('a reloaded conversation shows the latest terms and their outcome under a replaced proposal', async () => {
    const api = backend();
    api.seed('c1', [
      user('u1', 'Book the Sony A7'),
      {
        ...reply('a1', 'I’ve prepared your rental request.'),
        structured: {
          message: 'I’ve prepared your rental request.',
          rentalProposal: {
            ...PROPOSAL,
            status: 'superseded',
            confirmable: false,
            replacement: {
              ...PROPOSAL,
              id: 'p2',
              status: 'submitted',
              confirmable: false,
              reservation: { reference: 'RF-XYZ789', status: 'pending_confirmation' },
            },
          },
        },
      },
    ]);
    sessionStorage.setItem(KEY, 'c1');
    renderApp('/assistant');
    const card = await screen.findByRole('region', { name: 'Rental request summary' });
    expect(within(card).getByText('Replaced by updated terms')).toBeTruthy();
    const latest = screen.getByRole('region', { name: 'Updated rental request' });
    expect(within(latest).getByText(/Rental request RF-XYZ789 submitted/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm rental request' })).toBeNull();
  });

  it('Change quantity and Cancel call the proposal API', async () => {
    const api = proposalChat({
      'POST /customer/ai/proposals/p1/revise': (init) => ({
        status: 201,
        body: {
          proposal: {
            ...PROPOSAL,
            id: 'p3',
            items: JSON.parse(init.body).items,
            lines: [{ ...PROPOSAL.lines[0], quantity: 2, rentalCharge: 13000 }],
          },
        },
      }),
      'POST /customer/ai/proposals/p3/cancel': {
        body: { proposal: { ...PROPOSAL, id: 'p3', status: 'cancelled', confirmable: false } },
      },
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('Book the Sony A7');
    const card = await screen.findByRole('region', { name: 'Rental request summary' });
    fireEvent.click(within(card).getByRole('button', { name: 'Edit request' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Change quantity' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Increase quantity of Sony A7' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Check new quantity' }));
    const fresh = await screen.findByRole('region', { name: 'Updated rental request' });
    const [[, init]] = callsTo(api.fetchMock, 'POST /customer/ai/proposals/p1/revise');
    expect(JSON.parse(init.body)).toEqual({ items: [{ equipment: 'sony-a7', quantity: 2 }] });
    expect(within(fresh).getByText(/2 × Sony A7/)).toBeTruthy();
    fireEvent.click(within(fresh).getByRole('button', { name: 'Cancel' }));
    expect(await within(fresh).findByText(/This proposal was cancelled/)).toBeTruthy();
  });

  it('renders rental history with the shop’s reason and the account summary', async () => {
    backend({
      'POST /customer/ai/conversations/c1/messages': () => ({
        body: {
          conversation: conv('c1'),
          messages: [
            user('u1', 'My rentals'),
            {
              ...reply('a1', 'Here are your rentals.'),
              structured: {
                message: 'Here are your rentals.',
                account: {
                  name: 'Casey Customer',
                  memberSince: 'Sun 1 Nov 2026',
                  reservations: {
                    current: 1,
                    upcoming: 0,
                    pending: 0,
                    completed: 2,
                    cancelled: 0,
                    rejected: 1,
                  },
                },
                rentals: [
                  {
                    reference: 'RF-ABC235',
                    status: 'rejected',
                    pickupTime: 'Thu 3 Dec 2026, 10:00 PKT',
                    returnTime: 'Fri 4 Dec 2026, 10:00 PKT',
                    duration: '1 day',
                    items: ['1 × Sony A7'],
                    rentalCharge: 6500,
                    refundableDeposit: 50000,
                    reason: 'Camera in service',
                  },
                ],
              },
            },
          ],
        },
      }),
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('My rentals');
    const rentals = await screen.findByRole('region', { name: 'Your rentals' });
    expect(within(rentals).getByText('Rejected')).toBeTruthy();
    expect(within(rentals).getByText(/Reason given by the shop: Camera in service/)).toBeTruthy();
    expect(within(rentals).getByRole('link', { name: 'RF-ABC235' }).getAttribute('href')).toBe(
      '/account/reservations/RF-ABC235',
    );
    const account = screen.getByRole('region', { name: 'Your account' });
    expect(within(account).getByText('Casey Customer')).toBeTruthy();
  });
});

describe('robustness and identity', () => {
  it('malformed structured answers drop the broken parts without crashing', () => {
    expect(normalizeStructured(null)).toBeNull();
    expect(normalizeStructured('html<script>')).toBeNull();
    const s = normalizeStructured({
      recommendations: [{ equipment: 'x' }, null, 'bad'],
      rentalProposal: { id: 1, lines: 'nope' },
      rentals: [{ reference: 5 }],
      actions: [{ type: 'view_reservations', params: 'x' }],
      followUpQuestions: ['ok?', 7, ''],
      comparison: { items: 'x' },
    });
    expect(s.recommendations).toEqual([]);
    expect(s.rentalProposal).toBeNull();
    expect(s.rentals).toEqual([]);
    expect(s.comparison).toBeNull();
    expect(s.actions).toEqual([{ type: 'view_reservations', params: {} }]);
    expect(s.followUpQuestions).toEqual(['ok?']);
  });

  it('a malformed answer renders its text and nothing else', async () => {
    backend({
      'POST /customer/ai/conversations/c1/messages': () => ({
        body: {
          conversation: conv('c1'),
          messages: [
            user('u1', 'Hi'),
            {
              ...reply('a1', 'Plain answer.'),
              structured: { rentalProposal: { id: 'x' }, recommendations: 'oops', rentals: {} },
            },
          ],
        },
      }),
    });
    renderApp('/equipment');
    fireEvent.click(await launcher());
    await sendInMini('Hi');
    expect(await screen.findByText('Plain answer.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Rental request summary' })).toBeNull();
  });

  it('the avatar shows the mascot when configured and falls back to the icon on error', () => {
    const { container, rerender } = render(<AssistantAvatar mascot={{ src: null }} />);
    expect(container.querySelector('[data-assistant-avatar]').dataset.assistantAvatar).toBe('icon');
    rerender(<AssistantAvatar mascot={{ src: '/mascot.svg' }} />);
    const img = container.querySelector('img');
    expect(img.getAttribute('src')).toBe('/mascot.svg');
    expect(img.getAttribute('alt')).toBe('');
    fireEvent.error(img);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-assistant-avatar]').dataset.assistantAvatar).toBe('icon');
  });

  it('the full page’s conversation sidebar scrolls without a visible scrollbar', async () => {
    backend();
    renderApp('/assistant');
    const sidebar = await screen.findByRole('navigation', { name: 'Conversation history' });
    expect(sidebar.className).toMatch(/rf-scrollbar-hidden/);
    expect(sidebar.className).toMatch(/overflow-y-auto/); // still scrollable (wheel, touch, keys)
  });
});
