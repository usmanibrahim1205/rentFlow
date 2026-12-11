import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import {
  attentionItems,
  businessToday,
  revenueBuckets,
  scheduleFor,
} from '../src/features/operations/dashboard/dashboardData.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

/** Phase R1: the redesigned vendor overview — KPIs, revenue, operations, schedule. */

beforeEach(() => resetCsrfToken());

const counts = (overrides = {}) => ({
  pending: 0,
  pickupsToday: 0,
  returnsDueToday: 0,
  overdue: 0,
  maintenance: 0,
  outstandingBalances: 0,
  preparation: 0,
  pickup: 0,
  returns: 0,
  inspection: 0,
  attention: 0,
  settlement: 0,
  ...overrides,
});
const emptyQueues = {
  overdue: [],
  attention: [],
  preparation: [],
  pickup: [],
  returns: [],
  inspection: [],
  settlement: [],
};

const trend = (values) =>
  values.map((v, i) => ({
    date: `2026-12-0${i + 1}`,
    chargesAssessed: v,
    cashCollected: 0,
    depositsCollected: 0,
  }));

const analytics = ({ net = 0, percent = null, days = 6, values = [0, 0], util = null } = {}) => ({
  period: { from: '2026-12-01', to: '2026-12-06', days, previous: {} },
  kpis: {
    netChargesAssessed: { value: net, comparison: percent === null ? null : { percent } },
    utilizationPercent: { value: util, comparison: null },
  },
  financial: { trend: trend(values) },
  utilization: {
    total: {
      utilizationPercent: util,
      checkedOutHours: 120,
      availableServiceHours: 400,
      units: 10,
    },
  },
});

const isoToday = (hour) => {
  const today = businessToday();
  return new Date(`${today}T${String(hour).padStart(2, '0')}:00:00+05:00`).toISOString();
};

const reservation = (overrides) => ({
  id: 'r1',
  reference: 'RF-AAA111',
  status: 'confirmed',
  customer: { fullName: 'Hassan Ali' },
  items: [{ quantity: 1, equipment: { name: 'Event Furniture Package' } }],
  startAt: isoToday(10),
  endAt: '2099-01-01T00:00:00.000Z',
  ...overrides,
});

describe('overview helpers', () => {
  it('builds today’s schedule with the same rules as the dashboard counts', () => {
    const today = businessToday();
    const entries = scheduleFor(
      [
        reservation({ id: 'a', startAt: isoToday(14) }),
        reservation({
          id: 'b',
          status: 'active',
          startAt: '2026-01-01T00:00:00Z',
          endAt: isoToday(9),
        }),
        // Starts today but still awaiting confirmation: not a pickup yet.
        reservation({ id: 'c', status: 'pending_confirmation' }),
        // Ends today but already returned: not a return due.
        reservation({ id: 'd', status: 'awaiting_inspection', endAt: isoToday(11) }),
      ],
      today,
    );
    expect(entries.map((e) => `${e.reservation.id}:${e.kind}`)).toEqual(['b:return', 'a:pickup']);
  });

  it('draws short periods by day and long ones by week, newest last', () => {
    expect(revenueBuckets(trend([100, 200, 300])).map((b) => b.value)).toEqual([100, 200, 300]);
    const long = Array.from({ length: 40 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10),
      chargesAssessed: 10,
    }));
    const weeks = revenueBuckets(long);
    expect(weeks).toHaveLength(6);
    expect(weeks.at(-1).value).toBe(70);
    expect(weeks[0].value).toBe(50); // the oldest, partial week
  });

  it('grades alerts by real urgency rather than marking everything red', () => {
    const items = attentionItems(counts({ overdue: 1, attention: 2, openSupportIssues: 1 }));
    expect(items.map((i) => [i.key, i.severity])).toEqual([
      ['overdue', 'danger'],
      ['attention', 'warning'],
      ['openSupportIssues', 'info'],
    ]);
  });
});

describe('vendor overview page', () => {
  it('shows KPIs, operations and the schedule from the real endpoints', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/dashboard': {
        body: {
          counts: counts({ pending: 4, returns: 7, returnsDueToday: 1, pickupsToday: 1 }),
          queues: emptyQueues,
        },
      },
      'GET /vendor/analytics/overview': {
        body: analytics({ net: 248500, percent: 12.8, values: [1000, 3000, 2000], util: 76 }),
      },
      'GET /vendor/reservations': {
        body: {
          items: [
            reservation({}),
            reservation({
              id: 'r2',
              reference: 'RF-BBB222',
              status: 'active',
              customer: { fullName: 'Sara Ahmed' },
              items: [{ quantity: 2, equipment: { name: 'Sound System' } }],
              startAt: '2026-01-01T00:00:00Z',
              endAt: isoToday(14),
            }),
          ],
          pagination: { page: 1, limit: 100, total: 2, totalPages: 1 },
        },
      },
    });
    renderApp('/vendor');

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: /^Good (morning|afternoon|evening), Val$/,
      }),
    ).toBeTruthy();
    expect((await screen.findByTestId('kpi-revenue')).textContent).toMatch(/248,500/);
    expect(screen.getByText('vs previous 6 days')).toBeTruthy();
    expect(screen.getByTestId('kpi-utilization').textContent).toBe('76%');
    expect(screen.getByRole('link', { name: /^Active rentals 7\b/ }).getAttribute('href')).toBe(
      '/vendor/reservations?queue=returns&status=all',
    );
    expect(screen.getByRole('link', { name: /^Awaiting confirmation 4\b/ })).toBeTruthy();
    // The primary action only exists because there are requests to review.
    expect(screen.getByRole('link', { name: /Review 4 requests/ }).getAttribute('href')).toBe(
      '/vendor/reservations?status=pending_confirmation',
    );

    const schedule = screen.getByRole('heading', { name: 'Today’s schedule' }).closest('section');
    await waitFor(() => expect(within(schedule).getAllByRole('link')).toHaveLength(3));
    const rows = within(schedule).getAllByRole('listitem');
    expect(rows[0].textContent).toMatch(/10:00 AM.*Pickup.*Event Furniture Package.*Hassan Ali/);
    expect(rows[1].textContent).toMatch(/2:00 PM.*Return.*2 × Sound System.*Sara Ahmed/);

    // The period selector drives the analytics request.
    const [url] = callsTo(fetchMock, 'GET /vendor/analytics/overview')[0];
    expect(new URL(url).searchParams.get('preset')).toBe('30d');
    const [listUrl] = callsTo(fetchMock, 'GET /vendor/reservations')[0];
    expect(new URL(listUrl).searchParams.get('from')).toBe(businessToday());
  });

  it('keeps the operational figures when analytics fails, and explains empty states', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/dashboard': { body: { counts: counts(), queues: emptyQueues } },
      'GET /vendor/analytics/overview': {
        status: 500,
        body: { error: { code: 'INTERNAL', message: 'Analytics is down.' } },
      },
      'GET /vendor/reservations': {
        body: { items: [], pagination: { page: 1, limit: 100, total: 0, totalPages: 0 } },
      },
    });
    renderApp('/vendor');
    expect(await screen.findByText('Could not load revenue figures.')).toBeTruthy();
    expect(screen.getByTestId('kpi-revenue').textContent).toBe('—');
    expect(screen.getByRole('link', { name: /^Pickups today .* 0$/ })).toBeTruthy();
    expect(await screen.findByText('No pickups or returns scheduled today.')).toBeTruthy();
    expect(screen.getByText('Nothing needs attention right now.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open calendar/ })).toBeTruthy();
  });
});
