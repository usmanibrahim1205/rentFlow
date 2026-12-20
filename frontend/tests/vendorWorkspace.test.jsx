import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { financeView, makeQuote, NO_ACTIONS, phase5Fields } from './rentalFixtures.js';

/** Phase 9D: vendor sign-in, shell, dashboard, reservations, lifecycle and stock summary. */

beforeEach(() => resetCsrfToken());

const RID = 'r00000000000000000000001';
const URL_ = `/vendor/reservations/${RID}`;

function rental(overrides = {}, phase5 = {}) {
  const quote = makeQuote();
  return {
    id: RID,
    reference: 'RF-ABC234',
    status: 'pending_confirmation',
    storedStatus: 'pending_confirmation',
    customer: { id: 'c1', fullName: 'Casey Customer', email: 'casey@example.test' },
    startAt: '2099-01-01T05:00:00.000Z',
    endAt: '2099-01-02T07:00:00.000Z',
    holdExpiresAt: '2099-01-01T01:00:00.000Z',
    items: quote.lines.map((line) => ({
      ...line,
      equipment: { ...line.equipment, id: 'e00000000000000000000001' },
      units: [{ id: 'u1', assetCode: 'CAM-001' }],
    })),
    packages: [],
    pricing: quote.pricing,
    customerNotes: '',
    vendorNotes: '',
    statusReason: '',
    statusHistory: [],
    allowedActions: { ...NO_ACTIONS },
    ...phase5Fields(phase5),
    createdAt: '2098-12-01T00:00:00.000Z',
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

const dashboardBody = (counts = {}) => ({
  body: {
    counts: {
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
      ...counts,
    },
    queues: {
      overdue: [],
      attention: [],
      preparation: [],
      pickup: [],
      returns: [],
      inspection: [],
      settlement: [],
    },
  },
});

describe('vendor sign-in', () => {
  it('is a standalone workspace sign-in with a password toggle and no customer header', async () => {
    mockApi();
    renderApp('/vendor/login');
    expect(await screen.findByRole('heading', { level: 1, name: 'Staff sign in' })).toBeTruthy();
    expect(screen.getByText('Vendor workspace')).toBeTruthy();
    const password = screen.getByLabelText('Password');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(password.getAttribute('type')).toBe('text');
    expect(screen.queryByRole('link', { name: 'Ask RentFlow' })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Rental cart/ })).toBeNull();
  });
});

describe('vendor shell', () => {
  it('groups existing destinations in the sidebar and marks the current page', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/reservations': {
        body: { items: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } },
      },
    });
    renderApp('/vendor/reservations');
    const nav = await screen.findByRole('navigation', { name: 'Vendor portal' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual([
      'Overview',
      'Needs attention',
      'Reservations',
      'Payments',
      'Calendar',
      'Equipment',
      'Categories',
      'Packages',
      'Stock summary',
      'Messages',
      'Reviews',
      'Maintenance',
      'Support',
      'Flo for Business',
      'Analytics',
      'Automation',
      'Settings',
    ]);
    expect(
      within(nav).getByRole('link', { name: 'Reservations' }).getAttribute('aria-current'),
    ).toBe('page');
    for (const group of ['Operations', 'Inventory', 'Service', 'Insight', 'System']) {
      expect(within(nav).getByText(group)).toBeTruthy();
    }
    // Page context in the top bar; no customer header or footer.
    expect(screen.getByRole('banner').textContent).toMatch(/Operations\s*\/\s*Reservations/);
    expect(screen.queryByRole('contentinfo')).toBeNull();
  });

  it('opens the navigation drawer on small screens and closes it after navigating', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/dashboard': dashboardBody(),
      'GET /vendor/inventory/summary': {
        body: {
          categories: { active: 2, archived: 1 },
          equipment: { active: 3, archived: 0, activeWithoutAvailableUnits: 1 },
          units: { available: 5, maintenance: 1, retired: 0 },
        },
      },
      'GET /vendor/reservations/summary': {
        body: { pending: 1, upcomingConfirmed: 2, startingToday: 0 },
      },
    });
    const { router } = renderApp('/vendor');
    fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));
    const drawer = screen.getByRole('dialog', { name: 'Vendor portal' });
    fireEvent.click(
      within(within(drawer).getByRole('navigation', { name: 'Vendor navigation' })).getByRole(
        'link',
        { name: 'Stock summary' },
      ),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/vendor/overview'));
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: 'Vendor navigation' })).toBeNull(),
    );
    // Stock summary shows only counts the API reports.
    expect(await screen.findByRole('link', { name: /^Without available units 1\b/ })).toBeTruthy();
    expect(screen.getByText('Units retired')).toBeTruthy();
    expect(screen.queryByText(/in rental custody/i)).toBeNull();
  });

  it('keeps notifications, profile and sign-out in the account menu', async () => {
    mockApi({ ...signedInVendor, 'GET /vendor/dashboard': dashboardBody() });
    renderApp('/vendor');
    fireEvent.click(await screen.findByRole('button', { name: /Val Vendor/ }));
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'Profile',
      'Notifications',
      'Customer storefront',
      'Sign out',
    ]);
  });
});

