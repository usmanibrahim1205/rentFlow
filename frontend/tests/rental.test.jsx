import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { callsTo, customerUser, mockApi, vendorUser } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { CART_ITEM, customerReservation, makeQuote, PERIOD, seedCart } from './rentalFixtures.js';

beforeEach(() => resetCsrfToken());

const signedIn = (user = customerUser) => ({ 'GET /auth/me': { body: { user } } });
const bodyOf = (call) => JSON.parse(call[1].body);
const keyOf = (call) => call[1].headers['Idempotency-Key'];

describe('rental selection and quotation', () => {
  it('quotes the selection for the common period and shows the breakdown', async () => {
    seedCart({ items: [CART_ITEM] });
    const fetchMock = mockApi({ 'POST /catalog/quotes': { body: { quote: makeQuote() } } });
    renderApp('/rental');

    expect(
      await screen.findByText('1 × Rs 5,000/day + 2 × Rs 800/hour (each = Rs 6,600)'),
    ).toBeTruthy();
    expect(screen.getByTestId('total-payable').textContent).toMatch(/53,200/);
    expect(screen.getByText('1 day 2 hours')).toBeTruthy();

    const body = bodyOf(callsTo(fetchMock, 'POST /catalog/quotes')[0]);
    expect(body).toEqual({
      startAt: `${PERIOD.start}:00+05:00`,
      endAt: `${PERIOD.end}:00+05:00`,
      items: [{ equipment: 'sony-a7-iv', quantity: 2 }],
      packages: [],
    });
  });

  it('revalidates when the period or quantity changes', async () => {
    seedCart({ items: [CART_ITEM] });
    const fetchMock = mockApi({ 'POST /catalog/quotes': { body: { quote: makeQuote() } } });
    renderApp('/rental');
    await screen.findByTestId('total-payable');

    fireEvent.change(screen.getByLabelText('Quantity of Sony A7 IV'), { target: { value: '3' } });
    await waitFor(() => expect(callsTo(fetchMock, 'POST /catalog/quotes')).toHaveLength(2));
    expect(bodyOf(callsTo(fetchMock, 'POST /catalog/quotes')[1]).items[0].quantity).toBe(3);

    fireEvent.change(screen.getByLabelText('Return'), { target: { value: PERIOD.start } });
    expect(await screen.findByText('Return must be after pickup')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /catalog/quotes')).toHaveLength(2); // invalid period: no request
  });

  it('flags lines that are not available and blocks submission', async () => {
    seedCart({ items: [CART_ITEM] });
    mockApi({
      ...signedIn(),
      'POST /catalog/quotes': { body: { quote: makeQuote({ available: false }) } },
    });
    renderApp('/rental');

    expect(await screen.findByText(/Sony A7 IV: 1 of 2 free/)).toBeTruthy();
    expect(screen.getByText('Not enough available')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit reservation request' }).disabled).toBe(true);
  });

  it('asks anonymous visitors to sign in and keeps the selection', async () => {
    seedCart({ items: [CART_ITEM] });
    const fetchMock = mockApi({ 'POST /catalog/quotes': { body: { quote: makeQuote() } } });
    const { router } = renderApp('/rental');
    await screen.findByTestId('total-payable');

    expect(screen.queryByRole('button', { name: /Submit reservation/ })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Sign in to reserve' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.state.from.pathname).toBe('/rental');
    expect(JSON.parse(sessionStorage.getItem('rentflow.rental')).items).toEqual([CART_ITEM]);
    expect(callsTo(fetchMock, 'POST /customer/reservations')).toHaveLength(0);
  });

  it('does not let staff accounts submit', async () => {
    seedCart({ items: [CART_ITEM] });
    mockApi({ ...signedIn(vendorUser), 'POST /catalog/quotes': { body: { quote: makeQuote() } } });
    renderApp('/rental');
    expect(await screen.findByText(/signed in as staff/)).toBeTruthy();
  });

  it('shows an empty state without a selection', async () => {
    mockApi();
    renderApp('/rental');
    expect(await screen.findByText('Nothing selected yet')).toBeTruthy();
  });
});

describe('submitting', () => {
  function setup(submitHandler) {
    seedCart({ items: [CART_ITEM] });
    return mockApi({
      ...signedIn(),
      'POST /catalog/quotes': { body: { quote: makeQuote() } },
      'POST /customer/reservations': submitHandler,
      'GET /customer/reservations/RF-ABC234': { body: { reservation: customerReservation() } },
    });
  }

  it('submits with the quote version and an idempotency key, then shows the pending reservation', async () => {
    const fetchMock = setup({
      status: 201,
      body: { reservation: customerReservation(), replayed: false },
    });
    const { router } = renderApp('/rental');
    await screen.findByTestId('total-payable');

    fireEvent.change(screen.getByLabelText('Notes for the rental team (optional)'), {
      target: { value: '  Early pickup please ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit reservation request' }));

    expect(await screen.findByText('Reservation request received')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/account/reservations/RF-ABC234');
    const [call] = callsTo(fetchMock, 'POST /customer/reservations');
    expect(bodyOf(call)).toEqual({
      startAt: `${PERIOD.start}:00+05:00`,
      endAt: `${PERIOD.end}:00+05:00`,
      items: [{ equipment: 'sony-a7-iv', quantity: 2 }],
      packages: [],
      quoteVersion: 'a'.repeat(64),
      customerNotes: 'Early pickup please',
    });
    expect(keyOf(call)).toMatch(/^[0-9a-f-]{36}$/);
    expect(call[1].headers['X-CSRF-Token']).toBe('test-csrf-token');
    expect(JSON.parse(sessionStorage.getItem('rentflow.rental')).items).toEqual([]);
  });

  it('sends one request for a double click', async () => {
    let release;
    const fetchMock = setup(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ status: 201, body: { reservation: customerReservation() } });
        }),
    );
    renderApp('/rental');
    await screen.findByTestId('total-payable');
    const button = screen.getByRole('button', { name: 'Submit reservation request' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Submitting…' }).disabled).toBe(true),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Submitting…' }));
    await waitFor(() => expect(release).toBeTypeOf('function'));
    release();
    await screen.findByText('Reservation request received');
    expect(callsTo(fetchMock, 'POST /customer/reservations')).toHaveLength(1);
  });

  it('retries a failed submission with the same idempotency key', async () => {
    let attempt = 0;
    const fetchMock = setup(() => {
      attempt += 1;
      if (attempt === 1) throw new TypeError('Failed to fetch');
      return { status: 200, body: { reservation: customerReservation(), replayed: true } };
    });
    renderApp('/rental');
    await screen.findByTestId('total-payable');

    fireEvent.click(screen.getByRole('button', { name: 'Submit reservation request' }));
    expect(await screen.findByText(/Submitting again is safe/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Submit reservation request' }));
    await screen.findByText('Reservation request received');

    const calls = callsTo(fetchMock, 'POST /customer/reservations');
    expect(calls).toHaveLength(2);
    expect(keyOf(calls[0])).toBe(keyOf(calls[1]));
  });

  it('shows the updated quotation when prices changed and requires a new review', async () => {
    let attempt = 0;
    const changed = makeQuote({ total: 60000, version: 'b'.repeat(64) });
    const fetchMock = setup(() => {
      attempt += 1;
      return attempt === 1
        ? {
            status: 409,
            body: {
              error: {
                code: 'QUOTE_CHANGED',
                message: 'Prices changed',
                details: { quote: changed },
              },
            },
          }
        : { status: 201, body: { reservation: customerReservation() } };
    });
    renderApp('/rental');
    await screen.findByTestId('total-payable');

    fireEvent.click(screen.getByRole('button', { name: 'Submit reservation request' }));
    expect(await screen.findByText(/Review the updated total/)).toBeTruthy();
    expect(screen.getByTestId('total-payable').textContent).toMatch(/60,000/);

    fireEvent.click(screen.getByRole('button', { name: 'Submit reservation request' }));
    await screen.findByText('Reservation request received');
    const calls = callsTo(fetchMock, 'POST /customer/reservations');
    expect(bodyOf(calls[1]).quoteVersion).toBe('b'.repeat(64));
    expect(keyOf(calls[1])).not.toBe(keyOf(calls[0])); // a different reviewed quote
  });

  it('explains insufficient stock and refreshes availability', async () => {
    const fetchMock = setup({
      status: 409,
      body: {
        error: {
          code: 'INSUFFICIENT_AVAILABILITY',
          message: 'Not enough equipment',
          details: [{ message: 'Only 1 × Sony A7 IV available for these dates (you asked for 2)' }],
        },
      },
    });
    renderApp('/rental');
    await screen.findByTestId('total-payable');
    fireEvent.click(screen.getByRole('button', { name: 'Submit reservation request' }));

    expect(await screen.findByText(/no longer available for these dates/)).toBeTruthy();
    expect(screen.getByText(/Only 1 × Sony A7 IV available/)).toBeTruthy();
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /catalog/quotes').length).toBeGreaterThan(1),
    );
  });
});

