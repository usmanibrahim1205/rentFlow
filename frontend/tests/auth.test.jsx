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

    const header = await screen.findByRole('banner');
    fireEvent.click(within(header).getByRole('button', { name: 'Profile' }));
    expect(within(header).getByRole('menuitem', { name: 'Sign in' })).toBeTruthy();
    expect(within(header).getByRole('menuitem', { name: 'Create account' })).toBeTruthy();
  });
});

describe('session check resilience (Batch F closure)', () => {
  it('a rate-limited session check is retried, not treated as a sign-out', async () => {
    let calls = 0;
    const fetchMock = mockApi({
      'GET /auth/me': () => {
        calls += 1;
        return calls === 1
          ? { status: 429, body: { error: { code: 'RATE_LIMITED', message: 'Too many requests' } } }
          : { body: { user: customerUser } };
      },
    });
    const { router } = renderApp('/account');
    await waitFor(() => expect(router.state.location.pathname).toBe('/account'), {
      timeout: 4000,
    });
    expect(
      (await screen.findAllByText(customerUser.fullName, {}, { timeout: 4000 })).length,
    ).toBeGreaterThan(0);
    expect(callsTo(fetchMock, 'GET /auth/me').length).toBe(2);
    expect(router.state.location.pathname).not.toBe('/login');
  });

  it('a server that keeps failing shows a retry, never the sign-in page', async () => {
    let healthy = false;
    mockApi({
      'GET /auth/me': () =>
        healthy
          ? { body: { user: customerUser } }
          : { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'Restarting' } } },
    });
    const { router } = renderApp('/account');
    const alert = await screen.findByRole('alert', {}, { timeout: 8000 });
    expect(alert.textContent).toMatch(/Could not load your session/);
    expect(router.state.location.pathname).toBe('/account');

    healthy = true;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect((await screen.findAllByText(customerUser.fullName)).length).toBeGreaterThan(0);
    expect(router.state.location.pathname).toBe('/account');
  }, 15_000);
});

describe('customer sign-in', () => {
  it('swaps the account form in one auth screen and returns to the storefront', async () => {
    mockApi();
    const { router } = renderApp('/login');

    const slideshow = await screen.findByRole('complementary', { name: 'Renting with RentFlow' });
    const scene = within(slideshow).getByRole('button', { name: 'Show film studio camera rig' });
    fireEvent.click(scene);
    expect(scene.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('banner')).toBeNull();

    fireEvent.click(await screen.findByRole('link', { name: 'Create an account' }));
    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Renting with RentFlow' })).toBe(slideshow);
    expect(scene.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('link', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Renting with RentFlow' })).toBe(slideshow);

    fireEvent.click(within(slideshow).getByRole('link', { name: 'Back to storefront' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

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

    await screen.findByRole('heading', { name: 'Welcome back' });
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

    await screen.findByRole('heading', { name: 'Welcome back' });
    type('Email', 'casey@example.test');
    type('Password', 'wrong');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Incorrect email or password');
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeTruthy();
  });

  it('validates input before calling the API', async () => {
    const fetchMock = mockApi();
    renderApp('/login');

    await screen.findByRole('heading', { name: 'Welcome back' });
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

    await screen.findByRole('heading', { name: 'Welcome back' });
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

    const header = within(screen.getByRole('banner'));
    fireEvent.click(await header.findByRole('button', { name: 'Profile' }));
    expect(header.getByRole('menuitem', { name: 'Sign in' })).toBeTruthy();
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
    fireEvent.click(screen.getByRole('button', { name: 'Edit your name' }));
    type('Full name', 'Casey Renter');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    // (The profile page also has a notification-preferences section with its own status.)
    expect((await screen.findByText('Profile updated.')).getAttribute('role')).toBe('status');
    const header = screen.getByRole('banner');
    expect(
      await within(header).findByRole('button', { name: 'Profile for Casey Renter' }),
    ).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'PATCH /users/me')[0])).toEqual({ fullName: 'Casey Renter' });
  });

  it('is redirected away from the sign-in page', async () => {
    mockApi({ 'GET /auth/me': { body: { user: vendorUser } } });
    const { router } = renderApp('/login');

    await screen.findByRole('heading', { name: 'Today’s operations' });
    expect(router.state.location.pathname).toBe('/vendor');
  });
});
