import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, customerUser, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { CART_ITEM, makeQuote, PERIOD, seedCart } from './rentalFixtures.js';

beforeEach(() => resetCsrfToken());

const signedInCustomer = { 'GET /auth/me': { body: { user: customerUser } } };
const bodyOf = (call) => JSON.parse(call[1].body);
const pagination = (total) => ({
  page: 1,
  limit: 20,
  total,
  totalPages: Math.max(1, Math.ceil(total / 20)),
});

function notification(overrides = {}) {
  return {
    id: 'n1',
    type: 'reservation_confirmed',
    title: 'Reservation RF-ABC234 confirmed',
    message: 'Your reservation RF-ABC234 is confirmed.',
    entity: { kind: 'reservation', id: 'r1', reference: 'RF-ABC234' },
    link: '/account/reservations/RF-ABC234',
    read: false,
    readAt: null,
    createdAt: '2026-11-25T05:00:00.000Z',
    ...overrides,
  };
}

describe('notification bell', () => {
  it('shows the unread count and links to the right notifications page', async () => {
    mockApi({ ...signedInCustomer, 'GET /notifications/unread-count': { body: { unread: 3 } } });
    renderApp('/');
    const bell = await screen.findByRole('link', { name: 'Notifications, 3 unread' });
    expect(bell.getAttribute('href')).toBe('/account/notifications');
    expect(within(bell).getByTestId('unread-count').textContent).toBe('3');
  });

  it('links vendors to vendor notifications and guests to the customer page without polling', async () => {
    mockApi({ ...signedInVendor, 'GET /notifications/unread-count': { body: { unread: 0 } } });
    const { unmount } = renderApp('/');
    expect((await screen.findByRole('link', { name: 'Notifications' })).getAttribute('href')).toBe(
      '/vendor/notifications',
    );
    unmount();
    const fetchMock = mockApi({});
    renderApp('/');
    await screen.findByRole('link', { name: 'Equipments' });
    // The storefront shows guests the bell; the customer page asks them to sign in.
    expect(screen.getByRole('link', { name: 'Notifications' }).getAttribute('href')).toBe(
      '/account/notifications',
    );
    expect(callsTo(fetchMock, 'GET /notifications/unread-count')).toHaveLength(0);
  });
});

describe('notifications page', () => {
  it('lists notifications, marks one and all as read', async () => {
    let items = [
      notification(),
      notification({
        id: 'n2',
        title: 'Request RF-XYZ987 received',
        read: true,
        readAt: '2026-11-25T06:00:00Z',
      }),
    ];
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /notifications/unread-count': () => ({
        body: { unread: items.filter((n) => !n.read).length },
      }),
      'GET /notifications': () => ({ body: { items, pagination: pagination(items.length) } }),
      'POST /notifications/n1/read': () => {
        items = items.map((n) =>
          n.id === 'n1' ? { ...n, read: true, readAt: new Date().toISOString() } : n,
        );
        return { body: { notification: items[0] } };
      },
      'POST /notifications/read-all': () => {
        items = items.map((n) => ({ ...n, read: true }));
        return { body: { updated: 1 } };
      },
    });
    renderApp('/account/notifications');
    const link = await screen.findByRole('link', { name: 'Reservation RF-ABC234 confirmed' });
    expect(link.getAttribute('href')).toBe('/account/reservations/RF-ABC234');
    expect(screen.getAllByTestId('notification')).toHaveLength(2);

    fireEvent.click(
      screen.getByRole('button', { name: 'Mark read: Reservation RF-ABC234 confirmed' }),
    );
    await waitFor(() => expect(callsTo(fetchMock, 'POST /notifications/n1/read')).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /Mark read: Reservation RF-ABC234 confirmed/ }),
      ).toBeNull(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(callsTo(fetchMock, 'POST /notifications/read-all')).toHaveLength(1));
  });

  it('shows empty and error states', async () => {
    mockApi({
      ...signedInCustomer,
      'GET /notifications': { body: { items: [], pagination: pagination(0) } },
    });
    const { unmount } = renderApp('/account/notifications');
    expect(await screen.findByText('No notifications yet')).toBeTruthy();
    unmount();
    mockApi({
      ...signedInCustomer,
      'GET /notifications': {
        status: 500,
        body: { error: { code: 'INTERNAL_ERROR', message: 'Boom' } },
      },
    });
    renderApp('/account/notifications');
    expect(await screen.findByText(/Could not load your notifications/)).toBeTruthy();
  });
});

