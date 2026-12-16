/**
 * Batch AI-3 — Flo for Business confirmation cards and the manual "Mark all as prepared"
 * button. Cards render backend values only; nothing changes until the confirm request.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { allocation, financeView, makeQuote, NO_ACTIONS, phase5Fields } from './rentalFixtures.js';

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollTo ??= function scrollTo() {};
  window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
});
beforeEach(() => resetCsrfToken());

const CID = 'b00000000000000000000009';
const AID = 'a00000000000000000000001';
const AID2 = 'a00000000000000000000002';
const VERSION = 'f'.repeat(64);
const now = new Date().toISOString();

const conversation = {
  id: CID,
  title: 'Mark all units for RF-ABC234 as prepared',
  messageCount: 2,
  lastMessageAt: now,
  createdAt: now,
  updatedAt: now,
};

const preview = {
  title: 'Prepare 2 units for RF-ABC234',
  facts: [
    { label: 'Rental', value: 'RF-ABC234' },
    { label: 'Customer', value: 'Casey Customer' },
  ],
  progress: { label: 'Prepared units', current: 1, proposed: 3, total: 3 },
  items: {
    title: 'Units',
    rows: [
      {
        label: 'CAM-001 · Sony A7 IV',
        current: 'Assigned',
        proposed: 'Prepared',
        tone: 'positive',
      },
      {
        label: 'CAM-003 · Sony A7 IV',
        current: 'Prepared',
        proposed: 'Unchanged (already prepared)',
        tone: 'neutral',
      },
    ],
  },
  warnings: [],
  effects: [
    'The rental is NOT marked ready, handed over or started: do that on the rental page as usual.',
  ],
  links: [{ label: 'Open RF-ABC234', to: '/vendor/reservations/r00000000000000000000001' }],
};

const action = (over = {}) => ({
  id: AID,
  kind: 'prepare_units',
  label: 'Mark units prepared',
  confirmLabel: 'Mark prepared',
  tone: 'default',
  status: 'proposed',
  confirmable: true,
  refreshable: false,
  version: VERSION,
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  target: { type: 'reservation', label: 'RF-ABC234' },
  preview,
  result: null,
  failure: null,
  staleReason: null,
  createdAt: now,
  ...over,
});

const messagesWith = (a) => [
  { id: 'm1', role: 'user', text: conversation.title, createdAt: now },
  {
    id: 'm2',
    role: 'assistant',
    text: 'I prepared a card below. Review it and press "Mark prepared". Nothing has changed yet.',
    status: 'ok',
    toolsUsed: ['preparePreparation'],
    createdAt: now,
    structured: { followUps: [], limitations: [], links: [], blocks: [], actions: [a] },
  },
];

const base = (card, extra = {}) => ({
  ...signedInVendor,
  'GET /vendor/business-ai/status': {
    body: { status: { enabled: true, isRealAi: false, maxMessageChars: 2000 } },
  },
  'GET /vendor/business-ai/conversations': {
    body: { items: [conversation], pagination: { page: 1, limit: 50, total: 1, totalPages: 1 } },
  },
  [`GET /vendor/business-ai/conversations/${CID}`]: {
    body: { conversation, messages: messagesWith(card) },
  },
  ...extra,
});

const openConversation = () => renderApp(`/vendor/flo?c=${CID}`);

describe('Flo for Business confirmation cards', () => {
  it('shows the backend preview and changes nothing until confirm', async () => {
    const confirm = Promise.withResolvers();
    const fetch = mockApi(
      base(action(), {
        [`POST /vendor/business-ai/actions/${AID}/confirm`]: () => confirm.promise,
      }),
    );
    openConversation();
    const card = await screen.findByRole(
      'region',
      { name: 'Prepare 2 units for RF-ABC234' },
      { timeout: 5000 },
    );
    const avatar = card.closest('li').querySelector('[data-assistant-avatar]');
    expect(avatar.dataset.state).toBe('explaining');
    expect(within(card).getByText('Waiting for your confirmation')).toBeTruthy();
    expect(within(card).getByText('Casey Customer')).toBeTruthy();
    expect(
      within(card)
        .getByRole('progressbar', { name: 'Prepared units' })
        .getAttribute('aria-valuenow'),
    ).toBe('1');
    expect(within(card).getByText(/NOT marked ready/)).toBeTruthy();
    expect(callsTo(fetch, `POST /vendor/business-ai/actions/${AID}/confirm`)).toHaveLength(0);

    fireEvent.click(within(card).getByRole('button', { name: 'Mark prepared' }));
    await waitFor(() => expect(avatar.dataset.state).toBe('processing'));
    confirm.resolve({
          status: 201,
          body: {
            replayed: false,
            action: action({
              status: 'executed',
              confirmable: false,
              result: {
                message: '2 units marked prepared on RF-ABC234 (3 of 3 prepared).',
                progress: { prepared: 3, total: 3 },
                links: preview.links,
              },
            }),
          },
    });
    await within(card).findByText('Done');
    await waitFor(() => expect(avatar.dataset.state).toBe('success'));
    const calls = callsTo(fetch, `POST /vendor/business-ai/actions/${AID}/confirm`);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0][1].body)).toEqual({ version: VERSION });
    expect(within(card).getByText(/2 units marked prepared on RF-ABC234/)).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Mark prepared' })).toBeNull();
  });

  it('a stale card explains why and can be prepared again', async () => {
    const stale = action({
      status: 'stale',
      confirmable: false,
      refreshable: true,
      staleReason: 'CAM-001 was prepared by someone else after this preview.',
    });
    let current = action();
    const fetch = mockApi(
      base(action(), {
        [`POST /vendor/business-ai/actions/${AID}/confirm`]: () => {
          current = stale;
          return {
            status: 409,
            body: {
              error: { code: 'ACTION_STALE', message: 'The records changed since this preview.' },
            },
          };
        },
        [`GET /vendor/business-ai/actions/${AID}`]: () => ({ body: { action: current } }),
        [`POST /vendor/business-ai/actions/${AID}/refresh`]: {
          status: 201,
          body: {
            action: action({
              id: AID2,
              version: 'e'.repeat(64),
              preview: { ...preview, title: 'Prepare 1 unit for RF-ABC234' },
            }),
          },
        },
      }),
    );
    openConversation();
    const card = await screen.findByRole(
      'region',
      { name: 'Prepare 2 units for RF-ABC234' },
      { timeout: 5000 },
    );
    fireEvent.click(within(card).getByRole('button', { name: 'Mark prepared' }));
    await within(card).findByText(/prepared by someone else/);
    const avatar = card.closest('li').querySelector('[data-assistant-avatar]');
    await waitFor(() => expect(avatar.dataset.state).toBe('error'));
    expect(within(card).getByText('Records changed')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Prepare again' }));
    await screen.findByRole('region', { name: 'Prepare 1 unit for RF-ABC234' });
    expect(callsTo(fetch, `POST /vendor/business-ai/actions/${AID}/refresh`)).toHaveLength(1);
    await waitFor(() => expect(within(card).getByText('Replaced by a newer version')).toBeTruthy());
  });

  it('a refused "Prepare again" explains why on a stale card', async () => {
    mockApi(
      base(
        action({
          status: 'stale',
          confirmable: false,
          refreshable: true,
          staleReason: 'The records changed after this preview.',
        }),
        {
          [`POST /vendor/business-ai/actions/${AID}/refresh`]: {
            status: 409,
            body: {
              error: {
                code: 'ACTION_NOT_POSSIBLE',
                message: 'RF-ABC234 is not awaiting approval any more.',
              },
            },
          },
        },
      ),
    );
    openConversation();
    const card = await screen.findByRole(
      'region',
      { name: 'Prepare 2 units for RF-ABC234' },
      { timeout: 5000 },
    );
    fireEvent.click(within(card).getByRole('button', { name: 'Prepare again' }));
    await within(card).findByText('RF-ABC234 is not awaiting approval any more.');
  });

  it('cancel dismisses the card; refine starts a message in the composer', async () => {
    const fetch = mockApi(
      base(action(), {
        [`POST /vendor/business-ai/actions/${AID}/dismiss`]: {
          body: { action: action({ status: 'cancelled', confirmable: false }) },
        },
      }),
    );
    openConversation();
    const card = await screen.findByRole(
      'region',
      { name: 'Prepare 2 units for RF-ABC234' },
      { timeout: 5000 },
    );
    fireEvent.click(within(card).getByRole('button', { name: 'Refine' }));
    const composer = screen.getByLabelText('Ask Flo about your business');
    expect(composer.value).toBe('Change this: ');
    fireEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
    await within(card).findByText(/You cancelled this action/);
    expect(callsTo(fetch, `POST /vendor/business-ai/actions/${AID}/dismiss`)).toHaveLength(1);
    expect(callsTo(fetch, `POST /vendor/business-ai/actions/${AID}/confirm`)).toHaveLength(0);
  });

  it('executed and expired cards persist without confirm buttons', async () => {
    mockApi(base(action({ status: 'expired', confirmable: false, refreshable: true })));
    openConversation();
    const card = await screen.findByRole(
      'region',
      { name: 'Prepare 2 units for RF-ABC234' },
      { timeout: 5000 },
    );
    expect(within(card).getByText('Expired')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Mark prepared' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Prepare again' })).toBeTruthy();
  });
});

// ---- manual Mark All -------------------------------------------------------------------------

const RID = 'r00000000000000000000001';
const URL_ = `/vendor/reservations/${RID}`;

function rental(allocations) {
  const quote = makeQuote();
  return {
    id: RID,
    reference: 'RF-ABC234',
    status: 'preparing',
    storedStatus: 'preparing',
    customer: { id: 'c1', fullName: 'Casey Customer', email: 'casey@example.test' },
    startAt: '2099-01-01T05:00:00.000Z',
    endAt: '2099-01-02T07:00:00.000Z',
    holdExpiresAt: null,
    items: quote.lines.map((line) => ({
      ...line,
      equipment: { ...line.equipment, id: 'e00000000000000000000001' },
      units: [
        { id: 'u1', assetCode: 'CAM-001' },
        { id: 'u2', assetCode: 'CAM-002' },
      ],
    })),
    packages: [],
    pricing: quote.pricing,
    customerNotes: '',
    vendorNotes: '',
    statusReason: '',
    statusHistory: [],
    allowedActions: { ...NO_ACTIONS, prepare: true },
    ...phase5Fields({ allocations }),
    createdAt: '2098-12-01T00:00:00.000Z',
    updatedAt: now,
  };
}

describe('Mark all as prepared', () => {
  it('prepares every eligible unit in one request and reports progress', async () => {
    let current = rental([
      allocation('u1', 'CAM-001', { state: 'prepared' }),
      allocation('u2', 'CAM-002'),
    ]);
    const fetch = mockApi({
      ...signedInVendor,
      [`GET ${URL_}/finance`]: { body: financeView() },
      [`GET ${URL_}`]: () => ({ body: { reservation: current } }),
      [`POST ${URL_}/preparation/prepare-all`]: () => {
        current = rental([
          allocation('u1', 'CAM-001', { state: 'prepared' }),
          allocation('u2', 'CAM-002', { state: 'prepared' }),
        ]);
        return {
          body: {
            reservation: current,
            prepared: [{ unit: 'u2', assetCode: 'CAM-002' }],
            alreadyPrepared: ['CAM-001'],
            skipped: [],
            progress: { prepared: 2, total: 2 },
          },
        };
      },
    });
    renderApp(URL_);
    fireEvent.click(
      await screen.findByRole('tab', { name: 'Rental operations' }, { timeout: 5000 }),
    );
    const box = screen.getByTestId('prepare-all');
    expect(within(box).getByText('1 of 2 units prepared')).toBeTruthy();
    expect(within(box).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1');
    // Individual controls stay available.
    expect(
      within(screen.getByTestId('unit-CAM-002')).getByRole('button', { name: 'Mark prepared' }),
    ).toBeTruthy();

    fireEvent.click(within(box).getByRole('button', { name: 'Mark all as prepared (1)' }));
    await within(screen.getByTestId('prepare-all')).findByText(
      /1 unit marked prepared, 1 already prepared/,
    );
    expect(callsTo(fetch, `POST ${URL_}/preparation/prepare-all`)).toHaveLength(1);
    const after = screen.getByTestId('prepare-all');
    expect(within(after).getByText('2 of 2 units prepared')).toBeTruthy();
    expect(within(after).getByRole('button', { name: 'All units prepared' }).disabled).toBe(true);
  });

  it('shows the error and keeps the units unchanged when it fails', async () => {
    const current = rental([allocation('u1', 'CAM-001'), allocation('u2', 'CAM-002')]);
    mockApi({
      ...signedInVendor,
      [`GET ${URL_}/finance`]: { body: financeView() },
      [`GET ${URL_}`]: { body: { reservation: current } },
      [`POST ${URL_}/preparation/prepare-all`]: {
        status: 409,
        body: { error: { code: 'INVALID_STATUS', message: 'Start preparation first.' } },
      },
    });
    renderApp(URL_);
    fireEvent.click(
      await screen.findByRole('tab', { name: 'Rental operations' }, { timeout: 5000 }),
    );
    const box = screen.getByTestId('prepare-all');
    fireEvent.click(within(box).getByRole('button', { name: 'Mark all as prepared (2)' }));
    await within(box).findByText(/Start preparation first/);
    expect(within(box).getByText('0 of 2 units prepared')).toBeTruthy();
  });
});
