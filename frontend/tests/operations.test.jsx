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

const RID = 'r00000000000000000000001';
const URL_ = `/vendor/reservations/${RID}`;
const bodyOf = (call) => JSON.parse(call[1].body);
const headerOf = (call, name) => call[1].headers[name];
// Phase R3: the reservation workspace keeps workflows under tabs; open one as staff do.
const openTab = async (name) => fireEvent.click(await screen.findByRole('tab', { name }));
const signedInCustomer = { 'GET /auth/me': { body: { user: customerUser } } };

function rental(overrides = {}, phase5 = {}) {
  const quote = makeQuote();
  return {
    id: RID,
    reference: 'RF-ABC234',
    status: 'confirmed',
    storedStatus: 'confirmed',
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
    allowedActions: { ...NO_ACTIONS },
    ...phase5Fields(phase5),
    createdAt: '2098-12-01T00:00:00.000Z',
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

const finance = (overrides) => ({ [`GET ${URL_}/finance`]: { body: financeView(overrides) } });

describe('vendor dashboard', () => {
  it('shows counts and actionable queues from the API', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/dashboard': {
        body: {
          now: new Date().toISOString(),
          counts: {
            pending: 2,
            pickupsToday: 1,
            returnsDueToday: 3,
            overdue: 1,
            maintenance: 4,
            outstandingBalances: 0,
            preparation: 0,
            pickup: 0,
            returns: 1,
            inspection: 0,
            attention: 1,
            settlement: 0,
          },
          queues: {
            overdue: [
              {
                id: RID,
                reference: 'RF-LATE01',
                status: 'overdue',
                customerName: 'Casey Customer',
                startAt: '2026-01-01T05:00:00.000Z',
                endAt: '2026-01-02T05:00:00.000Z',
                units: 1,
                unitsOut: 1,
                unitsToInspect: 0,
                openFlags: [],
              },
            ],
            attention: [
              {
                id: 'r2',
                reference: 'RF-RISK02',
                status: 'confirmed',
                customerName: 'Noor',
                startAt: '2099-01-01T05:00:00.000Z',
                endAt: '2099-01-02T05:00:00.000Z',
                units: 1,
                unitsOut: 0,
                unitsToInspect: 0,
                openFlags: ['Unit CAM-001 is on maintenance hold'],
              },
            ],
            preparation: [],
            pickup: [],
            returns: [],
            inspection: [],
            settlement: [],
          },
        },
      },
    });
    renderApp('/vendor');
    expect(await screen.findByRole('heading', { name: 'Today’s operations' })).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'RF-LATE01' })).toBeTruthy();
    expect(screen.getByText('Unit CAM-001 is on maintenance hold')).toBeTruthy();
    // Phase R1: each operational count is a row linking to its queue. Batch F closure: the
    // name is the row's visible content ("label description count", WCAG 2.5.3).
    const overdue = screen.getByRole('link', { name: /^Overdue rentals .* 1$/ });
    expect(overdue.getAttribute('href')).toBe('/vendor/reservations?queue=overdue&status=all');
    expect(screen.getByRole('link', { name: /^Needs your approval 2\b/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /^Returns due today .* 3$/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /^Open maintenance .* 4$/ })).toBeTruthy();
    // Non-zero urgent signals are listed under "Requires attention".
    const attention = screen
      .getByRole('heading', { name: 'Requires attention' })
      .closest('section');
    expect(within(attention).getByText(/overdue rental/)).toBeTruthy();
  });
});