describe('vendor dashboard', () => {
  it('lists only non-zero signals under "Requires attention"', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/dashboard': dashboardBody({ overdue: 2, missedPickups: 1 }),
    });
    renderApp('/vendor');
    await screen.findByTestId('attention-overdue');
    const section = screen.getByRole('heading', { name: 'Requires attention' }).closest('section');
    const rows = within(section).getAllByRole('link');
    // Phase R1: each alert says what happened (count + type) and what to do next.
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('2 overdue rental(s)'),
      expect.stringContaining('1 missed pickup(s)'),
    ]);
    expect(rows[0].textContent).toMatch(/Urgent/);
    expect(rows[1].textContent).toMatch(/Act soon/);
    expect(rows[0].getAttribute('href')).toBe('/vendor/reservations?queue=overdue&status=all');
    // The heading count totals every open alert.
    expect(section.querySelector('h2').parentElement.textContent).toMatch(/3 items/);
  });

  it('says so when nothing needs attention', async () => {
    mockApi({ ...signedInVendor, 'GET /vendor/dashboard': dashboardBody() });
    renderApp('/vendor');
    expect(await screen.findByText('Nothing needs attention right now.')).toBeTruthy();
  });
});

describe('vendor reservation detail', () => {
  it('rejects through a dialog that requires a reason and keeps server errors inside it', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      [`GET ${URL_}`]: {
        body: {
          reservation: rental({ allowedActions: { ...NO_ACTIONS, confirm: true, reject: true } }),
        },
      },
      [`POST ${URL_}/reject`]: {
        status: 409,
        body: {
          error: { code: 'INVALID_TRANSITION', message: 'This reservation already changed.' },
        },
      },
    });
    renderApp(URL_);
    expect(await screen.findByText(/Units are held until/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm reservation' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const dialog = screen.getByRole('dialog', { name: 'Reject RF-ABC234?' });
    const submit = within(dialog).getByRole('button', { name: 'Reject reservation' });
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Reason (shown to the customer)'), {
      target: { value: 'Unit booked offline' },
    });
    fireEvent.click(submit);
    expect(await within(dialog).findByText('This reservation already changed.')).toBeTruthy();
    expect(callsTo(fetchMock, `POST ${URL_}/reject`)).toHaveLength(1);
  });

  it('shows completion prerequisites and labels every ledger entry', async () => {
    mockApi({
      ...signedInVendor,
      [`GET ${URL_}`]: {
        body: {
          reservation: rental(
            {
              status: 'awaiting_inspection',
              allowedActions: { ...NO_ACTIONS, complete: true },
            },
            { allocations: [] },
          ),
        },
      },
      [`GET ${URL_}/finance`]: {
        body: financeView({
          summary: {
            currency: 'PKR',
            charges: 13200,
            paid: 10000,
            balance: 3200,
            expectedBalance: 3200,
            depositRequired: 40000,
            depositCollected: 40000,
            depositHeld: 40000,
            rentalChargePosted: true,
            totals: {},
          },
          entries: [
            { id: 'l1', type: 'rental_charge', amount: 13200, at: '2099-01-01T05:00:00.000Z' },
            {
              id: 'l2',
              type: 'deposit_collected',
              amount: 40000,
              method: 'cash',
              at: '2099-01-01T05:01:00.000Z',
            },
            {
              id: 'l3',
              type: 'rental_payment',
              amount: 10000,
              method: 'cash',
              at: '2099-01-01T05:02:00.000Z',
            },
          ],
        }),
      },
    });
    renderApp(URL_);
    fireEvent.click(await screen.findByRole('tab', { name: 'Charges & settlement' }));
    const checklist = await screen.findByRole('list', { name: 'Before completing' });
    expect(checklist.textContent).toMatch(/Deposit still held: Rs\s?40,000/);
    expect(checklist.textContent).toMatch(/Rs\s?3,200 unpaid/);
    expect(screen.getByText(/not the same as being paid/)).toBeTruthy();
    const ledger = screen.getByRole('table', { name: 'Ledger' });
    const kinds = within(ledger)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[1].textContent);
    expect(kinds).toEqual(['Charge', 'Deposit', 'Payment']);
    expect(screen.getByText('Refundable — never counted as revenue.')).toBeTruthy();
  });
});

describe('vendor reservations list', () => {
  it('keeps filters in the URL and renders a captioned table', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/reservations': {
        body: {
          items: [rental()],
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        },
      },
    });
    const { router } = renderApp('/vendor/reservations');
    expect(await screen.findByRole('table', { name: 'Reservations' })).toBeTruthy();
    expect(screen.getByText('1 reservation')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Work queue'), { target: { value: 'overdue' } });
    await waitFor(() => expect(router.state.location.searchStr).toBe('?status=all&queue=overdue'));
    expect(String(callsTo(fetchMock, 'GET /vendor/reservations').at(-1)[0])).toMatch(
      /queue=overdue/,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    await waitFor(() => expect(router.state.location.searchStr).toBe(''));
  });
});
