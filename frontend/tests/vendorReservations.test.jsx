import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { page, signedInVendor, vendorEquipment } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { allocation, financeView, makeQuote, NO_ACTIONS, phase5Fields } from './rentalFixtures.js';

beforeEach(() => resetCsrfToken());

const bodyOf = (call) => JSON.parse(call[1].body);
const queryOf = (call) => Object.fromEntries(new URL(call[0]).searchParams);
const RID = 'r00000000000000000000001';

function vendorReservation(overrides = {}) {
  const quote = makeQuote();
  return {
    id: RID,
    reference: 'RF-ABC234',
    status: 'pending_confirmation',
    storedStatus: 'pending_confirmation',
    customer: { id: 'c1', fullName: 'Casey Customer', email: 'casey@example.test' },
    startAt: '2099-01-01T05:00:00.000Z',
    endAt: '2099-01-02T07:00:00.000Z',
    holdExpiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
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
    customerNotes: 'Early pickup please',
    vendorNotes: '',
    statusReason: '',
    statusHistory: [
      {
        from: null,
        to: 'pending_confirmation',
        at: new Date().toISOString(),
        actorType: 'customer',
        actor: 'c1',
        reason: '',
      },
    ],
    allowedActions: { ...NO_ACTIONS, confirm: true, reject: true, cancel: true },
    ...phase5Fields(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('vendor reservation list', () => {
  it('lists reservations and filters on the server', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/reservations': {
        body: page([vendorReservation()], { total: 30, totalPages: 2 }),
      },
    });
    renderApp('/vendor/reservations');

    const row = (await screen.findByRole('link', { name: /^RF-ABC234\b/ })).closest('tr');
    expect(within(row).getByText('Casey Customer')).toBeTruthy();
    expect(within(row).getByText('Awaiting confirmation')).toBeTruthy();
    expect(within(row).getByText(/53,200/)).toBeTruthy();

    const last = () => queryOf(callsTo(fetchMock, 'GET /vendor/reservations').at(-1));
    expect(last()).toMatchObject({ status: 'open', sort: 'start', page: '1' });

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'confirmed' } });
    await waitFor(() => expect(last().status).toBe('confirmed'));
    fireEvent.change(screen.getByLabelText('Search reservations'), { target: { value: 'casey' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(last()).toMatchObject({ status: 'confirmed', search: 'casey' }));
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2099-01-01' } });
    await waitFor(() => expect(last().from).toBe('2099-01-01'));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(last().page).toBe('2'));
  });
});