describe('equipment page rent panel', () => {
  it('checks date-specific availability and adds to the rental', async () => {
    seedCart({ items: [] });
    const fetchMock = mockApi({
      'GET /catalog/equipment/sony-a7-iv': {
        body: {
          equipment: {
            slug: 'sony-a7-iv',
            name: 'Sony A7 IV',
            brand: 'Sony',
            model: 'ILCE-7M4',
            category: { name: 'Cameras', slug: 'cameras' },
            pricing: { currency: 'PKR', dailyRate: 5000, hourlyRate: 800, securityDeposit: 20000 },
            primaryImage: null,
            availability: { inStock: true, availableUnits: 3 },
            description: '',
            specifications: [],
            includedAccessories: [],
            images: [],
          },
        },
      },
      'GET /catalog/equipment/sony-a7-iv/calendar': {
        body: { equipment: {}, month: '2099-01', timeZone: 'Asia/Karachi', days: [] },
      },
      'POST /catalog/quotes': { body: { quote: makeQuote() } },
    });
    renderApp('/equipment/sony-a7-iv');

    await screen.findByRole('heading', { name: 'Rent this equipment' });
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check availability' }));

    const status = await screen.findByText('Available: 3 free for these dates');
    expect(within(status.closest('[role="status"]')).getByText(/53,200/)).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /catalog/quotes')[0]).items).toEqual([
      { equipment: 'sony-a7-iv', quantity: 2 },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Add to rental' }));
    expect(await screen.findByRole('link', { name: /Review rental \(2\)/ })).toBeTruthy();
    // Header cart link announces the actual count.
    expect(screen.getByRole('link', { name: 'Rental cart, 2 items' })).toBeTruthy();
  });
});

