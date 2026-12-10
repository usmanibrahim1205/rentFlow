import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { callsTo, customerUser, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { customerReservation } from './rentalFixtures.js';

/**
 * Batch E — Flo on WhatsApp, website side: connecting the account (two-sided, masked
 * number), disconnecting, continuing a prepared rental request, and an extension link
 * that only fills in the date. Nothing here sends a WhatsApp message.
 */

beforeEach(() => {
  resetCsrfToken();
  sessionStorage.clear();
});

const verified = { ...customerUser, emailVerifiedAt: '2026-11-02T00:00:00Z' };
const asCustomer = { 'GET /auth/me': { body: { user: verified } } };
const status = (overrides = {}) => ({
  enabled: true,
  eligible: true,
  ineligibleReason: null,
  link: null,
  pending: null,
  ...overrides,
});
const section = async () =>
  within((await screen.findByRole('heading', { name: 'Flo on WhatsApp' })).closest('section'));

describe('WhatsApp account connection', () => {
  it('issues a one-time code, then confirms only after showing the masked number', async () => {
    let current = status();
    const fetchMock = mockApi({
      ...asCustomer,
      'GET /customer/whatsapp': () => ({ body: { whatsapp: current } }),
      'POST /customer/whatsapp/link': () => {
        current = status({
          pending: { id: 'ch1', status: 'issued', expiresAt: '2099-01-01T10:10:00Z', phone: null },
        });
        return {
          status: 201,
          body: {
            challenge: {
              id: 'ch1',
              code: 'ABCD-2345',
              message: 'LINK ABCD-2345',
              expiresAt: '2099-01-01T10:10:00Z',
            },
            whatsapp: current,
          },
        };
      },
      'POST /customer/whatsapp/link/ch1/confirm': () => {
        current = status({
          link: {
            status: 'active',
            phone: '•••• 4567',
            linkedAt: '2099-01-01T10:05:00Z',
            expiresAt: '2099-06-30T10:05:00Z',
          },
        });
        return { body: { whatsapp: current } };
      },
    });
    renderApp('/account');
    const s = await section();
    expect(await s.findByText('Not connected')).toBeTruthy();
    fireEvent.click(s.getByRole('button', { name: 'Connect WhatsApp' }));
    expect((await s.findByTestId('whatsapp-code')).textContent).toBe('LINK ABCD-2345');
    expect(callsTo(fetchMock, 'POST /customer/whatsapp/link/ch1/confirm')).toHaveLength(0);

    // The customer sends it from WhatsApp; the claim shows the masked number.
    current = status({
      pending: {
        id: 'ch1',
        status: 'claimed',
        expiresAt: '2099-01-01T10:20:00Z',
        phone: '•••• 4567',
      },
    });
    fireEvent.click(s.getByRole('button', { name: 'I have sent it' }));
    expect(await s.findByText(/Is •••• 4567 your WhatsApp number\?/)).toBeTruthy();
    fireEvent.click(s.getByRole('button', { name: 'Yes, connect it' }));
    expect(await s.findByText('Connected')).toBeTruthy();
    expect(s.getByText(/Connected to/).textContent).toContain('•••• 4567');
    expect(callsTo(fetchMock, 'POST /customer/whatsapp/link/ch1/confirm')).toHaveLength(1);
  });

  it('rejects a code used from an unknown number', async () => {
    let current = status({
      pending: {
        id: 'ch9',
        status: 'claimed',
        expiresAt: '2099-01-01T10:20:00Z',
        phone: '•••• 9999',
      },
    });
    const fetchMock = mockApi({
      ...asCustomer,
      'GET /customer/whatsapp': () => ({ body: { whatsapp: current } }),
      'POST /customer/whatsapp/link/ch9/reject': () => {
        current = status();
        return { body: { whatsapp: current } };
      },
    });
    renderApp('/account');
    const s = await section();
    fireEvent.click(await s.findByRole('button', { name: 'Not my number' }));
    expect(await s.findByText('The request was rejected.')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /customer/whatsapp/link/ch9/reject')).toHaveLength(1);
    expect(callsTo(fetchMock, 'POST /customer/whatsapp/link/ch9/confirm')).toHaveLength(0);
  });

  it('disconnects after confirmation', async () => {
    const linked = status({
      link: {
        status: 'active',
        phone: '•••• 4567',
        linkedAt: '2099-01-01T10:05:00Z',
        expiresAt: '2099-06-30T10:05:00Z',
      },
    });
    const fetchMock = mockApi({
      ...asCustomer,
      'GET /customer/whatsapp': { body: { whatsapp: linked } },
      'DELETE /customer/whatsapp/link': { body: { whatsapp: status() } },
    });
    renderApp('/account');
    const s = await section();
    fireEvent.click(await s.findByRole('button', { name: 'Disconnect WhatsApp' }));
    const dialog = await screen.findByRole('dialog', { name: 'Disconnect WhatsApp?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    expect(await s.findByText('WhatsApp was disconnected.')).toBeTruthy();
    expect(await s.findByText('Not connected')).toBeTruthy();
    expect(callsTo(fetchMock, 'DELETE /customer/whatsapp/link')).toHaveLength(1);
  });

  it('explains why an unconfirmed email cannot connect', async () => {
    mockApi({
      ...asCustomer,
      'GET /customer/whatsapp': {
        body: { whatsapp: status({ eligible: false, ineligibleReason: 'EMAIL_NOT_VERIFIED' }) },
      },
    });
    renderApp('/account');
    const s = await section();
    expect(await s.findByText(/Confirm your email address first/)).toBeTruthy();
    expect(s.queryByRole('button', { name: 'Connect WhatsApp' })).toBeNull();
  });
});

const PROPOSAL = {
  id: 'p1',
  status: 'proposed',
  confirmable: true,
  quoteVersion: 'a'.repeat(64),
  startAt: '2099-12-20T05:00:00.000Z',
  endAt: '2099-12-21T05:00:00.000Z',
  period: 'Sun 20 Dec 2099, 10:00 PKT → Mon 21 Dec 2099, 10:00 PKT',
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

describe('continuing a request prepared on WhatsApp', () => {
  it('opening the link changes nothing; only the Confirm button submits', async () => {
    const fetchMock = mockApi({
      ...asCustomer,
      'GET /customer/ai/proposals/p1': { body: { proposal: PROPOSAL } },
      'POST /customer/ai/proposals/p1/confirm': {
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
          },
          replayed: false,
        },
      },
    });
    renderApp('/account/requests/p1');
    expect(await screen.findByRole('heading', { name: 'Review your rental request' })).toBeTruthy();
    const card = await screen.findByRole('region', { name: 'Rental request summary' });
    expect(within(card).getByText(/Nothing is reserved until you confirm/)).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /customer/ai/proposals/p1/confirm')).toHaveLength(0);
    fireEvent.click(within(card).getByRole('button', { name: 'Confirm rental request' }));
    expect(await within(card).findByText(/not a confirmed booking yet/)).toBeTruthy();
    const [[, init]] = callsTo(fetchMock, 'POST /customer/ai/proposals/p1/confirm');
    expect(JSON.parse(init.body)).toEqual({ quoteVersion: PROPOSAL.quoteVersion });
  });

  it('shows the server’s answer for someone else’s request', async () => {
    mockApi({
      ...asCustomer,
      'GET /customer/ai/proposals/p2': {
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'Rental request not found' } },
      },
    });
    renderApp('/account/requests/p2');
    await screen.findByRole('heading', { name: 'Review your rental request' });
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Rental request summary' })).toBeNull(),
    );
    expect(screen.queryByRole('button', { name: 'Confirm rental request' })).toBeNull();
  });

  it('requires signing in (the link itself never authenticates)', async () => {
    const fetchMock = mockApi();
    const { router } = renderApp('/account/requests/p1');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(callsTo(fetchMock, 'GET /customer/ai/proposals/p1')).toHaveLength(0);
  });
});