describe('notification preferences', () => {
  const prefs = {
    phone: null,
    notificationPreferences: {
      emailUpdates: true,
      emailReminders: true,
      inAppReminders: true,
      whatsappOptIn: false,
      whatsappOptInAt: null,
      whatsappReminders: true,
    },
  };

  it('saves preferences and shows server validation for the phone number', async () => {
    let attempt = 0;
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /users/me/preferences': { body: { preferences: prefs } },
      'PUT /users/me/preferences': () => {
        attempt += 1;
        if (attempt === 1) {
          return {
            status: 422,
            body: {
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Request validation failed',
                details: [
                  {
                    location: 'body',
                    path: 'phone',
                    message: 'Use a mobile number like 03001234567 or +923001234567',
                  },
                ],
              },
            },
          };
        }
        return {
          body: {
            preferences: {
              phone: '+923001234567',
              notificationPreferences: {
                ...prefs.notificationPreferences,
                whatsappOptIn: true,
                whatsappOptInAt: '2026-11-25T05:00:00Z',
              },
            },
          },
        };
      },
    });
    renderApp('/account');
    const form = await screen.findByRole('form', { name: 'Notification preferences' });
    const optIn = within(form).getByLabelText(/Send me WhatsApp messages/);
    expect(optIn.checked).toBe(false); // never on by default
    fireEvent.change(within(form).getByLabelText('Mobile number'), { target: { value: '12' } });
    fireEvent.click(optIn);
    fireEvent.click(within(form).getByRole('button', { name: 'Save preferences' }));
    expect(
      await within(form).findByText('Use a mobile number like 03001234567 or +923001234567'),
    ).toBeTruthy();

    fireEvent.change(within(form).getByLabelText('Mobile number'), {
      target: { value: '0300 1234567' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Save preferences' }));
    expect(await within(form).findByText('Notification preferences saved.')).toBeTruthy();
    expect(within(form).getByLabelText('Mobile number').value).toBe('+923001234567');
    const body = bodyOf(callsTo(fetchMock, 'PUT /users/me/preferences')[1]);
    expect(body).toEqual({
      phone: '0300 1234567',
      notificationPreferences: {
        emailUpdates: true,
        emailReminders: true,
        inAppReminders: true,
        whatsappOptIn: true,
        whatsappReminders: true,
      },
    });
  });

  it('confirms a saved number with a WhatsApp code and shows the consent history', async () => {
    const saved = {
      ...prefs,
      phone: '+923001234567',
      phoneVerified: false,
      phoneVerifiedAt: null,
      notificationPreferences: {
        ...prefs.notificationPreferences,
        whatsappOptIn: true,
        whatsappOptInAt: '2026-12-01T05:00:00Z',
      },
    };
    let tries = 0;
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /users/me/preferences': { body: { preferences: saved } },
      'GET /users/me/consents': {
        body: {
          items: [
            {
              id: 'c1',
              action: 'whatsapp_consent_granted',
              label: 'WhatsApp updates switched on',
              at: '2026-12-01T05:00:00Z',
            },
          ],
        },
      },
      'POST /users/me/phone/verification': {
        status: 202,
        body: { verification: { sent: true, channel: 'whatsapp' } },
      },
      'POST /users/me/phone/verify': () => {
        tries += 1;
        if (tries === 1)
          return {
            status: 400,
            body: {
              error: {
                code: 'CODE_INCORRECT',
                message: 'That code is not correct.',
                details: { attemptsLeft: 4 },
              },
            },
          };
        return {
          body: {
            preferences: {
              ...saved,
              phoneVerified: true,
              phoneVerifiedAt: '2026-12-09T06:00:00Z',
            },
          },
        };
      },
    });
    renderApp('/account');
    const form = await screen.findByRole('form', { name: 'Notification preferences' });
    // Phone verification is its own section, next to the preferences it unlocks.
    const phone = screen.getByRole('region', { name: 'Phone verification' });
    expect(within(phone).getByText('Not confirmed')).toBeTruthy();
    expect(within(phone).getByText('+923001234567')).toBeTruthy();
    fireEvent.click(within(phone).getByRole('button', { name: 'Send code on WhatsApp' }));
    const field = await within(phone).findByLabelText('6-digit code');
    fireEvent.change(field, { target: { value: '12a3456' } });
    expect(field.value).toBe('123456');
    fireEvent.click(within(phone).getByRole('button', { name: 'Confirm number' }));
    expect(await within(phone).findByText('That code is not correct. 4 tries left.')).toBeTruthy();
    fireEvent.click(within(phone).getByRole('button', { name: 'Confirm number' }));
    expect(await within(phone).findByText('Confirmed')).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /users/me/phone/verify')[1])).toEqual({
      code: '123456',
    });
    expect(within(form).getByText('Consent history')).toBeTruthy();
    expect(within(form).getByLabelText(/Offers and news on WhatsApp/).checked).toBe(false);
  });

  it('is not shown to vendors', async () => {
    mockApi({ ...signedInVendor });
    renderApp('/vendor/account');
    await screen.findByRole('heading', { name: 'Your profile' });
    expect(screen.queryByRole('form', { name: 'Notification preferences' })).toBeNull();
  });
});

