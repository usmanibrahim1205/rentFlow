import { useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { authApi } from '../auth.api.js';

/**
 * Google sign-in data and actions (Batch A), kept apart from presentation so a future
 * redesign can reuse them. The browser never sees a Google token: the API starts the
 * attempt (state, nonce and PKCE stay server-side) and returns Google's URL, then
 * Google redirects back to the API, which redirects here.
 */

/** Messages for `?google_error=<code>` on the sign-in and account pages. */
export const GOOGLE_ERROR_MESSAGES = Object.freeze({
  cancelled: 'Google sign-in was cancelled. Nothing was changed.',
  expired: 'That Google sign-in expired or was already used. Please try again.',
  failed: 'Google sign-in did not work. Please try again, or use your email and password.',
  email_unverified: 'Google has not verified the email address of that Google account.',
  account_exists:
    'An account already uses this email address. Sign in with your password, then link Google from your profile.',
  unavailable: 'This account cannot sign in with Google.',
  already_linked: 'That Google account is already linked to another RentFlow account.',
  different_google: 'A different Google account is already linked to your account.',
  session_changed: 'Your session changed while linking. Sign in and try again.',
});

export function googleErrorMessage(code) {
  if (!code) return '';
  return GOOGLE_ERROR_MESSAGES[code] ?? GOOGLE_ERROR_MESSAGES.failed;
}

/** Whether the API has Google sign-in configured (hidden when it does not). */
export function useGoogleAvailability() {
  const query = useQuery({
    queryKey: ['auth', 'providers'],
    queryFn: ({ signal }) => authApi.providers({ signal }),
    staleTime: 5 * 60 * 1000,
  });
  return Boolean(query.data?.google?.enabled);
}

/** `start({ intent, returnTo, currentPassword })` → navigates to Google, or sets `error`. */
export function useStartGoogle({ navigate = (url) => window.location.assign(url) } = {}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const start = useCallback(
    async (options) => {
      setPending(true);
      setError(null);
      try {
        const { url } = await authApi.startGoogle(options);
        // Only ever Google's own authorization endpoint.
        if (new URL(url).origin !== 'https://accounts.google.com')
          throw new Error('Unexpected URL');
        navigate(url);
        return true;
      } catch (caught) {
        setError(caught);
        setPending(false);
        return false;
      }
    },
    [navigate],
  );
  return { start, pending, error };
}