describe('vendor preparation and checkout', () => {
  it('starts preparation, prepares each unit, and only then allows ready', async () => {
    let current = rental({
      allowedActions: { ...NO_ACTIONS, startPreparation: true, cancel: true },
    });
    const fetchMock = mockApi({
      ...signedInVendor,
      ...finance(),
      [`GET ${URL_}`]: () => ({ body: { reservation: current } }),
      [`POST ${URL_}/preparation/start`]: () => {
        current = rental(
          { status: 'preparing', allowedActions: { ...NO_ACTIONS, prepare: true, cancel: true } },
          {},
        );
        return { body: { reservation: current } };
      },
      [`POST ${URL_}/units/u1/prepare`]: () => {
        current = rental(
          { status: 'preparing', allowedActions: { ...NO_ACTIONS, prepare: true } },
          {
            allocations: [
              allocation('u1', 'CAM-001', { state: 'prepared' }),
              allocation('u2', 'CAM-002'),
            ],
          },
        );
        return { body: { reservation: current } };
      },
    });
    renderApp(URL_);
    fireEvent.click(await screen.findByRole('button', { name: 'Start preparation' }));
    const ready = await screen.findByRole('button', { name: 'Mark ready for pickup' });
    expect(ready.disabled).toBe(true);
    await openTab('Rental operations');
    const unit = screen.getByTestId('unit-CAM-001');
    fireEvent.click(within(unit).getByRole('button', { name: 'Mark prepared' }));
    await waitFor(() =>
      expect(within(screen.getByTestId('unit-CAM-001')).getByText('Prepared')).toBeTruthy(),
    );
    expect(callsTo(fetchMock, `POST ${URL_}/units/u1/prepare`)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Mark ready for pickup' }).disabled).toBe(true);
  });

  it('checks out from the prefilled draft, sending only discrepancies, with an idempotency key', async () => {
    const prepared = {
      allocations: [
        allocation('u1', 'CAM-001', { state: 'prepared', accessoriesVerified: ['Battery'] }),
        allocation('u2', 'CAM-002', { state: 'prepared' }),
      ],
    };
    const current = rental(
      {
        status: 'ready_for_pickup',
        allowedActions: { ...NO_ACTIONS, checkout: true, recordPayment: true },
      },
      prepared,
    );
    const fetchMock = mockApi({
      ...signedInVendor,
      ...finance(),
      [`GET ${URL_}`]: { body: { reservation: current } },
      // Phase 4: the checkout form is prefilled from preparation and the live ledger.
      [`GET ${URL_}/checkout-draft`]: {
        body: {
          draft: {
            reference: current.reference,
            status: 'ready_for_pickup',
            units: [
              {
                unit: 'u1',
                assetCode: 'CAM-001',
                equipmentName: 'Camera',
                state: 'prepared',
                conditionGrade: 'good',
                conditionNotes: '',
                accessories: ['Battery'],
              },
              {
                unit: 'u2',
                assetCode: 'CAM-002',
                equipmentName: 'Camera',
                state: 'prepared',
                conditionGrade: 'good',
                conditionNotes: '',
                accessories: [],
              },
            ],
            money: {
              rentalCharge: 5000,
              rentalDue: 5000,
              depositRequired: 40000,
              depositDue: 40000,
            },
            onlinePayments: [],
            requirements: {},
            unmetRequirements: [],
            blockers: [],
            acknowledgement: null,
            snapshotHash: 'h1',
          },
        },
      },
      [`POST ${URL_}/checkout`]: {
        status: 409,
        body: { error: { code: 'UNIT_NOT_READY', message: 'A unit is no longer on the shelf.' } },
      },
    });
    renderApp(URL_);
    await openTab('Rental operations');
    const form = await screen.findByRole('form', { name: 'Checkout' });
    const submit = within(form).getByRole('button', { name: 'Complete checkout' });
    expect(submit.disabled).toBe(true); // acknowledgement required

    // Only the unit that differs from preparation is edited and sent.
    expect(within(form).queryByLabelText('Condition of CAM-002')).toBeNull();
    fireEvent.click(within(form).getAllByRole('button', { name: 'Something differs' })[1]);
    fireEvent.change(within(form).getByLabelText('Condition of CAM-002'), {
      target: { value: 'fair' },
    });
    // Payment and deposit are prefilled with what is still due.
    expect(within(form).getByLabelText('Payment amount (Rs)').value).toBe('5000');
    fireEvent.click(within(form).getByRole('checkbox'));
    fireEvent.click(submit);

    expect(await screen.findByText('A unit is no longer on the shelf.')).toBeTruthy();
    // Retry after the error uses the same idempotency key.
    fireEvent.click(submit);
    await waitFor(() => expect(callsTo(fetchMock, `POST ${URL_}/checkout`)).toHaveLength(2));
    const [first, second] = callsTo(fetchMock, `POST ${URL_}/checkout`);
    const body = bodyOf(first);
    expect(body.customerAcknowledged).toBe(true);
    expect(body.units).toEqual([
      { unit: 'u2', conditionGrade: 'fair', conditionNotes: '', accessories: [] },
    ]);
    expect(body.payment).toEqual({ amount: 5000, method: 'cash', reference: '' });
    expect(body.deposit).toMatchObject({ amount: 40000 });
    // Never sends timestamps or totals.
    expect(Object.keys(body)).not.toContain('checkedOutAt');
    expect(headerOf(first, 'Idempotency-Key')).toBeTruthy();
    expect(headerOf(second, 'Idempotency-Key')).toBe(headerOf(first, 'Idempotency-Key'));
  });
});

describe('vendor returns, inspection and settlement', () => {
  const out = (state = 'checked_out', extra = {}) =>
    allocation('u1', 'CAM-001', {
      state,
      checkedOutAt: '2099-01-01T05:00:00.000Z',
      outgoingCondition: { grade: 'good', notes: '', accessories: ['Battery', 'Charger'] },
      ...extra,
    });

  it('records a partial return of the selected units only', async () => {
    const current = rental(
      {
        status: 'active',
        allowedActions: { ...NO_ACTIONS, recordReturn: true, extend: true, recordPayment: true },
      },
      { allocations: [out(), allocation('u2', 'CAM-002', { state: 'checked_out' })] },
    );
    const fetchMock = mockApi({
      ...signedInVendor,
      ...finance(),
      [`GET ${URL_}`]: { body: { reservation: current } },
      [`POST ${URL_}/returns`]: {
        body: { reservation: { ...current, status: 'partially_returned' } },
      },
    });
    renderApp(URL_);
    await openTab('Rental operations');
    const form = await screen.findByRole('form', { name: 'Record return' });
    fireEvent.click(within(form).getByLabelText('Returning CAM-002'));
    fireEvent.change(within(form).getByLabelText('Accessories returned with CAM-001'), {
      target: { value: 'Battery' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Record return of 1 unit(s)' }));
    await waitFor(() => expect(callsTo(fetchMock, `POST ${URL_}/returns`)).toHaveLength(1));
    const call = callsTo(fetchMock, `POST ${URL_}/returns`)[0];
    expect(bodyOf(call)).toEqual({
      units: [
        { unit: 'u1', returnedAccessories: ['Battery'], customerReportedIssues: '', notes: '' },
      ],
    });
    expect(headerOf(call, 'Idempotency-Key')).toBeTruthy();
  });

  it('inspects a returned unit; a failure needs a fault and reports flagged bookings', async () => {
    const current = rental(
      {
        status: 'awaiting_inspection',
        allowedActions: { ...NO_ACTIONS, inspect: true, recordPayment: true },
      },
      {
        allocations: [
          out('returned', {
            returnedAt: '2099-01-02T06:00:00.000Z',
            missingAccessories: ['Charger'],
          }),
        ],
      },
    );
    const fetchMock = mockApi({
      ...signedInVendor,
      ...finance(),
      [`GET ${URL_}`]: { body: { reservation: current } },
      [`GET ${URL_}/units/u1/inspection-draft`]: {
        body: {
          draft: {
            result: 'pass',
            missingAccessoryCharge: { priced: [], unpriced: ['Charger'], complete: false },
            ai: null,
          },
        },
      },
      [`POST ${URL_}/units/u1/inspection`]: {
        status: 201,
        body: {
          reservation: {
            ...current,
            allocations: [out('inspected', { inspection: { id: 'i1', result: 'fail' } })],
          },
          inspection: { id: 'i1' },
          affectedReservations: [{ id: 'r9', reference: 'RF-NEXT99' }],
        },
      },
    });
    renderApp(URL_);
    await openTab('Rental operations');
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect' }));
    const form = await screen.findByRole('form', { name: 'Inspect CAM-001' });
    expect(within(form).getByText(/Missing at return: Charger/)).toBeTruthy();
    expect(within(form).getByText(/Not priced: Charger — you decide the charge/)).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Result'), { target: { value: 'fail' } });
    fireEvent.change(within(form).getByLabelText(/Fault/), { target: { value: 'Sensor dead' } });
    fireEvent.change(within(form).getByLabelText('Internal notes'), {
      target: { value: 'Dropped' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Record inspection' }));
    expect(await screen.findByText(/Flagged reservations: RF-NEXT99/)).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, `POST ${URL_}/units/u1/inspection`)[0])).toMatchObject({
      result: 'fail',
      faultDescription: 'Sensor dead',
      notes: 'Dropped',
    });
  });

  it('shows finalised and estimated late fees separately and records entries', async () => {
    const current = rental(
      {
        status: 'overdue',
        allowedActions: { ...NO_ACTIONS, recordReturn: true, extend: true, recordPayment: true },
      },
      { allocations: [out()] },
    );
    const fetchMock = mockApi({
      ...signedInVendor,
      ...finance({
        summary: {
          ...financeView().summary,
          charges: 5300,
          paid: 5000,
          balance: 300,
          expectedBalance: 300,
          depositHeld: 20000,
          rentalChargePosted: true,
        },
        lateFees: {
          finalized: 300,
          estimated: 200,
          estimatedUnits: 1,
          overdueMinutes: 75,
          policy: null,
        },
        entries: [
          {
            id: 'l1',
            type: 'rental_charge',
            amount: 5000,
            method: null,
            reason: '',
            at: '2099-01-01T05:00:00.000Z',
          },
          {
            id: 'l2',
            type: 'late_fee',
            amount: 300,
            method: null,
            reason: 'Late until extension',
            at: '2099-01-02T05:00:00.000Z',
          },
        ],
      }),
      [`GET ${URL_}`]: { body: { reservation: current } },
      [`POST ${URL_}/ledger`]: { status: 201, body: { reservation: current, entry: {} } },
    });
    renderApp(URL_);
    await openTab('Charges & settlement');
    const summary = await screen.findByTestId('finance-summary');
    expect(within(summary).getByText('Late fees — finalised').nextSibling.textContent).toMatch(
      /300/,
    );
    expect(within(summary).getByText(/estimated if returned now \(75 min late\)/)).toBeTruthy();
    expect(within(summary).getByText('Balance due')).toBeTruthy();

    const form = screen.getByRole('form', { name: 'Record payment or adjustment' });
    fireEvent.change(within(form).getByLabelText('Amount (Rs)'), { target: { value: '300' } });
    fireEvent.change(within(form).getByLabelText('Receipt / reference'), {
      target: { value: 'R-9' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Record entry' }));
    await waitFor(() => expect(callsTo(fetchMock, `POST ${URL_}/ledger`)).toHaveLength(1));
    const call = callsTo(fetchMock, `POST ${URL_}/ledger`)[0];
    expect(bodyOf(call)).toEqual({
      type: 'rental_payment',
      amount: 300,
      method: 'cash',
      reference: 'R-9',
      reason: '',
    });
    expect(headerOf(call, 'Idempotency-Key')).toBeTruthy();
  });

  it('asks for a charge decision and shows completion errors', async () => {
    const current = rental(
      {
        status: 'awaiting_inspection',
        allowedActions: { ...NO_ACTIONS, complete: true, recordPayment: true },
      },
      { allocations: [out('inspected', { inspection: { id: 'i1', result: 'pass' } })] },
    );
    const fetchMock = mockApi({
      ...signedInVendor,
      ...finance({
        inspections: [
          {
            id: 'i1',
            result: 'pass',
            damageDescription: '',
            faultDescription: '',
            missingAccessories: ['Charger'],
            needsChargeDecision: true,
          },
        ],
      }),
      [`GET ${URL_}`]: { body: { reservation: current } },
      [`POST ${URL_}/inspections/i1/charges`]: { body: { reservation: current } },
      [`POST ${URL_}/complete`]: {
        status: 409,
        body: {
          error: { code: 'DEPOSIT_UNSETTLED', message: 'Rs 20,000 of deposit is still held.' },
        },
      },
    });
    renderApp(URL_);
    await openTab('Charges & settlement');
    expect(await screen.findByText('Charge decision needed')).toBeTruthy();
    expect(screen.queryByLabelText('Damage charge (Rs)')).toBeNull(); // nothing damaged
    fireEvent.change(screen.getByLabelText('Missing accessory charge (Rs)'), {
      target: { value: '1500' },
    });
    fireEvent.change(screen.getByLabelText('Decision reason'), {
      target: { value: 'Charger not returned' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Charge customer' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, `POST ${URL_}/inspections/i1/charges`)).toHaveLength(1),
    );
    expect(bodyOf(callsTo(fetchMock, `POST ${URL_}/inspections/i1/charges`)[0])).toEqual({
      decision: 'charged',
      reason: 'Charger not returned',
      missingAccessoryAmount: 1500,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Complete rental' }));
    expect(await screen.findByText('Rs 20,000 of deposit is still held.')).toBeTruthy();
  });
});

describe('needs attention and replacement', () => {
  it('shows open flags and reassigns to a free unit with a reason', async () => {
    const current = rental(
      { allowedActions: { ...NO_ACTIONS, reassign: true, startPreparation: true, cancel: true } },
      {
        attention: [
          {
            id: 'f1',
            type: 'unit_unavailable',
            unit: 'u1',
            message: 'Unit CAM-001 is on maintenance hold: shutter',
            detectedAt: new Date().toISOString(),
            resolvedAt: null,
          },
        ],
      },
    );
    const fetchMock = mockApi({
      ...signedInVendor,
      ...finance(),
      [`GET ${URL_}`]: { body: { reservation: current } },
      [`GET ${URL_}/units/u1/replacements`]: {
        body: { items: [{ id: 'u9', assetCode: 'CAM-009', conditionGrade: 'excellent' }] },
      },
      [`POST ${URL_}/units/u1/reassign`]: {
        body: {
          reservation: {
            ...current,
            attention: [{ ...current.attention[0], resolvedAt: new Date().toISOString() }],
          },
        },
      },
    });
    renderApp(URL_);
    const flags = await screen.findByRole('region', { name: 'Needs attention' });
    expect(within(flags).getByText(/maintenance hold/)).toBeTruthy();
    await openTab('Rental operations');

    const unit = screen.getByTestId('unit-CAM-001');
    fireEvent.click(within(unit).getByRole('button', { name: 'Replace unit' }));
    fireEvent.change(await within(unit).findByLabelText('Replacement for CAM-001'), {
      target: { value: 'u9' },
    });
    const submit = within(unit).getByRole('button', { name: 'Reassign' });
    expect(submit.disabled).toBe(true); // reason required
    fireEvent.change(within(unit).getByLabelText('Reason'), {
      target: { value: 'Original in repair' },
    });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Needs attention' })).toBeNull(),
    );
    expect(bodyOf(callsTo(fetchMock, `POST ${URL_}/units/u1/reassign`)[0])).toEqual({
      unit: 'u9',
      reason: 'Original in repair',
    });
  });
});

describe('maintenance and settings', () => {
  const record = (overrides = {}) => ({
    id: 'm1',
    unit: {
      id: 'u1',
      assetCode: 'CAM-001',
      status: 'maintenance',
      conditionGrade: 'fair',
      physicalState: 'in_stock',
    },
    equipment: { id: 'e1', name: 'Sony A7 IV', slug: 'sony-a7-iv' },
    source: { type: 'inspection', reservation: RID, inspection: 'i1' },
    fault: 'Sensor dead',
    status: 'open',
    notes: [],
    estimatedCost: null,
    actualCost: null,
    openedAt: new Date().toISOString(),
    outcome: null,
    ...overrides,
  });

  it('lists maintenance and requires a verified condition to complete', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/maintenance': {
        body: { items: [record()], pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } },
      },
      'POST /vendor/maintenance/m1/complete': {
        status: 422,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed',
            details: [
              { path: 'conditionVerified', message: 'Confirm you verified the unit condition' },
            ],
          },
        },
      },
    });
    renderApp('/vendor/maintenance');
    // Phase 9E: a captioned table; the record's actions open in a side panel.
    const table = await screen.findByRole('table', { name: 'Maintenance records' });
    const row = within(table).getByRole('row', { name: /CAM-001/ });
    expect(within(row).getByText('Sensor dead')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Manage CAM-001' }));
    const item = screen.getByRole('dialog', { name: 'Maintenance · CAM-001' });
    fireEvent.click(within(item).getByRole('button', { name: 'Complete…' }));
    const form = within(item).getByRole('form', { name: 'Complete maintenance of CAM-001' });
    fireEvent.click(within(form).getByRole('button', { name: 'Complete maintenance' }));
    expect(await within(item).findByText('Confirm you verified the unit condition')).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/maintenance/m1/complete')[0])).toMatchObject({
      conditionVerified: false,
      outcome: 'restore',
    });
  });

  it('saves settings with the version it loaded', async () => {
    const settings = {
      version: 3,
      turnaroundMinutes: 60,
      lateFee: { graceMinutes: 30, hourlyFeePerUnit: 100 },
      history: [],
    };
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/settings/operations': { body: { settings } },
      'PUT /vendor/settings/operations': {
        body: { settings: { ...settings, version: 4, turnaroundMinutes: 90 } },
      },
    });
    renderApp('/vendor/settings');
    fireEvent.change(await screen.findByLabelText(/Turnaround buffer/), {
      target: { value: '90' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings saved.')).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'PUT /vendor/settings/operations')[0])).toEqual({
      version: 3,
      turnaroundMinutes: 90,
      lateFee: { graceMinutes: 30, hourlyFeePerUnit: 100 },
    });
  });
});

describe('customer rental view', () => {
  const lifecycle = {
    checkedOutAt: '2099-01-01T05:10:00.000Z',
    lines: [
      {
        equipment: { name: 'Sony A7 IV', slug: 'sony-a7-iv' },
        quantity: 2,
        withCustomer: 1,
        returned: 1,
        lastReturnedAt: null,
      },
    ],
  };
  const charges = (overrides = {}) => ({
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
    ...overrides,
  });

  it('shows progress and charges, and sends an extension request from a reviewed quotation', async () => {
    const mine = customerReservation({
      status: 'partially_returned',
      canCancel: false,
      canExtend: true,
      lifecycle,
      extensions: [],
      originalEndAt: '2099-01-02T07:00:00.000Z',
      completion: null,
    });
    const quote = {
      fromEndAt: mine.endAt,
      toEndAt: '2099-01-03T07:00:00.000Z',
      additionalHours: 24,
      lines: [{ equipment: { name: 'Sony A7 IV' }, quantity: 1, unitCharge: 6500, charge: 6500 }],
      totalCharge: 6500,
      lateFees: null,
      totalDue: 6500,
      depositAdjustment: 0,
      available: true,
      quoteVersion: 'v'.repeat(64),
    };
    const requests = [];
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /customer/reservations/RF-ABC234': { body: { reservation: mine } },
      'GET /customer/reservations/RF-ABC234/charges': { body: charges() },
      'GET /customer/reservations/RF-ABC234/extension-requests': () => ({
        body: { items: requests },
      }),
      'POST /customer/reservations/RF-ABC234/extension-quote': { body: { quote } },
      'POST /customer/reservations/RF-ABC234/extension-requests': (init) => {
        const sent = JSON.parse(init.body);
        const request = {
          id: 'x1',
          reference: 'RF-ABC234',
          status: 'pending',
          requestedEndAt: sent.endAt,
          quote,
          revisedQuote: null,
          note: sent.note,
          reason: '',
          canWithdraw: true,
          canAccept: false,
          createdAt: new Date().toISOString(),
          history: [{ status: 'pending', at: new Date().toISOString(), by: 'customer', note: '' }],
        };
        requests.push(request);
        return { status: 201, body: { request, replayed: false } };
      },
    });
    renderApp('/account/reservations/RF-ABC234');
    expect(await screen.findByText('1 with you · 1 returned')).toBeTruthy();
    const money = await screen.findByTestId('customer-charges');
    expect(within(money).getByText('Held by the shop').nextSibling.textContent).toMatch(/40,000/);
    expect(document.body.textContent).not.toMatch(/CAM-0/);

    fireEvent.click(await screen.findByRole('button', { name: 'Check price' }));
    const shown = await screen.findByTestId('extension-quote');
    expect(within(shown).getByText(/Additional charge: Rs\s?6,500/)).toBeTruthy();
    expect(within(shown).getByText(/extended only once it is approved/)).toBeTruthy();
    fireEvent.change(within(shown).getByLabelText('Note for the rental team (optional)'), {
      target: { value: 'Shoot runs late' },
    });
    fireEvent.click(within(shown).getByRole('button', { name: 'Send extension request' }));
    await waitFor(() =>
      expect(
        callsTo(fetchMock, 'POST /customer/reservations/RF-ABC234/extension-requests'),
      ).toHaveLength(1),
    );
    const call = callsTo(fetchMock, 'POST /customer/reservations/RF-ABC234/extension-requests')[0];
    expect(bodyOf(call)).toMatchObject({ quoteVersion: 'v'.repeat(64), note: 'Shoot runs late' });
    expect(headerOf(call, 'Idempotency-Key')).toBeTruthy();
    // The request is pending; nothing was extended and a second request cannot be started.
    const card = await screen.findByTestId('extension-request');
    expect(within(card).getByText('Waiting for the rental team')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check price' })).toBeNull();
    expect(callsTo(fetchMock, 'POST /customer/reservations/RF-ABC234/extend')).toHaveLength(0);
  });

  it('does not offer extension when overdue and shows the late-fee estimate', async () => {
    const mine = customerReservation({
      status: 'overdue',
      canCancel: false,
      canExtend: false,
      lifecycle: { ...lifecycle, lines: [{ ...lifecycle.lines[0], withCustomer: 2, returned: 0 }] },
      extensions: [],
      completion: null,
    });
    mockApi({
      ...signedInCustomer,
      'GET /customer/reservations/RF-ABC234': { body: { reservation: mine } },
      'GET /customer/reservations/RF-ABC234/charges': {
        body: charges({
          lateFees: {
            finalized: 0,
            estimated: 400,
            estimatedUnits: 2,
            overdueMinutes: 95,
            policy: { graceMinutes: 30, hourlyFeePerUnit: 100 },
          },
        }),
      },
    });
    renderApp('/account/reservations/RF-ABC234');
    expect(await screen.findByText(/cannot be extended online/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check price' })).toBeNull();
    expect(await screen.findByText(/95 minutes late/)).toBeTruthy();
    expect(screen.getByText(/estimate — the final amount is set at return/)).toBeTruthy();
  });
});
