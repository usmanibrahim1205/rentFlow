import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { callsTo, customerUser, mockApi, UNAUTHENTICATED, vendorUser } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeEach(() => resetCsrfToken());

const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const bodyOf = (call) => JSON.parse(call[1].body);

describe('session restoration', () => {
  it('restores the signed-in user from the server on load', async () => {
    const fetchMock = mockApi({ 'GET /auth/me': { body: { user: customerUser } } });
    renderApp('/');

    // Phase 9B: the signed-in customer's name opens the account menu.
    expect(await screen.findByRole('button', { name: /Casey Customer/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    // The session is identified by the cookie only: no token in storage.
    // (sessionStorage only holds the anonymous rental selection.)
    expect(callsTo(fetchMock, 'GET /auth/me')[0][1].credentials).toBe('include');
    expect(localStorage.length).toBe(0);
    const stored = Object.keys(sessionStorage);
    expect(stored.filter((key) => key !== 'rentflow.rental')).toEqual([]);
    expect(sessionStorage.getItem('rentflow.rental') ?? '').not.toMatch(/token|jwt|session|csrf/i);
  });

  it('treats a 401 as signed out', async () => {
    mockApi({ 'GET /auth/me': UNAUTHENTICATED });
    renderApp('/');

    // Header actions (the footer repeats them, so look in the banner).
    const header = await screen.findByRole('banner');
    expect(await within(header).findByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(within(header).getByRole('link', { name: 'Create account' })).toBeTruthy();
  });
});

describe('customer sign-in', () => {
  it('signs in through the API with a CSRF token and returns to the requested page', async () => {
    let signedIn = false;
    const fetchMock = mockApi({
      'GET /auth/me': () => (signedIn ? { body: { user: customerUser } } : UNAUTHENTICATED),
      'POST /auth/login': () => {
        signedIn = true;
        return { body: { user: customerUser } };
      },
    });
    const { router } = renderApp('/account');

    await screen.findByRole('heading', { name: 'Sign in' });
    type('Email', 'casey@example.test');
    type('Password', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'Your profile' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/account');

    const [loginCall] = callsTo(fetchMock, 'POST /auth/login');
    expect(bodyOf(loginCall)).toEqual({
      email: 'casey@example.test',
      password: 'correct horse battery',
      portal: 'customer',
    });
    expect(loginCall[1].headers['X-CSRF-Token']).toBe('test-csrf-token');
    expect(loginCall[1].credentials).toBe('include');
  });

  it('shows the server’s generic error for wrong credentials', async () => {
    mockApi({
      'POST /auth/login': {
        status: 401,
        body: { error: { code: 'INVALID_CREDENTIALS', message: 'Incorrect email or password' } },
      },
    });
    renderApp('/login');

    await screen.findByRole('heading', { name: 'Sign in' });
    type('Email', 'casey@example.test');
    type('Password', 'wrong');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Incorrect email or password');
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });

  it('validates input before calling the API', async () => {
    const fetchMock = mockApi();
    renderApp('/login');

    await screen.findByRole('heading', { name: 'Sign in' });
    type('Email', 'not-an-email');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Enter a valid email address')).toBeTruthy();
    expect(screen.getByText('Password is required')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /auth/login')).toHaveLength(0);
  });

  it('retries once with a fresh CSRF token when the cached one is stale', async () => {
    let attempts = 0;
    const fetchMock = mockApi({
      'POST /auth/login': () => {
        attempts += 1;
        return attempts === 1
          ? { status: 403, body: { error: { code: 'CSRF_INVALID', message: 'Invalid' } } }
          : { body: { user: customerUser } };
      },
    });
    renderApp('/login');

    await screen.findByRole('heading', { name: 'Sign in' });
    type('Email', 'casey@example.test');
    type('Password', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'Your profile' })).toBeTruthy();
    expect(attempts).toBe(2);
    expect(callsTo(fetchMock, 'GET /auth/csrf')).toHaveLength(2);
  });
});

describe('vendor sign-in', () => {
  it('signs in through the vendor portal form', async () => {
    const fetchMock = mockApi({ 'POST /auth/login': { body: { user: vendorUser } } });
    const { router } = renderApp('/vendor/login');

    await screen.findByRole('heading', { name: 'Staff sign in' });
    type('Email', 'val@example.test');
    type('Password', 'vendor password 123');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'Today’s operations' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/vendor');
    expect(bodyOf(callsTo(fetchMock, 'POST /auth/login')[0]).portal).toBe('vendor');
  });
});

describe('registration', () => {
  it('creates a customer account and lands on the account page', async () => {
    const fetchMock = mockApi({
      'POST /auth/register': { status: 201, body: { user: customerUser } },
    });
    const { router } = renderApp('/register');

    await screen.findByRole('heading', { name: 'Create your account' });
    type('Full name', 'Casey Customer');
    type('Email', 'casey@example.test');
    type('Password', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('heading', { name: 'Your profile' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/account');
    // No role is ever sent: the server decides it.
    expect(bodyOf(callsTo(fetchMock, 'POST /auth/register')[0])).toEqual({
      fullName: 'Casey Customer',
      email: 'casey@example.test',
      password: 'correct horse battery',
    });
  });

  it('shows field errors from the server', async () => {
    mockApi({
      'POST /auth/register': {
        status: 422,
        body: {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed',
            details: [{ location: 'body', path: 'email', message: 'Enter a valid email address' }],
          },
        },
      },
    });
    renderApp('/register');

    await screen.findByRole('heading', { name: 'Create your account' });
    type('Full name', 'Casey Customer');
    type('Email', 'casey@example.test');
    type('Password', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText('Enter a valid email address')).toBeTruthy();
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true');
  });

  it('reports an email that is already registered', async () => {
    mockApi({
      'POST /auth/register': {
        status: 409,
        body: {
          error: {
            code: 'EMAIL_IN_USE',
            message: 'An account with this email address already exists',
          },
        },
      },
    });
    renderApp('/register');

    await screen.findByRole('heading', { name: 'Create your account' });
    type('Full name', 'Casey Customer');
    type('Email', 'casey@example.test');
    type('Password', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/already exists/);
  });
});

describe('signed-in users', () => {
  it('can sign out', async () => {
    const fetchMock = mockApi({
      'GET /auth/me': { body: { user: customerUser } },
      'POST /auth/logout': { status: 204 },
    });
    const { router } = renderApp('/account');

    await screen.findByRole('heading', { name: 'Your profile' });
    // Sign out lives in the account menu (Phase 9B customer shell).
    fireEvent.click(screen.getByRole('button', { name: /Casey Customer/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));

    expect(
      await within(screen.getByRole('banner')).findByRole('link', { name: 'Sign in' }),
    ).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
    expect(callsTo(fetchMock, 'POST /auth/logout')[0][1].headers['X-CSRF-Token']).toBeTruthy();
  });

  it('can update their profile', async () => {
    const fetchMock = mockApi({
      'GET /auth/me': { body: { user: customerUser } },
      'PATCH /users/me': (init) => ({
        body: { user: { ...customerUser, fullName: JSON.parse(init.body).fullName } },
      }),
    });
    renderApp('/account');

    await screen.findByRole('heading', { name: 'Your profile' });
    expect(screen.getByText('casey@example.test')).toBeTruthy();
    type('Full name', 'Casey Renter');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    // (The profile page also has a notification-preferences section with its own status.)
    expect((await screen.findByText('Profile updated.')).getAttribute('role')).toBe('status');
    const header = screen.getByRole('banner');
    await waitFor(() => expect(within(header).getByText('Casey Renter')).toBeTruthy());
    expect(bodyOf(callsTo(fetchMock, 'PATCH /users/me')[0])).toEqual({ fullName: 'Casey Renter' });
  });

  it('is redirected away from the sign-in page', async () => {
    mockApi({ 'GET /auth/me': { body: { user: vendorUser } } });
    const { router } = renderApp('/login');

    await screen.findByRole('heading', { name: 'Today’s operations' });
    expect(router.state.location.pathname).toBe('/vendor');
  });
});
