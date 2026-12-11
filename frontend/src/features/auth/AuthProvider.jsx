import { useCallback, useEffect, useMemo, useState } from 'react';
import { resetCsrfToken } from '../../lib/api/client.js';
import { authApi } from './auth.api.js';
import { AuthContext } from './AuthContext.js';

/**
 * Holds who is signed in. The user object always comes from the API; nothing
 * about the session is stored in the browser beyond the HTTP-only cookie.
 */
/**
 * Batch F closure: only a 401 means "signed out". A rate limit (429), a restarting API (5xx) or
 * a dropped connection says nothing about the session, so the check is retried and, if it
 * keeps failing, reported as `unavailable` (the session cookie stays untouched).
 */
const RESTORE_RETRY_DELAYS_MS = [1000, 3000];

const pause = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

/** Asks the server who the cookie belongs to; reports `onUser(user | null)` or `onUnavailable`. */
async function restoreSession({ signal, onUser, onUnavailable }) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const { user } = await authApi.me({ signal });
      if (!signal?.aborted) onUser(user);
      return;
    } catch (error) {
      if (signal?.aborted) return;
      if (error.status === 401) {
        onUser(null);
        return;
      }
      if (attempt >= RESTORE_RETRY_DELAYS_MS.length) {
        onUnavailable(error);
        return;
      }
      await pause(RESTORE_RETRY_DELAYS_MS[attempt], signal);
      if (signal?.aborted) return;
    }
  }
}

export default function AuthProvider({ children }) {
  // `signedOut` is true when the user ended the session themselves, so route
  // guards can send them home instead of to a sign-in page.
  const [state, setState] = useState({ status: 'loading', user: null, signedOut: false });

  const setUser = useCallback((user) => {
    setState({
      status: user ? 'authenticated' : 'unauthenticated',
      user: user ?? null,
      signedOut: false,
    });
  }, []);

  const unavailable = useCallback(
    (error) => setState({ status: 'unavailable', user: null, signedOut: false, error }),
    [],
  );

  // Session restoration: ask the server who the cookie belongs to.
  useEffect(() => {
    const controller = new AbortController();
    restoreSession({ signal: controller.signal, onUser: setUser, onUnavailable: unavailable });
    return () => controller.abort();
  }, [setUser, unavailable]);

  /** "Try again" after the session check could not reach the server. */
  const retrySession = useCallback(() => {
    setState((current) => ({ ...current, status: 'loading' }));
    return restoreSession({ onUser: setUser, onUnavailable: unavailable });
  }, [setUser, unavailable]);

  const login = useCallback(
    async (credentials) => {
      const { user } = await authApi.login(credentials);
      resetCsrfToken(); // the server rotated it
      setUser(user);
      return user;
    },
    [setUser],
  );

  const register = useCallback(
    async (details) => {
      const { user } = await authApi.register(details);
      resetCsrfToken();
      setUser(user);
      return user;
    },
    [setUser],
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      resetCsrfToken();
      setState({ status: 'unauthenticated', user: null, signedOut: true });
    }
  }, []);

  const updateProfile = useCallback(
    async (changes) => {
      try {
        const { user } = await authApi.updateProfile(changes);
        setUser(user);
        return user;
      } catch (error) {
        if (error.status === 401) setUser(null); // session ended elsewhere
        throw error;
      }
    },
    [setUser],
  );

  // Re-reads the user after an account-security change (verified e-mail, e-mail change).
  const refresh = useCallback(async () => {
    try {
      const { user } = await authApi.me();
      setUser(user);
      return user;
    } catch (error) {
      if (error.status === 401) setUser(null);
      return null;
    }
  }, [setUser]);

  const value = useMemo(
    () => ({ ...state, login, register, logout, updateProfile, refresh, retrySession }),
    [state, login, register, logout, updateProfile, refresh, retrySession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
