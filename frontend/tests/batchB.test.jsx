/**
 * Batch B UI: extension requests (customer + vendor), pickup / return codes,
 * vendor code verification feeding the existing checkout, rental timeline and
 * documents. Camera scanning is not exercised here (jsdom has no camera).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, customerUser, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import {
  allocation,
  customerReservation,
  financeView,
  makeQuote,
  NO_ACTIONS,
  phase5Fields,
} from './rentalFixtures.js';

beforeEach(() => resetCsrfToken());

const C = '/customer/reservations/RF-ABC234';
const RID = 'r00000000000000000000001';
const V = `/vendor/reservations/${RID}`;
const bodyOf = (call) => JSON.parse(call[1].body);
const signedInCustomer = { 'GET /auth/me': { body: { user: customerUser } } };
const TOKEN = `RFH1.${'a'.repeat(24)}.${'B'.repeat(43)}`;

const lifecycle = {
  checkedOutAt: '2099-01-01T05:10:00.000Z',
  lines: [
    {
      equipment: { name: 'Sony A7 IV', slug: 'sony-a7-iv' },
      quantity: 2,
      withCustomer: 2,
      returned: 0,
      lastReturnedAt: null,
    },
  ],
};
const quote = (overrides = {}) => ({
  fromEndAt: '2099-01-02T07:00:00.000Z',
  toEndAt: '2099-01-03T07:00:00.000Z',
  additionalHours: 24,
  lines: [{ equipment: { name: 'Sony A7 IV' }, quantity: 2, unitCharge: 6500, charge: 13000 }],
  totalCharge: 13000,
  lateFees: null,
  totalDue: 13000,
  depositAdjustment: 0,
  quoteVersion: 'q'.repeat(64),
  ...overrides,
});
const request = (overrides = {}) => ({
  id: 'x1',
  reference: 'RF-ABC234',
  status: 'pending',
  requestedEndAt: '2099-01-03T07:00:00.000Z',
  quote: quote(),
  revisedQuote: null,
  note: '',
  reason: '',
  canWithdraw: true,
  canAccept: false,
  createdAt: '2099-01-01T09:00:00.000Z',
  decidedAt: null,
  appliedAt: null,
  history: [{ status: 'pending', at: '2099-01-01T09:00:00.000Z', by: 'customer', note: '' }],
  ...overrides,
});
const emptyCharges = {
  summary: {
    currency: 'PKR',
    charges: {
      rental: 13200,
      extensions: 0,
      lateFees: 0,
      damage: 0,
      missingAccessories: 0,
      adjustments: 0,
      total: 13200,
    },
    paid: 13200,
    paidFromDeposit: 0,
    refunded: 0,
    balance: 0,
    expectedBalance: 0,
    deposit: { required: 40000, collected: 40000, deducted: 0, refunded: 0, held: 40000 },
  },
  lateFees: {
    finalized: 0,
    estimated: 0,
    estimatedUnits: 0,
    overdueMinutes: 0,
    policy: { graceMinutes: 30, hourlyFeePerUnit: 100 },
  },
  entries: [],
};

function customerRoutes(mine, extra = {}) {
  return {
    ...signedInCustomer,
    [`GET ${C}`]: { body: { reservation: mine } },
    [`GET ${C}/charges`]: { body: emptyCharges },
    [`GET ${C}/extension-requests`]: { body: { items: [] } },
    [`GET ${C}/handover-credentials`]: { body: { purpose: null, active: null } },
    [`GET ${C}/documents`]: { body: { items: [] } },
    [`GET ${C}/timeline`]: {
      body: {
        timeline: { reference: 'RF-ABC234', historyIncomplete: false, events: [], upcoming: [] },
      },
    },
    ...extra,
  };
}

const active = (overrides = {}) =>
  customerReservation({
    status: 'active',
    canCancel: false,
    canExtend: true,
    lifecycle,
    extensions: [],
    completion: null,
    ...overrides,
  });

describe('customer extension requests', () => {
  it('accepts revised terms with the revised quote version', async () => {
    const revised = quote({ totalCharge: 15000, totalDue: 15000, quoteVersion: 'r'.repeat(64) });
    const fetchMock = mockApi(
      customerRoutes(active(), {
        [`GET ${C}/extension-requests`]: {
          body: {
            items: [
              request({
                status: 'awaiting_customer',
                revisedQuote: revised,
                canAccept: true,
              }),
            ],
          },
        },
        [`POST ${C}/extension-requests/x1/accept`]: {
          body: {
            outcome: 'applied',
            request: request({ status: 'approved', canWithdraw: false }),
            reservation: active({ endAt: '2099-01-03T07:00:00.000Z' }),
          },
        },
      }),
    );
    renderApp('/account/reservations/RF-ABC234');
    const card = await screen.findByTestId('extension-request');
    expect(within(card).getByText('New terms — your answer needed')).toBeTruthy();
    expect(within(card).getByText(/not extended until you accept/)).toBeTruthy();
    expect(within(card).getByText(/Additional charge: Rs\s?15,000/)).toBeTruthy();
    // No new request can be started while one is open.
    expect(screen.queryByRole('button', { name: 'Check price' })).toBeNull();

    fireEvent.click(within(card).getByRole('button', { name: 'Accept new terms' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Accept and extend/ }));
    await waitFor(() =>
      expect(callsTo(fetchMock, `POST ${C}/extension-requests/x1/accept`)).toHaveLength(1),
    );
    expect(bodyOf(callsTo(fetchMock, `POST ${C}/extension-requests/x1/accept`)[0])).toEqual({
      quoteVersion: 'r'.repeat(64),
    });
  });

  it('withdraws a pending request after confirmation and shows a rejection reason', async () => {
    const fetchMock = mockApi(
      customerRoutes(active(), {
        [`GET ${C}/extension-requests`]: {
          body: {
            items: [
              request(),
              request({
                id: 'x0',
                status: 'rejected',
                reason: 'Booked that evening',
                canWithdraw: false,
              }),
            ],
          },
        },
        [`POST ${C}/extension-requests/x1/withdraw`]: {
          body: { request: request({ status: 'withdrawn' }) },
        },
      }),
    );
    renderApp('/account/reservations/RF-ABC234');
    expect(await screen.findByText('Reason: Booked that evening')).toBeTruthy();
    const [pending] = await screen.findAllByTestId('extension-request');
    fireEvent.click(within(pending).getByRole('button', { name: 'Withdraw request' }));
    // Nothing is sent until the customer confirms.
    expect(callsTo(fetchMock, `POST ${C}/extension-requests/x1/withdraw`)).toHaveLength(0);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, `POST ${C}/extension-requests/x1/withdraw`)).toHaveLength(1),
    );
  });
});

describe('customer pickup / return code', () => {
  it('shows a QR code and manual code with an expiry, and replaces it on request', async () => {
    let issued = 0;
    const fetchMock = mockApi(
      customerRoutes(active({ status: 'ready_for_pickup', canExtend: false, lifecycle: null }), {
        [`GET ${C}/handover-credentials`]: { body: { purpose: 'pickup', active: null } },
        [`POST ${C}/handover-credentials`]: () => {
          issued += 1;
          return {
            status: 201,
            body: {
              credential: {
                purpose: 'pickup',
                reference: 'RF-ABC234',
                expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
                token: TOKEN,
                code: issued === 1 ? 'ABCD-EFGH' : 'JKMN-PQRS',
                handover: { kind: 'pickup', from: '2099-01-01T05:00:00.000Z' },
              },
            },
          };
        },
      }),
    );
    renderApp('/account/reservations/RF-ABC234');
    fireEvent.click(await screen.findByRole('button', { name: 'Show pickup code' }));
    expect((await screen.findByTestId('handover-code')).textContent).toBe('ABCD-EFGH');
    const img = await screen.findByTestId('handover-qr');
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    // The QR is rendered locally; the token is not sent anywhere else.
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes(TOKEN))).toBe(true);
    expect(screen.getByRole('timer').textContent).toMatch(/Expires in 1[45]:\d\d/);

    fireEvent.click(screen.getByRole('button', { name: 'New code' }));
    await waitFor(() => expect(screen.getByTestId('handover-code').textContent).toBe('JKMN-PQRS'));
    expect(callsTo(fetchMock, `POST ${C}/handover-credentials`)).toHaveLength(2);
  });

  it('shows no code before the rental is ready for pickup', async () => {
    const fetchMock = mockApi(
      customerRoutes(customerReservation({ status: 'confirmed', canCancel: true, extensions: [] })),
    );
    renderApp('/account/reservations/RF-ABC234');
    expect(await screen.findByRole('heading', { name: 'Rental activity' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /pickup code/i })).toBeNull();
    expect(callsTo(fetchMock, `GET ${C}/handover-credentials`)).toHaveLength(0);
  });
});

describe('customer timeline and documents', () => {
  it('lists recorded events apart from upcoming steps and links document PDFs', async () => {
    mockApi(
      customerRoutes(active(), {
        [`GET ${C}/timeline`]: {
          body: {
            timeline: {
              reference: 'RF-ABC234',
              historyIncomplete: true,
              events: [
                {
                  id: 'checkout:pickup',
                  kind: 'picked_up',
                  at: '2099-01-01T05:10:00.000Z',
                  title: 'Equipment collected',
                  detail: '2 items · verified with QR code',
                  recorded: true,
                },
              ],
              upcoming: [
                {
                  kind: 'return_due',
                  title: 'Return due',
                  at: '2099-01-02T07:00:00.000Z',
                  detail: '',
                  scheduled: true,
                  recorded: false,
                },
              ],
            },
          },
        },
        [`GET ${C}/documents`]: {
          body: {
            items: [
              {
                number: 'INV-2099-000001',
                type: 'invoice',
                title: 'Invoice',
                issuedAt: '2099-01-01T05:10:00.000Z',
                total: 13200,
                currency: 'PKR',
              },
            ],
          },
        },
      }),
    );
    renderApp('/account/reservations/RF-ABC234');
    const events = await screen.findByTestId('timeline-events');
    expect(within(events).getByText('Equipment collected')).toBeTruthy();
    expect(within(events).getByText('2 items · verified with QR code')).toBeTruthy();
    const upcoming = screen.getByTestId('timeline-upcoming');
    expect(within(upcoming).getByText('Return due')).toBeTruthy();
    expect(within(upcoming).getByText(/^Scheduled /)).toBeTruthy();
    expect(within(events).queryByText('Return due')).toBeNull();
    expect(screen.getByText(/recorded before detailed history was kept/)).toBeTruthy();

    const link = await screen.findByRole('link', {
      name: 'PDF — download Invoice INV-2099-000001',
    });
    expect(link.getAttribute('href')).toMatch(
      /\/api\/v1\/customer\/reservations\/RF-ABC234\/documents\/INV-2099-000001\/pdf$/,
    );
    expect(screen.getByText(/not tax invoices/)).toBeTruthy();
  });
});

// ---- vendor --------------------------------------------------------------------------------

function vendorRental(overrides = {}, phase5 = {}) {
  const q = makeQuote();
  return {
    id: RID,
    reference: 'RF-ABC234',
    status: 'ready_for_pickup',
    storedStatus: 'ready_for_pickup',
    customer: { id: 'c1', fullName: 'Casey Customer', email: 'casey@example.test' },
    startAt: '2099-01-01T05:00:00.000Z',
    endAt: '2099-01-02T07:00:00.000Z',
    holdExpiresAt: null,
    items: q.lines.map((line) => ({
      ...line,
      equipment: { ...line.equipment, id: 'e00000000000000000000001' },
      units: [
        { id: 'u1', assetCode: 'CAM-001' },
        { id: 'u2', assetCode: 'CAM-002' },
      ],
    })),
    packages: [],
    pricing: q.pricing,
    customerNotes: '',
    vendorNotes: '',
    statusReason: '',
    statusHistory: [],
    allowedActions: { ...NO_ACTIONS },
    ...phase5Fields(phase5),
    createdAt: '2098-12-01T00:00:00.000Z',
    updatedAt: '2099-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const vendorRoutes = (current, extra = {}) => ({
  ...signedInVendor,
  [`GET ${V}`]: { body: { reservation: current } },
  [`GET ${V}/finance`]: { body: { ...financeView() } },
  [`GET ${V}/extension-requests`]: { body: { items: [] } },
  [`GET ${V}/documents`]: { body: { items: [] } },
  [`GET ${V}/timeline`]: {
    body: { timeline: { reference: 'RF-ABC234', events: [], upcoming: [] } },
  },
  // Phase 4: checkout is prefilled from preparation and the live ledger.
  [`GET ${V}/checkout-draft`]: {
    body: {
      draft: {
        reference: current.reference,
        status: current.status,
        units: current.allocations.map((a) => ({
          unit: a.unit.id,
          assetCode: a.unit.assetCode,
          equipmentName: 'Camera',
          state: a.state,
          conditionGrade: 'good',
          conditionNotes: '',
          accessories: a.accessoriesVerified ?? [],
        })),
        money: { rentalCharge: 0, rentalDue: 0, depositRequired: 0, depositDue: 0 },
        onlinePayments: [],
        requirements: {},
        unmetRequirements: [],
        blockers: [],
        acknowledgement: null,
        snapshotHash: 'h1',
      },
    },
  },
  ...extra,
});

const openTab = async (name) => fireEvent.click(await screen.findByRole('tab', { name }));

describe('vendor handover verification', () => {
  const ready = () =>
    vendorRental(
      { allowedActions: { ...NO_ACTIONS, checkout: true, recordPayment: true } },
      {
        allocations: [
          allocation('u1', 'CAM-001', { state: 'prepared' }),
          allocation('u2', 'CAM-002', { state: 'prepared' }),
        ],
      },
    );

  it('checks a manual code, shows the details, and sends it with the checkout', async () => {
    const current = ready();
    const fetchMock = mockApi(
      vendorRoutes(current, {
        'POST /vendor/handover/verify': {
          body: {
            purpose: 'pickup',
            method: 'code',
            expiresAt: '2099-01-01T05:20:00.000Z',
            problems: [],
            reservation: current,
          },
        },
        [`POST ${V}/checkout`]: {
          body: { reservation: { ...current, status: 'active' } },
        },
      }),
    );
    renderApp(V);
    await openTab('Rental operations');
    fireEvent.click(await screen.findByRole('button', { name: 'Enter code' }));
    fireEvent.change(screen.getByLabelText('Manual code for RF-ABC234'), {
      target: { value: 'abcd-efgh' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check code' }));
    await waitFor(() => expect(callsTo(fetchMock, 'POST /vendor/handover/verify')).toHaveLength(1));
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/handover/verify')[0])).toEqual({
      reference: 'RF-ABC234',
      code: 'ABCD-EFGH',
    });
    // Verification alone does nothing: the staff member continues explicitly.
    expect(callsTo(fetchMock, `POST ${V}/checkout`)).toHaveLength(0);
    fireEvent.click(await screen.findByRole('button', { name: /Details match/ }));
    expect(await screen.findByText('Customer pickup code verified')).toBeTruthy();

    const form = await screen.findByRole('form', { name: 'Checkout' });
    fireEvent.click(within(form).getByRole('checkbox'));
    fireEvent.click(within(form).getByRole('button', { name: 'Complete checkout' }));
    await waitFor(() => expect(callsTo(fetchMock, `POST ${V}/checkout`)).toHaveLength(1));
    expect(bodyOf(callsTo(fetchMock, `POST ${V}/checkout`)[0]).handover).toEqual({
      code: 'ABCD-EFGH',
    });
  });

  it('refuses to continue with a code for another rental or the wrong step', async () => {
    const current = ready();
    mockApi(
      vendorRoutes(current, {
        'POST /vendor/handover/verify': {
          body: {
            purpose: 'pickup',
            method: 'code',
            expiresAt: '2099-01-01T05:20:00.000Z',
            problems: [],
            reservation: { ...current, id: 'other', reference: 'RF-OTHER1' },
          },
        },
      }),
    );
    renderApp(V);
    await openTab('Rental operations');
    fireEvent.click(await screen.findByRole('button', { name: 'Enter code' }));
    fireEvent.change(screen.getByLabelText('Manual code for RF-ABC234'), {
      target: { value: 'ABCD-EFGH' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check code' }));
    expect(await screen.findByText('This code belongs to another rental')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Details match/ })).toBeNull();
  });

  it('shows the server error for a used or expired code', async () => {
    mockApi(
      vendorRoutes(ready(), {
        'POST /vendor/handover/verify': {
          status: 409,
          body: { error: { code: 'CREDENTIAL_USED', message: 'This code was already used.' } },
        },
      }),
    );
    renderApp(V);
    await openTab('Rental operations');
    fireEvent.click(await screen.findByRole('button', { name: 'Enter code' }));
    fireEvent.change(screen.getByLabelText('Manual code for RF-ABC234'), {
      target: { value: 'ABCD-EFGH' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check code' }));
    expect(await screen.findByText('This code was already used.')).toBeTruthy();
  });
});

describe('vendor extension requests', () => {
  const out = () =>
    vendorRental(
      {
        status: 'active',
        checkout: { at: '2099-01-01T05:10:00.000Z' },
        allowedActions: { ...NO_ACTIONS, recordReturn: true, extend: true },
      },
      {
        allocations: [
          allocation('u1', 'CAM-001', {
            state: 'checked_out',
            checkedOutAt: '2099-01-01T05:10:00.000Z',
          }),
        ],
      },
    );

  it('reviews a request, shows conflicts, and rejects it with a reason', async () => {
    const current = out();
    const pending = { ...request(), reservation: { id: RID, reference: 'RF-ABC234' } };
    const fetchMock = mockApi(
      vendorRoutes(current, {
        [`GET ${V}/extension-requests`]: { body: { items: [pending] } },
        'GET /vendor/extension-requests/x1': {
          body: {
            request: {
              ...pending,
              reservation: {
                id: RID,
                reference: 'RF-ABC234',
                customerName: 'Casey Customer',
                endAt: current.endAt,
              },
            },
            current: quote(),
            termsChanged: false,
            conflicts: [
              {
                id: 'r9',
                reference: 'RF-NEXT01',
                customerName: 'Noor',
                startAt: '2099-01-02T10:00:00.000Z',
                units: 1,
              },
            ],
            inapplicable: null,
          },
        },
        'POST /vendor/extension-requests/x1/reject': {
          body: { request: { ...pending, status: 'rejected' } },
        },
      }),
    );
    renderApp(V);
    await openTab('Rental operations');
    fireEvent.click(await screen.findByRole('button', { name: 'Review request' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/RF-NEXT01/)).toBeTruthy();
    // A conflicting request cannot be approved.
    expect(within(dialog).getByRole('button', { name: 'Approve extension' }).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject…' }));
    const reject = within(dialog).getByRole('button', { name: 'Reject request' });
    expect(reject.disabled).toBe(true); // a reason is required
    fireEvent.change(within(dialog).getByLabelText('Reason (shown to the customer)'), {
      target: { value: 'Booked by the next customer' },
    });
    fireEvent.click(reject);
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /vendor/extension-requests/x1/reject')).toHaveLength(1),
    );
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/extension-requests/x1/reject')[0])).toEqual({
      reason: 'Booked by the next customer',
    });
  });

  it('approves a request without conflicts', async () => {
    const current = out();
    const pending = { ...request(), reservation: { id: RID, reference: 'RF-ABC234' } };
    const fetchMock = mockApi(
      vendorRoutes(current, {
        [`GET ${V}/extension-requests`]: { body: { items: [pending] } },
        'GET /vendor/extension-requests/x1': {
          body: {
            request: pending,
            current: quote(),
            termsChanged: false,
            conflicts: [],
            inapplicable: null,
          },
        },
        'POST /vendor/extension-requests/x1/approve': {
          body: {
            outcome: 'applied',
            request: { ...pending, status: 'approved' },
            reservation: { ...current, endAt: '2099-01-03T07:00:00.000Z' },
          },
        },
      }),
    );
    renderApp(V);
    await openTab('Rental operations');
    fireEvent.click(await screen.findByRole('button', { name: 'Review request' }));
    const dialog = await screen.findByRole('dialog');
    const approve = await within(dialog).findByRole('button', { name: 'Approve extension' });
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /vendor/extension-requests/x1/approve')).toHaveLength(1),
    );
  });
});