describe('waitlist', () => {
  const entry = (overrides = {}) => ({
    id: 'w1',
    status: 'notified',
    startAt: '2099-01-01T05:00:00.000Z',
    endAt: '2099-01-02T07:00:00.000Z',
    items: [{ name: 'Sony A7 IV', slug: 'sony-a7-iv', quantity: 2 }],
    packages: [],
    selection: { items: [{ equipment: 'sony-a7-iv', quantity: 2 }], packages: [] },
    notifiedAt: '2026-11-25T05:00:00Z',
    notifyCount: 1,
    fulfilledBy: null,
    history: [
      { status: 'waiting', at: '2026-11-24T05:00:00Z', note: 'Joined the waitlist' },
      {
        status: 'notified',
        at: '2026-11-25T05:00:00Z',
        note: 'Requested equipment became available',
      },
    ],
    createdAt: '2026-11-24T05:00:00Z',
    ...overrides,
  });

  it('offers to join the waitlist when the selection is unavailable', async () => {
    seedCart({ items: [CART_ITEM] });
    const fetchMock = mockApi({
      ...signedInCustomer,
      'POST /catalog/quotes': { body: { quote: makeQuote({ available: false }) } },
      'POST /customer/waitlist': { status: 201, body: { entry: entry({ status: 'waiting' }) } },
    });
    renderApp('/rental');
    fireEvent.click(await screen.findByRole('button', { name: 'Notify me when available' }));
    expect(await screen.findByText(/Alert set/)).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /customer/waitlist')[0])).toEqual({
      startAt: `${PERIOD.start}:00+05:00`,
      endAt: `${PERIOD.end}:00+05:00`,
      items: [{ equipment: 'sony-a7-iv', quantity: 2 }],
      packages: [],
      channels: { email: true, whatsapp: false },
    });
  });

  it('asks signed-out visitors to sign in, and explains duplicates', async () => {
    seedCart({ items: [CART_ITEM] });
    mockApi({ 'POST /catalog/quotes': { body: { quote: makeQuote({ available: false }) } } });
    const { unmount } = renderApp('/rental');
    expect(
      await screen.findByRole('link', { name: 'Sign in to get an availability alert' }),
    ).toBeTruthy();
    unmount();

    seedCart({ items: [CART_ITEM] });
    mockApi({
      ...signedInCustomer,
      'POST /catalog/quotes': { body: { quote: makeQuote({ available: false }) } },
      'POST /customer/waitlist': {
        status: 409,
        body: {
          error: {
            code: 'WAITLIST_DUPLICATE',
            message: 'You are already on the waitlist for this selection and period.',
          },
        },
      },
    });
    renderApp('/rental');
    fireEvent.click(await screen.findByRole('button', { name: 'Notify me when available' }));
    expect(await screen.findByText(/already on the waitlist/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View your alerts' })).toBeTruthy();
  });

  it('lists entries, cancels, and restores a notified selection into the rental', async () => {
    let items = [
      entry(),
      entry({
        id: 'w2',
        status: 'waiting',
        items: [{ name: 'Godox Light', slug: 'godox', quantity: 1 }],
        selection: { items: [{ equipment: 'godox', quantity: 1 }], packages: [] },
      }),
    ];
    const fetchMock = mockApi({
      ...signedInCustomer,
      'GET /customer/waitlist': () => ({ body: { items, pagination: pagination(items.length) } }),
      'POST /customer/waitlist/w2/cancel': () => {
        items = items.filter((e) => e.id !== 'w2');
        return { body: { entry: entry({ id: 'w2', status: 'cancelled' }) } };
      },
      'POST /catalog/quotes': { body: { quote: makeQuote() } },
    });
    renderApp('/account/waitlist');
    const rows = await screen.findAllByTestId('waitlist-entry');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('Available — reserve now')).toBeTruthy();
    expect(within(rows[0]).getByText(/Requested equipment became available/)).toBeTruthy();

    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Cancel alert' }));
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Yes, cancel alert' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /customer/waitlist/w2/cancel')).toHaveLength(1),
    );
    await waitFor(() => expect(screen.getAllByTestId('waitlist-entry')).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'Restore selection to rental' }));
    // The rental page re-quotes availability and price before anything is submitted.
    await screen.findByTestId('total-payable');
    const quote = bodyOf(callsTo(fetchMock, 'POST /catalog/quotes').at(-1));
    expect(quote.items).toEqual([{ equipment: 'sony-a7-iv', quantity: 2 }]);
    expect(quote.startAt).toBe('2099-01-01T10:00:00+05:00');
  });
});