describe('my reservations', () => {
  it('lists reservations and cancels an eligible one', async () => {
    let current = customerReservation({ status: 'confirmed' });
    const fetchMock = mockApi({
      ...signedIn(),
      'GET /customer/reservations': {
        body: { items: [current], pagination: { page: 1, limit: 10, total: 1, totalPages: 1 } },
      },
      'GET /customer/reservations/RF-ABC234': () => ({ body: { reservation: current } }),
      'POST /customer/reservations/RF-ABC234/cancel': () => {
        current = customerReservation({ status: 'cancelled', canCancel: false });
        return { body: { reservation: current } };
      },
    });
    renderApp('/account/reservations');

    fireEvent.click(await screen.findByRole('link', { name: /RF-ABC234/ }));
    expect(
      await screen.findByText('Your reservation is confirmed. See you at pickup.'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel reservation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, cancel' }));
    expect(await screen.findByText(/This reservation was cancelled/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel reservation' })).toBeNull();
    expect(callsTo(fetchMock, 'POST /customer/reservations/RF-ABC234/cancel')).toHaveLength(1);
  });

  it('explains expired requests', async () => {
    mockApi({
      ...signedIn(),
      'GET /customer/reservations/RF-ABC234': {
        body: { reservation: customerReservation({ status: 'expired', canCancel: false }) },
      },
    });
    renderApp('/account/reservations/RF-ABC234');
    expect(await screen.findByText(/was not confirmed in time/)).toBeTruthy();
  });
});
