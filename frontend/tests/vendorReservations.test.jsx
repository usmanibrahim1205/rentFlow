import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { page, signedInVendor, vendorEquipment } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { makeQuote, NO_ACTIONS, phase5Fields } from './rentalFixtures.js';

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

    const row = (await screen.findByRole('link', { name: 'RF-ABC234' })).closest('tr');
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

    const confirmed = await screen.findByRole('link', { name: 'RF-ABC234' });
    expect(confirmed.getAttribute('href')).toBe(`/vendor/reservations/${RID}`);
    expect(confirmed.className).toMatch(/bg-ink/);
    expect(screen.getByRole('link', { name: 'RF-PEND22' }).className).toMatch(/border-dashed/);
    // Starts one day into a 14-day range, lasts two days.
    expect(parseFloat(confirmed.style.left)).toBeCloseTo(100 / 14, 3);
    expect(parseFloat(confirmed.style.width)).toBeCloseTo(200 / 14, 3);
    expect(screen.getByText('In maintenance')).toBeTruthy();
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