describe('vendor automation', () => {
  const status = {
    worker: { enabled: true, intervalSeconds: 5 },
    deliveryOwner: 'express',
    providers: {
      email: {
        provider: 'capture',
        state: 'capture',
        detail: 'Messages are recorded locally; nothing is sent.',
      },
      whatsapp: {
        provider: 'disabled',
        state: 'disabled',
        detail: 'whatsapp delivery is turned off.',
      },
      inApp: { provider: 'rentflow', state: 'active', detail: 'Stored in RentFlow.' },
    },
    n8n: {
      state: 'disabled',
      detail: 'N8N_SERVICE_TOKEN is not set; integration endpoints are off.',
    },
    jobs: { delivered: 3, failed: 1 },
    failedEvents: 0,
    capturedMessages: 3,
  };
  const job = (overrides = {}) => ({
    id: 'j1',
    template: 'reservation_confirmed',
    channel: 'email',
    status: 'failed',
    owner: 'express',
    recipient: { id: 'c1', name: 'Casey Customer', address: 'c•••@example.test' },
    reservation: 'r1',
    reference: 'RF-ABC234',
    provider: 'resend',
    mechanism: 'express',
    environment: 'live',
    deliveryLabel: 'live',
    attemptCount: 1,
    maxAttempts: 6,
    nextAttemptAt: null,
    lastError: { code: 'validation_error', message: 'Invalid `to`', retryable: false },
    attempts: [
      {
        startedAt: '2026-11-25T05:00:00Z',
        owner: 'express',
        outcome: 'permanent',
        provider: 'resend',
        errorCode: 'validation_error',
      },
    ],
    canRetry: true,
    ...overrides,
  });

  it('shows honest provider states, failed jobs and retries them', async () => {
    let jobs = [job()];
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/automation/status': { body: status },
      'GET /vendor/automation/jobs': () => ({
        body: { items: jobs, pagination: pagination(jobs.length) },
      }),
      'POST /vendor/automation/jobs/j1/retry': () => {
        jobs = [job({ status: 'retry', canRetry: false, lastError: null })];
        return { body: { job: jobs[0] } };
      },
    });
    renderApp('/vendor/automation?status=attention');
    expect(await screen.findByText('Capture only — nothing is sent')).toBeTruthy();
    expect(within(screen.getByTestId('provider-WhatsApp')).getByText('Disabled')).toBeTruthy();
    // Nothing is presented as connected when it is only captured or disabled.
    expect(
      within(screen.getByRole('region', { name: 'Integration status' })).queryByText(/connected/i),
    ).toBeNull();

    const row = await screen.findByTestId('job');
    expect(within(row).getByText(/validation_error: Invalid/)).toBeTruthy();
    expect(within(row).getByText(/c•••@example.test/)).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /vendor/automation/jobs/j1/retry')).toHaveLength(1),
    );
    await waitFor(() =>
      expect(within(screen.getByTestId('job')).queryByRole('button', { name: 'Retry' })).toBeNull(),
    );
    const query = Object.fromEntries(
      new URL(callsTo(fetchMock, 'GET /vendor/automation/jobs')[0][0]).searchParams,
    );
    expect(query.status).toBe('attention');
  });

  it('labels the delivery environment and requires confirmation to resend an uncertain job', async () => {
    let jobs = [
      job({
        status: 'uncertain',
        mechanism: 'n8n',
        environment: 'mock',
        deliveryLabel: 'uncertain',
        retryRequiresConfirmation: true,
        lastError: { code: 'TIMEOUT', message: 'No response', retryable: false },
      }),
      job({
        id: 'j2',
        status: 'delivered',
        canRetry: false,
        mechanism: 'n8n',
        environment: 'mock',
        deliveryLabel: 'mock',
        lastError: null,
      }),
    ];
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/automation/status': { body: status },
      'GET /vendor/automation/jobs': () => ({
        body: { items: jobs, pagination: pagination(jobs.length) },
      }),
      'POST /vendor/automation/jobs/j1/retry': () => {
        jobs = [job({ status: 'retry', canRetry: false, lastError: null, deliveryLabel: null })];
        return { body: { job: jobs[0] } };
      },
    });
    renderApp('/vendor/automation?status=all');
    const rows = await screen.findAllByTestId('job');
    expect(within(rows[0]).getByTestId('delivery-label').textContent).toBe(
      'Uncertain outcome · n8n',
    );
    expect(within(rows[1]).getByTestId('delivery-label').textContent).toBe(
      'Mock provider (not sent) · n8n',
    );
    expect(screen.queryByText(/Live provider/)).toBeNull();

    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Retry' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm resend' });
    expect(dialog.textContent).toMatch(/may already have reached the recipient/);
    // Explicit acknowledgement is required before the resend can be confirmed.
    const send = within(dialog).getByRole('button', { name: 'Send again anyway' });
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(callsTo(fetchMock, 'POST /vendor/automation/jobs/j1/retry')).toHaveLength(0);
    fireEvent.click(
      within(dialog).getByLabelText('I understand this may send a duplicate message'),
    );
    fireEvent.click(send);
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /vendor/automation/jobs/j1/retry')).toHaveLength(1),
    );
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/automation/jobs/j1/retry')[0])).toEqual({
      confirmPossibleDuplicate: true,
    });
  });

  it('resolves an uncertain job without resending, and shows health with a pause control', async () => {
    let jobs = [
      job({
        status: 'uncertain',
        canResolve: true,
        retryRequiresConfirmation: true,
        lastError: { code: 'TIMEOUT', message: 'No response', retryable: false },
      }),
    ];
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/automation/status': { body: status },
      'GET /vendor/automation/jobs': () => ({
        body: { items: jobs, pagination: pagination(jobs.length) },
      }),
      'POST /vendor/automation/jobs/j1/resolve': () => {
        jobs = [job({ status: 'delivered', canRetry: false, canResolve: false, lastError: null })];
        return { body: { job: jobs[0] } };
      },
      'GET /vendor/automation/health': {
        body: {
          control: {
            deliveryOwner: 'n8n',
            eventRouting: 'n8n',
            paused: false,
            pauseReason: null,
            channels: {
              email: { paused: false, deliverable: true, blockedReason: null },
              whatsapp: { paused: false, deliverable: false, blockedReason: 'QUIET_HOURS' },
            },
            quietHours: { enabled: true, start: '21:00', end: '09:00', active: true },
            pacing: { whatsapp: { minIntervalSeconds: 30, maxPerHour: 40, maxPerDay: 200 } },
            recipientLimits: { email: { perDay: 10 }, whatsapp: { perDay: 5 } },
          },
          snapshots: [
            {
              kind: 'provider',
              name: 'waha',
              state: 'healthy',
              detail: 'session WORKING (live)',
              checkedAt: '2026-12-09T05:00:00Z',
              stale: false,
            },
          ],
          schedules: { reminders: 'n8n', waitlist: 'rentflow-fallback' },
          live: {
            email: { enabled: false, testRecipients: 0 },
            whatsapp: { enabled: true, testRecipients: 1 },
          },
          attention: { uncertain: 1 },
        },
      },
      'POST /vendor/automation/control/pause': { body: { control: {} } },
    });
    renderApp('/vendor/automation?status=attention');
    const row = await screen.findByTestId('job');
    fireEvent.click(within(row).getByRole('button', { name: 'Resolve' }));
    const dialog = await screen.findByRole('dialog', { name: 'Resolve uncertain message' });
    expect(dialog.textContent).toMatch(/Neither choice sends anything/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'It arrived' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /vendor/automation/jobs/j1/resolve')).toHaveLength(1),
    );
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/automation/jobs/j1/resolve')[0])).toEqual({
      resolution: 'received',
    });
    expect(callsTo(fetchMock, 'POST /vendor/automation/jobs/j1/retry')).toHaveLength(0);

    fireEvent.click(screen.getByRole('tab', { name: 'Health and controls' }));
    expect(await screen.findByText('Quiet hours')).toBeTruthy();
    expect(screen.getByText('RentFlow (n8n not reporting)')).toBeTruthy();
    expect(screen.getByText(/WhatsApp on \(1 test numbers\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Pause all/ }));
    const pause = await screen.findByRole('dialog', { name: 'Pause all delivery' });
    fireEvent.click(within(pause).getByRole('button', { name: 'Pause' }));
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /vendor/automation/control/pause')).toHaveLength(1),
    );
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/automation/control/pause')[0])).toEqual({
      channel: 'all',
      paused: true,
    });
  });

  it('shows captured messages labelled as not sent', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/automation/status': { body: status },
      'GET /vendor/automation/captured': {
        body: {
          items: [
            {
              id: 'c1',
              job: 'j1',
              channel: 'email',
              to: 'c•••@example.test',
              subject: 'Reservation RF-ABC234 confirmed',
              text: 'Hello Casey',
              template: 'reservation_confirmed',
              createdAt: '2026-11-25T05:00:00Z',
            },
          ],
          pagination: pagination(1),
        },
      },
    });
    renderApp('/vendor/automation?tab=captured');
    expect(await screen.findByText(/No email or WhatsApp message left this computer/)).toBeTruthy();
    expect(screen.getByTestId('captured').textContent).toMatch(/Reservation RF-ABC234 confirmed/);
  });

  it('saves reminder settings with the loaded version and reports conflicts', async () => {
    const settings = {
      version: 2,
      reminders: {
        pickupReminders: true,
        pickupHoursBefore: 24,
        returnReminders: true,
        returnHoursBefore: 24,
        overdueReminders: true,
        overdueRepeatHours: 24,
        missedPickupAlerts: true,
        missedPickupMinutes: 60,
        settlementReminders: true,
        settlementRepeatHours: 24,
        maxDelayMinutes: 180,
      },
      waitlist: { cooldownHours: 12, maxNotificationsPerRun: 50 },
    };
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/automation/status': { body: status },
      'GET /vendor/automation/settings': { body: { settings } },
      'PUT /vendor/automation/settings': {
        status: 409,
        body: {
          error: {
            code: 'SETTINGS_CHANGED',
            message: 'The settings were changed by someone else. Reload and try again.',
          },
        },
      },
    });
    renderApp('/vendor/automation?tab=reminders');
    const form = await screen.findByRole('form', { name: 'Reminder settings' });
    fireEvent.change(within(form).getByLabelText('Hours before pickup'), {
      target: { value: '12' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Save reminder settings' }));
    expect(await within(form).findByText(/changed by someone else/)).toBeTruthy();
    const body = bodyOf(callsTo(fetchMock, 'PUT /vendor/automation/settings')[0]);
    expect(body.version).toBe(2);
    expect(body.reminders.pickupHoursBefore).toBe(12);
  });
});
