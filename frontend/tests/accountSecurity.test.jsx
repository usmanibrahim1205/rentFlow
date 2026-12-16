import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { callsTo, customerUser, mockApi, UNAUTHENTICATED } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

/** Milestone A screens: forgot / reset password, e-mail confirmation, account security. */

beforeEach(() => resetCsrfToken());

const TOKEN = 'A'.repeat(20) + 'b'.repeat(23);
const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const bodyOf = (call) => JSON.parse(call[1].body);
const GENERIC =
  'If an account uses that email address, we have sent it a link to reset the password. The link expires soon and can be used once.';

describe('forgot password', () => {
  it('is linked from sign-in and shows the server’s generic answer', async () => {
    const fetchMock = mockApi({
      'POST /auth/password/forgot': { status: 202, body: { message: GENERIC } },
    });
    const { router } = renderApp('/login');
    fireEvent.click(await screen.findByRole('link', { name: 'Forgot your password?' }));
    await screen.findByRole('heading', { name: 'Forgot your password?' });
    expect(router.state.location.pathname).toBe('/forgot-password');
    expect(screen.getByRole('complementary', { name: 'Account recovery' })).toBeTruthy();
    expect(screen.queryByRole('banner')).toBeNull();

    type('Email', 'casey@example.test');
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByText(GENERIC)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Check your email' })).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /auth/password/forgot')[0])).toEqual({
      email: 'casey@example.test',
    });
  });

  it('validates the address before calling the API', async () => {
    const fetchMock = mockApi();
    renderApp('/forgot-password');
    await screen.findByRole('heading', { name: 'Forgot your password?' });
    type('Email', 'not-an-email');
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByText('Enter a valid email address')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /auth/password/forgot')).toHaveLength(0);
  });
});

describe('reset password', () => {
  it('reads the token from the fragment, removes it from the URL and resets once', async () => {
    const fetchMock = mockApi({
      'POST /auth/password/reset/check': { body: { valid: true } },
      'POST /auth/password/reset': { body: { reset: true } },
    });
    const { router } = renderApp(`/reset-password#token=${TOKEN}`);
    await screen.findByLabelText('New password');
    await waitFor(() => expect(router.state.location.hash).toBe(''));
    expect(bodyOf(callsTo(fetchMock, 'POST /auth/password/reset/check')[0])).toEqual({
      token: TOKEN,
    });

    type('New password', 'a new password 1');
    type('Confirm new password', 'something else');
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('The passwords do not match')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /auth/password/reset')).toHaveLength(0);

    type('Confirm new password', 'a new password 1');
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText(/every device was signed out/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Password updated' })).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Account recovery' })).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /auth/password/reset')[0])).toEqual({
      token: TOKEN,
      password: 'a new password 1',
    });
  });

  it('explains an expired link and offers a new one', async () => {
    mockApi({
      'POST /auth/password/reset/check': { body: { valid: false, reason: 'TOKEN_EXPIRED' } },
    });
    renderApp(`/reset-password#token=${TOKEN}`);
    expect(await screen.findByText('This reset link has expired.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Request a new reset link' })).toBeTruthy();
    expect(screen.queryByLabelText('New password')).toBeNull();
  });

  it('treats a link without a token as invalid', async () => {
    const fetchMock = mockApi();
    renderApp('/reset-password');
    expect(await screen.findByText('This reset link is not valid.')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /auth/password/reset/check')).toHaveLength(0);
  });
});

describe('e-mail confirmation', () => {
  it('confirms from the link once', async () => {
    const fetchMock = mockApi({
      'POST /auth/email/verify': {
        body: { verified: true, email: 'casey@example.test', changed: false },
      },
    });
    renderApp(`/verify-email#token=${TOKEN}`);
    expect(await screen.findByText('casey@example.test is confirmed.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Email verified' })).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /auth/email/verify')).toHaveLength(1);
    expect(bodyOf(callsTo(fetchMock, 'POST /auth/email/verify')[0])).toEqual({ token: TOKEN });
  });

  it('shows the server’s reason for a used link', async () => {
    mockApi({
      'GET /auth/me': UNAUTHENTICATED,
      'POST /auth/email/verify': {
        status: 400,
        body: { error: { code: 'TOKEN_USED', message: 'This link has already been used.' } },
      },
    });
    renderApp(`/verify-email#token=${TOKEN}`);
    expect(await screen.findByText('This link has already been used.')).toBeTruthy();
  });
});

describe('account email and password', () => {
  it('shows an unconfirmed address and sends a new link, explaining the cooldown', async () => {
    let calls = 0;
    const fetchMock = mockApi({
      'GET /auth/me': { body: { user: { ...customerUser, emailVerifiedAt: null } } },
      'POST /auth/email/verification': () => {
        calls += 1;
        return calls === 1
          ? { status: 202, body: { verification: { expiresAt: '2026-12-10T00:00:00Z' } } }
          : {
              status: 429,
              body: {
                error: {
                  code: 'CHALLENGE_COOLDOWN',
                  message: 'Please wait',
                  details: { retryAfterSeconds: 42 },
                },
              },
            };
      },
    });
    renderApp('/account');
    expect(await screen.findByText('Not confirmed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send a new link' }));
    expect(
      await screen.findByText('We sent a new confirmation link to casey@example.test.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send a new link' }));
    expect(await screen.findByText('Please wait 42 seconds before asking again.')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /auth/email/verification')).toHaveLength(2);
  });

  it('changes the address only after confirmation (pending state shown)', async () => {
    let pendingEmail = null;
    const fetchMock = mockApi({
      'GET /auth/me': () => ({
        body: { user: { ...customerUser, emailVerifiedAt: '2026-11-02T00:00:00Z', pendingEmail } },
      }),
      'POST /auth/email/change': (init) => {
        pendingEmail = JSON.parse(init.body).email;
        return { status: 202, body: { pendingEmail, verification: {} } };
      },
    });
    renderApp('/account');
    expect(await screen.findByText('Confirmed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change email address' }));
    type('New email address', 'new@example.test');
    type('Current password', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    expect(await screen.findByText('Waiting for you to confirm new@example.test')).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /auth/email/change')[0])).toEqual({
      email: 'new@example.test',
      currentPassword: 'correct horse battery',
    });
  });
});