describe('extension link from WhatsApp', () => {
  it('only fills in the suggested return time; nothing is requested', async () => {
    const reservation = customerReservation({
      status: 'active',
      canCancel: false,
      canExtend: true,
      lifecycle: {
        checkedOutAt: '2099-01-01T05:10:00.000Z',
        lines: [
          {
            equipment: { name: 'Sony A7 IV', slug: 'sony-a7-iv' },
            quantity: 1,
            withCustomer: 1,
            returned: 0,
            lastReturnedAt: null,
          },
        ],
      },
      extensions: [],
    });
    const fetchMock = mockApi({
      ...asCustomer,
      'GET /customer/reservations/RF-ABC234': { body: { reservation } },
      'GET /customer/reservations/RF-ABC234/charges': { status: 404, body: { error: {} } },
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
    });
    // 2099-01-03T10:00Z = 15:00 PKT.
    renderApp('/account/reservations/RF-ABC234?extendTo=2099-01-03T10%3A00%3A00.000Z');
    const field = await screen.findByLabelText('New return time (PKT)');
    expect(field.value).toBe('2099-01-03T15:00');
    expect(
      callsTo(fetchMock, 'POST /customer/reservations/RF-ABC234/extension-quote'),
    ).toHaveLength(0);
    expect(
      callsTo(fetchMock, 'POST /customer/reservations/RF-ABC234/extension-requests'),
    ).toHaveLength(0);
  });

  it('ignores an unusable suggestion (before the current return time)', async () => {
    const reservation = customerReservation({
      status: 'active',
      canCancel: false,
      canExtend: true,
      lifecycle: { checkedOutAt: '2099-01-01T05:10:00.000Z', lines: [] },
      extensions: [],
    });
    mockApi({
      ...asCustomer,
      'GET /customer/reservations/RF-ABC234': { body: { reservation } },
      'GET /customer/reservations/RF-ABC234/extension-requests': { body: { items: [] } },
      'GET /customer/reservations/RF-ABC234/documents': { body: { items: [] } },
    });
    renderApp('/account/reservations/RF-ABC234?extendTo=1999-01-01T00%3A00%3A00.000Z');
    const field = await screen.findByLabelText('New return time (PKT)');
    // Default: one day after the current return (2099-01-02T07:00Z → 2099-01-03 12:00 PKT).
    expect(field.value).toBe('2099-01-03T12:00');
  });
});