describe('vendor reservation detail', () => {
  it('shows customer, units, pricing and history, and confirms', async () => {
    let current = vendorReservation();
    const fetchMock = mockApi({
      ...signedInVendor,
      [`GET /vendor/reservations/${RID}`]: () => ({ body: { reservation: current } }),
      [`POST /vendor/reservations/${RID}/confirm`]: () => {
        current = vendorReservation({
          status: 'confirmed',
          holdExpiresAt: null,
          allowedActions: { confirm: false, reject: false, cancel: true },
          statusHistory: [
            ...current.statusHistory,
            {
              from: 'pending_confirmation',
              to: 'confirmed',
              at: new Date().toISOString(),
              actorType: 'vendor',
              actor: 'v1',
              reason: '',
            },
          ],
        });
        return { body: { reservation: current } };
      },
    });
    renderApp(`/vendor/reservations/${RID}`);

    expect(await screen.findByText('casey@example.test')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'CAM-001' }).getAttribute('href')).toBe(
      '/vendor/units/u1',
    );
    expect(screen.getByText(/Early pickup please/)).toBeTruthy();
    expect(screen.getByTestId('total-payable').textContent).toMatch(/53,200/);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm reservation' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Confirm reservation' })).toBeNull(),
    );
    // Status badge + new history entry.
    expect(screen.getAllByText('Confirmed')).toHaveLength(2);
    expect(screen.getByText(/Rental team/)).toBeTruthy();
    expect(callsTo(fetchMock, `POST /vendor/reservations/${RID}/confirm`)).toHaveLength(1);
  });

  it('requires a reason to reject', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      [`GET /vendor/reservations/${RID}`]: { body: { reservation: vendorReservation() } },
      [`POST /vendor/reservations/${RID}/reject`]: {
        body: {
          reservation: vendorReservation({
            status: 'rejected',
            statusReason: 'Fully booked offline',
            allowedActions: { confirm: false, reject: false, cancel: false },
          }),
        },
      },
    });
    renderApp(`/vendor/reservations/${RID}`);

    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    const submit = screen.getByRole('button', { name: 'Reject reservation' });
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason (shown to the customer)'), {
      target: { value: 'Fully booked offline' },
    });
    fireEvent.click(submit);

    expect(await screen.findByText('Rejected', { selector: 'span' })).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, `POST /vendor/reservations/${RID}/reject`)[0])).toEqual({
      reason: 'Fully booked offline',
    });
  });

  it('shows a clear error when the hold has expired', async () => {
    mockApi({
      ...signedInVendor,
      [`GET /vendor/reservations/${RID}`]: { body: { reservation: vendorReservation() } },
      [`POST /vendor/reservations/${RID}/confirm`]: {
        status: 409,
        body: { error: { code: 'HOLD_EXPIRED', message: 'This reservation hold has expired' } },
      },
    });
    renderApp(`/vendor/reservations/${RID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm reservation' }));
    expect(await screen.findByText('This reservation hold has expired')).toBeTruthy();
  });
});

describe('vendor calendar', () => {
  it('draws pending and confirmed bookings per unit', async () => {
    const equipment = vendorEquipment();
    mockApi({
      ...signedInVendor,
      'GET /vendor/equipment': { body: page([equipment]) },
      'GET /vendor/calendar': {
        body: {
          equipment: { id: equipment.id, name: equipment.name, slug: equipment.slug },
          timeZone: 'Asia/Karachi',
          rangeStart: '2099-01-01T00:00:00.000Z',
          rangeEnd: '2099-01-15T00:00:00.000Z',
          units: [
            {
              id: 'u1',
              assetCode: 'CAM-001',
              status: 'available',
              bookings: [
                {
                  reservationId: RID,
                  reference: 'RF-ABC234',
                  status: 'confirmed',
                  customerName: 'Casey',
                  startAt: '2099-01-02T00:00:00.000Z',
                  endAt: '2099-01-04T00:00:00.000Z',
                  holdExpiresAt: null,
                },
                {
                  reservationId: 'r2',
                  reference: 'RF-PEND22',
                  status: 'pending_confirmation',
                  customerName: 'Pat',
                  startAt: '2099-01-05T00:00:00.000Z',
                  endAt: '2099-01-06T00:00:00.000Z',
                  holdExpiresAt: '2099-01-01T00:00:00.000Z',
                },
              ],
            },
            { id: 'u2', assetCode: 'CAM-002', status: 'maintenance', bookings: [] },
          ],
        },
      },
    });
    renderApp('/vendor/calendar?from=2099-01-01');

    const timeline = within(await screen.findByRole('region', { name: 'Unit timeline' }));
    const confirmed = timeline.getByRole('link', { name: /^RF-ABC234\b/ });
    expect(confirmed.getAttribute('href')).toBe(`/vendor/reservations/${RID}`);
    expect(confirmed.className).toMatch(/bg-ink/);
    expect(timeline.getByRole('link', { name: /^RF-PEND22\b/ }).className).toMatch(/border-dashed/);
    // Starts one day into a 14-day range, lasts two days.
    expect(parseFloat(confirmed.style.left)).toBeCloseTo(100 / 14, 3);
    expect(parseFloat(confirmed.style.width)).toBeCloseTo(200 / 14, 3);
    const agenda = within(screen.getByRole('list', { name: 'Unit booking agenda' }));
    expect(agenda.getByRole('link', { name: /^RF-ABC234\b/ }).getAttribute('href')).toBe(
      `/vendor/reservations/${RID}`,
    );
    expect(agenda.getByText('In maintenance')).toBeTruthy();
  });
});

describe('Phase R3 reservation list', () => {
  const counts = {
    pending: 3,
    pickupsToday: 0,
    returnsDueToday: 1,
    overdue: 2,
    maintenance: 0,
    outstandingBalances: 0,
    preparation: 0,
    pickup: 0,
    returns: 5,
    inspection: 0,
    attention: 0,
    settlement: 0,
  };

  it('shows whole-scope KPIs, quick status tabs, queue and reset', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/dashboard': { body: { now: new Date().toISOString(), counts, queues: {} } },
      // One row on the page, 186 in total: the KPI must use the total, not the page.
      'GET /vendor/reservations': {
        body: page([vendorReservation()], { total: 186, totalPages: 10 }),
      },
    });
    renderApp('/vendor/reservations');

    expect((await screen.findByTestId('kpi-total')).textContent).toBe('186');
    expect((await screen.findByTestId('kpi-active')).textContent).toBe('5');
    expect(screen.getByTestId('kpi-pending').textContent).toBe('3');
    expect(screen.getByTestId('kpi-overdue').textContent).toBe('2');
    const totalCall = callsTo(fetchMock, 'GET /vendor/reservations').find(
      (call) => queryOf(call).limit === '1',
    );
    expect(queryOf(totalCall)).toMatchObject({ status: 'all', limit: '1' });
    expect(screen.getByRole('link', { name: /Review 3 requests/ }).getAttribute('href')).toBe(
      '/vendor/reservations?payment=approval',
    );

    const last = () => queryOf(callsTo(fetchMock, 'GET /vendor/reservations').at(-1));
    const quick = screen.getByRole('group', { name: 'Quick status filter' });
    expect(within(quick).getByRole('button', { name: 'Open' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    const reset = screen.getByRole('button', { name: 'Reset filters' });
    expect(reset.disabled).toBe(true);

    fireEvent.click(within(quick).getByRole('button', { name: 'Overdue' }));
    await waitFor(() => expect(last().status).toBe('overdue'));
    // The full selector follows the strip, and still offers every status.
    expect(screen.getByLabelText('Status').value).toBe('overdue');
    expect(screen.getByLabelText('Status').querySelectorAll('option')).toHaveLength(14);

    fireEvent.change(screen.getByLabelText('Work queue'), { target: { value: 'inspection' } });
    await waitFor(() => expect(last()).toMatchObject({ queue: 'inspection', status: 'all' }));
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'newest' } });
    await waitFor(() => expect(last().sort).toBe('newest'));

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    await waitFor(() => expect(last()).toEqual({ status: 'open', sort: 'start', page: '1' }));
    expect(screen.getByText('186 reservations')).toBeTruthy();
  });
});

describe('Phase R3 reservation workspace', () => {
  const tab = (name) => screen.getByRole('tab', { name });

  it('switches tabs and keeps unsaved return input', async () => {
    const out = (id, code) =>
      allocation(id, code, {
        state: 'checked_out',
        checkedOutAt: '2099-01-01T05:00:00.000Z',
        outgoingCondition: { grade: 'good', notes: '', accessories: ['Battery'] },
      });
    mockApi({
      ...signedInVendor,
      [`GET /vendor/reservations/${RID}`]: {
        body: {
          reservation: vendorReservation({
            status: 'active',
            holdExpiresAt: null,
            allocations: [out('u1', 'CAM-001'), out('u2', 'CAM-002')],
            allowedActions: {
              ...NO_ACTIONS,
              recordReturn: true,
              extend: true,
              recordPayment: true,
            },
          }),
        },
      },
      [`GET /vendor/reservations/${RID}/finance`]: { body: financeView() },
    });
    renderApp(`/vendor/reservations/${RID}`);

    expect(await screen.findByRole('heading', { name: 'RF-ABC234', level: 1 })).toBeTruthy();
    expect(tab('Overview').getAttribute('aria-selected')).toBe('true');
    // Overview: units out and the shortcuts the server allows.
    expect(screen.getByText('0 of 2 units returned · 2 outstanding')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Record a return/ }));
    expect(tab('Rental operations').getAttribute('aria-selected')).toBe('true');

    const form = screen.getByRole('form', { name: 'Record return' });
    expect(within(form).getByText(/Accessories not listed are recorded as missing/)).toBeTruthy();
    const field = within(form).getByLabelText('Accessories returned with CAM-001');
    fireEvent.change(field, { target: { value: 'Battery, Strap' } });

    fireEvent.click(tab('Charges & settlement'));
    expect(await screen.findByRole('form', { name: 'Record payment or adjustment' })).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Record return' })).toBeNull(); // hidden, not gone
    fireEvent.click(tab('Rental operations'));
    expect(screen.getByLabelText('Accessories returned with CAM-001').value).toBe('Battery, Strap');
    expect(screen.getByRole('form', { name: 'Extend rental' })).toBeTruthy();

    // Keyboard: arrows move between tabs.
    fireEvent.keyDown(tab('Rental operations'), { key: 'ArrowRight' });
    expect(tab('Charges & settlement').getAttribute('aria-selected')).toBe('true');
  });

  it('offers no lifecycle action the server does not allow', async () => {
    mockApi({
      ...signedInVendor,
      [`GET /vendor/reservations/${RID}`]: {
        body: {
          reservation: vendorReservation({
            status: 'completed',
            holdExpiresAt: null,
            allocations: [
              allocation('u1', 'CAM-001', { state: 'inspected' }),
              allocation('u2', 'CAM-002', { state: 'inspected' }),
            ],
            allowedActions: { ...NO_ACTIONS },
          }),
        },
      },
      [`GET /vendor/reservations/${RID}/finance`]: { body: financeView() },
    });
    renderApp(`/vendor/reservations/${RID}`);

    expect(
      await screen.findByText('No operational step is waiting on this reservation.'),
    ).toBeTruthy();
    for (const name of [
      'Confirm reservation',
      'Reject',
      'Cancel',
      'Start preparation',
      'Mark ready for pickup',
    ]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    fireEvent.click(tab('Rental operations'));
    expect(screen.queryByRole('form', { name: 'Record return' })).toBeNull();
    expect(screen.queryByRole('form', { name: 'Checkout' })).toBeNull();
    expect(screen.queryByRole('form', { name: 'Extend rental' })).toBeNull();
    fireEvent.click(tab('Charges & settlement'));
    expect(await screen.findByTestId('finance-summary')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Record payment or adjustment' })).toBeNull();
  });

  it('marks overdue rentals, keeps estimates out of totals, and shows the full history', async () => {
    mockApi({
      ...signedInVendor,
      [`GET /vendor/reservations/${RID}`]: {
        body: {
          reservation: vendorReservation({
            status: 'overdue',
            holdExpiresAt: null,
            allocations: [
              allocation('u1', 'CAM-001', {
                state: 'checked_out',
                checkedOutAt: '2099-01-01T05:00:00.000Z',
              }),
            ],
            statusHistory: [
              {
                to: 'pending_confirmation',
                at: '2099-01-01T01:00:00.000Z',
                actorType: 'customer',
                reason: '',
              },
              { to: 'confirmed', at: '2099-01-01T02:00:00.000Z', actorType: 'vendor', reason: '' },
              { to: 'active', at: '2099-01-01T05:00:00.000Z', actorType: 'vendor', reason: '' },
              {
                to: 'overdue',
                at: '2099-01-02T07:00:00.000Z',
                actorType: 'system',
                reason: 'Not back',
              },
            ],
            allowedActions: { ...NO_ACTIONS, recordReturn: true, recordPayment: true },
          }),
        },
      },
      [`GET /vendor/reservations/${RID}/finance`]: {
        body: financeView({
          summary: {
            ...financeView().summary,
            charges: 53200,
            paid: 13200,
            balance: 40000,
            // Rent is already charged on an overdue rental, so nothing agreed is still pending.
            expectedBalance: 40000,
          },
          lateFees: {
            finalized: 0,
            estimated: 900,
            estimatedUnits: 1,
            overdueMinutes: 75,
            policy: null,
          },
        }),
      },
    });
    renderApp(`/vendor/reservations/${RID}`);

    expect(await screen.findByText(/Late fees are accruing/)).toBeTruthy();
    // The overview money card labels the estimate and keeps it apart from the balance.
    expect(await screen.findByText('Late fees (estimate)')).toBeTruthy();
    expect(screen.getByText('Outstanding balance').closest('div').textContent).toMatch(/40,000/);
    // Preview: the newest three; the Activity tab has all four with the current one marked.
    fireEvent.click(tab('Activity'));
    const history = screen.getByRole('region', { name: 'Status history' });
    expect(within(history).getAllByRole('listitem')).toHaveLength(4);
    expect(within(history).getAllByRole('listitem')[0].textContent).toMatch(/Overdue.*Current/);
    expect(within(history).getByText('“Not back”')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Internal notes' })).toBeTruthy();
  });

  it('prices an extension on the server before confirming it', async () => {
    const quote = {
      fromEndAt: '2099-01-02T07:00:00.000Z',
      toEndAt: '2099-01-03T07:00:00.000Z',
      additionalHours: 24,
      lines: [{ equipment: { name: 'Sony A7 IV' }, quantity: 1, unitCharge: 6500, charge: 6500 }],
      totalCharge: 6500,
      available: false,
      quoteVersion: 'b'.repeat(64),
    };
    const fetchMock = mockApi({
      ...signedInVendor,
      [`GET /vendor/reservations/${RID}`]: {
        body: {
          reservation: vendorReservation({
            status: 'active',
            holdExpiresAt: null,
            allowedActions: { ...NO_ACTIONS, extend: true },
          }),
        },
      },
      [`GET /vendor/reservations/${RID}/finance`]: { body: financeView() },
      [`POST /vendor/reservations/${RID}/extension-quote`]: { body: { quote } },
    });
    renderApp(`/vendor/reservations/${RID}?tab=operations`);

    const form = await screen.findByRole('form', { name: 'Extend rental' });
    fireEvent.click(within(form).getByRole('button', { name: 'Check price' }));
    const result = await screen.findByTestId('extension-quote');
    expect(within(result).getByText(/cannot be accommodated/)).toBeTruthy();
    expect(within(result).queryByRole('button', { name: 'Confirm extension' })).toBeNull();
    expect(callsTo(fetchMock, `POST /vendor/reservations/${RID}/extension-quote`)).toHaveLength(1);
  });

  it('keeps charges out of a pending request and shows the booking price', async () => {
    mockApi({
      ...signedInVendor,
      [`GET /vendor/reservations/${RID}`]: { body: { reservation: vendorReservation() } },
    });
    renderApp(`/vendor/reservations/${RID}?tab=charges`);
    expect(await screen.findByText('No charges recorded')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Original pricing' })).toBeTruthy();
    expect(screen.getByTestId('total-payable').textContent).toMatch(/53,200/);
  });
});

describe('Phase R3 calendar navigation', () => {
  it('moves a week at a time, returns to today, and marks today', async () => {
    const equipment = vendorEquipment();
    const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(
      new Date(),
    );
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/equipment': { body: page([equipment]) },
      'GET /vendor/calendar': () => ({
        body: {
          equipment: { id: equipment.id, name: equipment.name, slug: equipment.slug },
          timeZone: 'Asia/Karachi',
          rangeStart: '2099-01-01T00:00:00.000Z',
          rangeEnd: '2099-01-15T00:00:00.000Z',
          units: [{ id: 'u1', assetCode: 'CAM-001', status: 'available', bookings: [] }],
        },
      }),
    });
    renderApp('/vendor/calendar?from=2099-01-01');
    const lastFrom = () => queryOf(callsTo(fetchMock, 'GET /vendor/calendar').at(-1)).from;

    expect(await screen.findByText(/No bookings hold these units/)).toBeTruthy();
    expect(screen.getByTestId('calendar-range').textContent).toMatch(/1 Jan 2099.*14 Jan 2099/);
    expect(screen.getAllByRole('button', { name: 'Next week' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
    await waitFor(() => expect(lastFrom()).toBe('2099-01-08'));
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }));
    await waitFor(() => expect(lastFrom()).toBe('2099-01-01'));
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(lastFrom()).toBe(todayIso));
    await waitFor(() =>
      expect(document.querySelector('[aria-current="date"]')?.textContent).toMatch(/Today/),
    );
  });
});

describe('package management', () => {
  it('validates components and creates a package', async () => {
    const cameraItem = vendorEquipment();
    const lightItem = vendorEquipment({
      id: 'e00000000000000000000002',
      name: 'Godox SL60',
      slug: 'godox-sl60',
    });
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/packages': { body: { items: [] } },
      'GET /vendor/equipment': { body: page([cameraItem, lightItem]) },
      'POST /vendor/packages': (init) => ({
        status: 201,
        body: {
          package: {
            id: 'p1',
            ...JSON.parse(init.body),
            slug: 'kit',
            components: [],
            status: 'active',
            bookable: true,
          },
        },
      }),
    });
    renderApp('/vendor/packages');

    fireEvent.click(await screen.findByRole('button', { name: 'New package' }));
    await screen.findByLabelText('Item 1');
    fireEvent.change(screen.getByLabelText('Package name'), { target: { value: 'Interview Kit' } });
    fireEvent.change(screen.getByLabelText('Item 1'), { target: { value: cameraItem.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    fireEvent.change(screen.getByLabelText('Item 2'), { target: { value: cameraItem.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Create package' }));
    expect(await screen.findByText(/Already in this package/)).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /vendor/packages')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Item 2'), { target: { value: lightItem.id } });
    fireEvent.change(screen.getByLabelText('Quantity of item 2'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create package' }));
    expect(await screen.findByText('Package “Interview Kit” saved.')).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/packages')[0])).toEqual({
      name: 'Interview Kit',
      description: '',
      components: [
        { equipment: cameraItem.id, quantity: 1 },
        { equipment: lightItem.id, quantity: 2 },
      ],
    });
  });
});

describe('inventory changes blocked by reservations', () => {
  it('lists the reservations to resolve first', async () => {
    const equipment = vendorEquipment();
    mockApi({
      ...signedInVendor,
      [`GET /vendor/equipment/${equipment.id}`]: { body: { equipment } },
      [`GET /vendor/equipment/${equipment.id}/units`]: { body: { items: [] } },
      [`POST /vendor/equipment/${equipment.id}/archive`]: {
        status: 409,
        body: {
          error: {
            code: 'EQUIPMENT_HAS_RESERVATIONS',
            message:
              'Sony A7 IV has upcoming reservations. Cancel or complete them before archiving.',
            details: [
              {
                id: RID,
                reference: 'RF-ABC234',
                status: 'confirmed',
                startAt: '2099-01-01T05:00:00.000Z',
                endAt: '2099-01-02T05:00:00.000Z',
              },
            ],
          },
        },
      },
    });
    renderApp(`/vendor/inventory/${equipment.id}`);

    fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/has upcoming reservations/);
    expect(within(alert).getByRole('link', { name: 'RF-ABC234' }).getAttribute('href')).toBe(
      `/vendor/reservations/${RID}`,
    );
  });
});
