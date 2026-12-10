import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, jsonResponse, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

/** Phase R5: maintenance, support, settings and notifications in the vendor redesign. */

beforeEach(() => resetCsrfToken());

const pagination = (total) => ({ page: 1, limit: 20, total, totalPages: total ? 1 : 0 });
const query = (call) => Object.fromEntries(new URL(call[0]).searchParams);

describe('maintenance (R5)', () => {
  it('counts each status from the list totals, not from the visible page', async () => {
    const totals = { open: 3, in_progress: 2, completed: 9, active: 0 };
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/dashboard': { body: { counts: { highPriorityMaintenanceReviews: 1 } } },
    });
    // Answer each limit=1 request with its own status total; the list itself is empty.
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (url, init) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/vendor/maintenance')) {
        const status = u.searchParams.get('status') ?? 'active';
        const total = u.searchParams.get('limit') === '1' ? totals[status] : 0;
        return jsonResponse({ items: [], pagination: pagination(total) });
      }
      return base(url, init);
    });
    renderApp('/vendor/maintenance');
    await waitFor(() => expect(screen.getByTestId('kpi-open').textContent).toBe('3'), {
      timeout: 5000,
    });
    expect(screen.getByTestId('kpi-in-progress').textContent).toBe('2');
    expect(screen.getByTestId('kpi-completed').textContent).toBe('9');
    expect(screen.getByTestId('kpi-reviews').textContent).toBe('1');
    const limited = callsTo(fetchMock, 'GET /vendor/maintenance')
      .map(query)
      .filter((q) => q.limit === '1')
      .map((q) => q.status)
      .sort();
    expect(limited).toEqual(['completed', 'in_progress', 'open']);
    // The empty list explains itself instead of a bare table.
    expect(await screen.findByText('No maintenance records here')).toBeTruthy();
  });

  it('switches the list with the quick filter and keeps the URL as the source', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/maintenance': { body: { items: [], pagination: pagination(0) } },
    });
    const { router } = renderApp('/vendor/maintenance');
    const strip = await screen.findByRole(
      'group',
      { name: 'Quick status filter' },
      { timeout: 5000 },
    );
    fireEvent.click(within(strip).getByRole('button', { name: 'Completed' }));
    await waitFor(() => expect(router.state.location.searchStr).toContain('status=completed'));
    await waitFor(() =>
      expect(query(callsTo(fetchMock, 'GET /vendor/maintenance').at(-1))).toMatchObject({
        status: 'completed',
      }),
    );
    expect(
      within(strip).getByRole('button', { name: 'Completed' }).getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('shows repair progress from the recorded timestamps only', async () => {
    const record = {
      id: 'm1',
      unit: { id: 'u1', assetCode: 'CAM-001', status: 'maintenance', conditionGrade: 'fair' },
      equipment: { id: 'e1', name: 'Sony A7 IV' },
      source: { type: 'manual', reservation: null },
      fault: 'Shutter sticks',
      status: 'open',
      notes: [],
      estimatedCost: null,
      actualCost: null,
      openedAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      outcome: null,
      verification: null,
    };
    mockApi({
      ...signedInVendor,
      'GET /vendor/maintenance': { body: { items: [record], pagination: pagination(1) } },
    });
    renderApp('/vendor/maintenance');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Manage CAM-001' }, { timeout: 5000 }),
    );
    const drawer = screen.getByRole('dialog', { name: 'Maintenance · CAM-001' });
    const progress = within(drawer).getByRole('list', { name: 'Repair progress' });
    expect(within(progress).getByText(/Reported/).textContent).toMatch(/\(done\)/);
    expect(within(progress).getByText(/Work started/).textContent).toMatch(/\(not yet\)/);
    expect(within(drawer).getByRole('button', { name: 'Start work' })).toBeTruthy();
  });
});

describe('settings (R5)', () => {
  it('flags unsaved changes and discards them without saving', async () => {
    const settings = {
      version: 2,
      turnaroundMinutes: 60,
      lateFee: { graceMinutes: 30, hourlyFeePerUnit: 100 },
      history: [],
    };
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/settings/operations': { body: { settings } },
    });
    renderApp('/vendor/settings');
    const field = await screen.findByLabelText(/Turnaround buffer/, {}, { timeout: 5000 });
    const discard = screen.getByRole('button', { name: 'Discard changes' });
    expect(discard.disabled).toBe(true);
    fireEvent.change(field, { target: { value: '120' } });
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(discard);
    expect(field.value).toBe('60');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(callsTo(fetchMock, 'PUT /vendor/settings/operations')).toHaveLength(0);
  });
});

describe('support (R5)', () => {
  it('counts the queue per status from list totals and explains an empty queue', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/support/issues': { body: { items: [], pagination: pagination(0) } },
    });
    renderApp('/vendor/support');
    expect(await screen.findByText('Nothing waiting', {}, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => {
      const limited = callsTo(fetchMock, 'GET /vendor/support/issues')
        .map(query)
        .filter((q) => q.limit === '1')
        .map((q) => q.status)
        .sort();
      expect(limited).toEqual(['in_progress', 'open', 'resolved']);
    });
  });
});

describe('notifications (R5)', () => {
  it('marks unread notifications and lets staff mark one read', async () => {
    const item = {
      id: 'n1',
      title: 'New request RF-ABC234',
      message: 'Casey asked for 2 × Sony A7 IV.',
      link: '/vendor/reservations/r1',
      read: false,
      createdAt: new Date().toISOString(),
    };
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /notifications': { body: { items: [item], pagination: pagination(1) } },
      'GET /notifications/unread-count': { body: { unread: 1 } },
      'POST /notifications/n1/read': { body: { notification: { ...item, read: true } } },
    });
    renderApp('/vendor/notifications');
    expect(await screen.findByText('1 unread on this page', {}, { timeout: 5000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mark read: New request RF-ABC234' }));
    expect(await screen.findByText('All caught up')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /notifications/n1/read')).toHaveLength(1);
  });
});
