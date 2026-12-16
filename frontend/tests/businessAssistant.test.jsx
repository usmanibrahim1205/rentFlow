import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import {
  chartIsDrawable,
  comparisonText,
  formatBlockValue,
  groupByDate,
} from '../src/features/business-assistant/format.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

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

const CID = 'b00000000000000000000001';
const conversation = {
  id: CID,
  title: 'How is my business performing this month?',
  messageCount: 2,
  lastMessageAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
const answer = {
  id: 'm2',
  role: 'assistant',
  text: 'Rental revenue for 1–20 Nov 2026 is Rs 43,000, up from Rs 8,000.\n\n- Cash collected: Rs 30,000',
  status: 'ok',
  toolsUsed: ['revenueSummary'],
  createdAt: new Date().toISOString(),
  structured: {
    context: {
      topic: 'revenue',
      period: { label: '1–20 Nov 2026 (month to date)', from: '2026-11-01', to: '2026-11-20' },
      comparedWith: { label: '1–20 Oct 2026' },
    },
    followUps: ['Break it down by category'],
    limitations: [],
    links: [{ label: 'Open RF-BKR223', to: '/vendor/reservations/r00000000000000000000002' }],
    blocks: [
      {
        id: 'b1',
        type: 'metrics',
        title: 'Business performance',
        items: [
          {
            key: 'rentalRevenue',
            label: 'Rental revenue',
            value: 43000,
            format: 'pkr',
            comparison: {
              previous: 8000,
              delta: 35000,
              percent: 437.5,
              direction: 'up',
              tone: 'positive',
            },
          },
          {
            key: 'depositsHeld',
            label: 'Deposits held (refundable)',
            value: 20000,
            format: 'pkr',
            hint: 'Not revenue',
          },
          { key: 'averageRentalValue', label: 'Average rental value', value: null, format: 'pkr' },
        ],
      },
      {
        id: 'b2',
        type: 'table',
        title: 'Outstanding balances',
        columns: [
          { key: 'reference', label: 'Rental' },
          { key: 'balance', label: 'Balance', format: 'pkr' },
        ],
        rows: [
          {
            cells: { reference: 'RF-BKR223', balance: 13000 },
            link: { label: 'RF-BKR223', to: '/vendor/reservations/r00000000000000000000002' },
          },
        ],
      },
      {
        id: 'b3',
        type: 'chart',
        title: 'Revenue trend',
        chart: 'line',
        allowed: ['line', 'bar'],
        format: 'pkr',
        series: [{ key: 'rentalRevenue', label: 'Rental revenue' }],
        data: [
          { label: '1 Nov', rentalRevenue: 0 },
          { label: '2 Nov', rentalRevenue: 25000 },
        ],
      },
    ],
  },
};

const base = (extra = {}) => ({
  ...signedInVendor,
  'GET /vendor/business-ai/status': {
    body: { status: { enabled: true, isRealAi: false, maxMessageChars: 2000 } },
  },
  'GET /vendor/business-ai/conversations': {
    body: { items: [], pagination: { page: 1, limit: 50, total: 0, totalPages: 1 } },
  },
  ...extra,
});

describe('Flo for Business workspace', () => {
  it('a welcome suggestion sends a real question and shows the verified answer', async () => {
    let sent = false;
    const userMessage = {
      id: 'm1',
      role: 'user',
      text: 'How is my business performing this month?',
      createdAt: new Date().toISOString(),
    };
    const fetch = mockApi(
      base({
        'POST /vendor/business-ai/conversations': {
          status: 201,
          body: { conversation: { ...conversation, messageCount: 0 } },
        },
        [`GET /vendor/business-ai/conversations/${CID}`]: () => ({
          body: { conversation, messages: sent ? [userMessage, answer] : [] },
        }),
        [`POST /vendor/business-ai/conversations/${CID}/messages`]: () => {
          sent = true;
          return { body: { conversation, messages: [userMessage, answer] } };
        },
      }),
    );
    renderApp('/vendor/flo');
    const suggestion = await screen.findByRole(
      'button',
      { name: /How is my business performing this month\?/ },
      { timeout: 5000 },
    );
    fireEvent.click(suggestion);
    await screen.findByText(/Rental revenue for 1–20 Nov 2026 is Rs 43,000/, {}, { timeout: 5000 });
    expect(
      JSON.parse(
        callsTo(fetch, `POST /vendor/business-ai/conversations/${CID}/messages`)[0][1].body,
      ),
    ).toEqual({ text: 'How is my business performing this month?' });

    const metrics = screen.getByRole('region', { name: 'Business performance' });
    expect(within(metrics).getByText(/43,000/)).toBeTruthy();
    expect(within(metrics).getByText(/437\.5%/)).toBeTruthy();
    expect(within(metrics).getByText('—')).toBeTruthy(); // not computable, never 0
    expect(screen.getByText('1–20 Nov 2026 (month to date)')).toBeTruthy();
    const table = screen.getByRole('region', { name: 'Outstanding balances' });
    expect(within(table).getByRole('link', { name: 'RF-BKR223' }).getAttribute('href')).toBe(
      '/vendor/reservations/r00000000000000000000002',
    );
    expect(screen.getByRole('button', { name: 'Break it down by category' })).toBeTruthy();
    expect(screen.queryByText(/gemini/i)).toBeNull(); // no provider badge
  });

  it('a failed message keeps the text and can be retried', async () => {
    let attempts = 0;
    mockApi(
      base({
        'GET /vendor/business-ai/conversations': {
          body: {
            items: [conversation],
            pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
          },
        },
        [`GET /vendor/business-ai/conversations/${CID}`]: () => ({
          body: {
            conversation,
            messages:
              attempts >= 2
                ? [
                    {
                      id: 'm1',
                      role: 'user',
                      text: 'Show my outstanding payments.',
                      createdAt: new Date().toISOString(),
                    },
                    answer,
                  ]
                : [],
          },
        }),
        [`POST /vendor/business-ai/conversations/${CID}/messages`]: () => {
          attempts += 1;
          return attempts === 1
            ? {
                status: 503,
                body: {
                  error: {
                    code: 'AI_RATE_LIMITED',
                    message: 'The AI service is busy right now. Please try again shortly.',
                    details: [{ retryable: true }],
                  },
                },
              }
            : {
                body: {
                  conversation,
                  messages: [
                    {
                      id: 'm1',
                      role: 'user',
                      text: 'Show my outstanding payments.',
                      createdAt: new Date().toISOString(),
                    },
                    answer,
                  ],
                },
              };
        },
      }),
    );
    renderApp(`/vendor/flo?c=${CID}`);
    const box = await screen.findByLabelText('Ask Flo about your business', {}, { timeout: 5000 });
    fireEvent.change(box, { target: { value: 'Show my outstanding payments.' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect((await screen.findByRole('alert')).textContent).toMatch(/busy right now/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(/Rental revenue for 1–20 Nov/, {}, { timeout: 5000 });
    expect(attempts).toBe(2);
  });

  it('history is grouped by date, searchable and deletable', async () => {
    const old = {
      ...conversation,
      id: 'b00000000000000000000002',
      title: 'Older question',
      lastMessageAt: '2025-01-01T10:00:00Z',
      updatedAt: '2025-01-01T10:00:00Z',
    };
    const fetch = mockApi(
      base({
        'GET /vendor/business-ai/conversations': {
          body: {
            items: [conversation, old],
            pagination: { page: 1, limit: 50, total: 2, totalPages: 1 },
          },
        },
        'DELETE /vendor/business-ai/conversations/b00000000000000000000002': {
          status: 204,
          body: null,
        },
      }),
    );
    renderApp('/vendor/flo');
    const nav = await screen.findByRole(
      'navigation',
      { name: 'Conversation history' },
      { timeout: 5000 },
    );
    await within(nav).findByText('Older question');
    expect(within(nav).getByText('Today')).toBeTruthy();
    expect(within(nav).getByText('Earlier')).toBeTruthy();
    fireEvent.change(
      within(
        screen.getByRole('complementary', { name: 'Flo for Business conversations' }),
      ).getByLabelText('Search conversations'),
      { target: { value: 'older' } },
    );
    await waitFor(() =>
      expect(
        callsTo(fetch, 'GET /vendor/business-ai/conversations').some(
          ([url]) => new URL(url).searchParams.get('q') === 'older',
        ),
      ).toBe(true),
    );
    fireEvent.click(
      within(nav).getByRole('button', { name: 'Delete conversation “Older question”' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Delete conversation' }));
    await waitFor(() =>
      expect(
        callsTo(fetch, 'DELETE /vendor/business-ai/conversations/b00000000000000000000002'),
      ).toHaveLength(1),
    );
  });

  it('sends ordinary mini chat messages when the deployed API does not support page context', async () => {
    const question = 'How is my business performing this month?';
    const fetch = mockApi(
      base({
        'POST /vendor/business-ai/conversations': {
          status: 201,
          body: { conversation },
        },
        [`GET /vendor/business-ai/conversations/${CID}`]: {
          body: { conversation, messages: [] },
        },
        [`POST /vendor/business-ai/conversations/${CID}/messages`]: {
          body: { conversation, messages: [] },
        },
      }),
    );
    renderApp('/vendor');
    fireEvent.click(await screen.findByRole('button', { name: 'Open Flo for Business' }));
    const suggestion = await screen.findByRole('button', { name: question });
    await waitFor(() => expect(suggestion.disabled).toBe(false));
    expect(screen.queryByRole('button', { name: 'Clear context' })).toBeNull();
    fireEvent.click(suggestion);
    await waitFor(() => {
      const calls = callsTo(fetch, `POST /vendor/business-ai/conversations/${CID}/messages`);
      expect(calls).toHaveLength(1);
      expect(JSON.parse(calls[0][1].body)).toEqual({ text: question });
    });
  });

  it('disabled AI keeps the page usable and says so', async () => {
    mockApi(
      base({
        'GET /vendor/business-ai/status': {
          body: { status: { enabled: false, isRealAi: false, maxMessageChars: 2000 } },
        },
      }),
    );
    renderApp('/vendor/flo');
    expect(
      (await screen.findByText(/Flo for Business is not enabled/, {}, { timeout: 5000 }))
        .textContent,
    ).toMatch(/works as usual/);
    expect(screen.getByLabelText('Ask Flo about your business').disabled).toBe(true);
  });

  it('the vendor navigation links to Flo for Business', async () => {
    mockApi(base());
    renderApp('/vendor/flo');
    const links = await screen.findAllByRole(
      'link',
      { name: /Flo for Business/ },
      { timeout: 5000 },
    );
    expect(links.some((l) => l.getAttribute('href') === '/vendor/flo')).toBe(true);
  });
});

describe('block formatting and validation', () => {
  it('formats values and comparisons honestly', () => {
    expect(formatBlockValue(null, 'pkr')).toBe('—');
    expect(formatBlockValue(43000, 'pkr')).toMatch(/43,000/);
    expect(comparisonText({ delta: 5000, percent: null, direction: 'up' }, 'pkr')).toMatch(
      /from zero/,
    );
    expect(comparisonText({ delta: 0, percent: 0, direction: 'flat' }, 'pkr')).toBe('No change');
  });
  it('refuses to draw malformed charts', () => {
    expect(
      chartIsDrawable({
        chart: 'line',
        series: [{ key: 'v' }],
        data: [{ label: 'a', v: Number.NaN }],
      }),
    ).toBe(false);
    expect(
      chartIsDrawable({ chart: 'pie3d', series: [{ key: 'v' }], data: [{ label: 'a', v: 1 }] }),
    ).toBe(false);
    expect(
      chartIsDrawable({ chart: 'bar', series: [{ key: 'v' }], data: [{ label: 'a', v: 1 }] }),
    ).toBe(true);
  });
  it('groups history by last activity', () => {
    const now = new Date('2026-11-20T12:00:00');
    const groups = groupByDate(
      [
        { id: 1, lastMessageAt: '2026-11-20T09:00:00' },
        { id: 2, lastMessageAt: '2026-11-19T09:00:00' },
        { id: 3, lastMessageAt: '2026-11-15T09:00:00' },
        { id: 4, lastMessageAt: '2026-10-01T09:00:00' },
      ],
      now,
    );
    expect(groups.map((g) => g.label)).toEqual([
      'Today',
      'Yesterday',
      'Previous 7 days',
      'Earlier',
    ]);
  });
});
