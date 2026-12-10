import { useCallback, useEffect, useMemo, useState } from 'react';
import { resetCsrfToken } from '../../lib/api/client.js';
import { authApi } from './auth.api.js';
import { AuthContext } from './AuthContext.js';

/**
 * Holds who is signed in. The user object always comes from the API; nothing
 * about the session is stored in the browser beyond the HTTP-only cookie.
 */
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

  // Session restoration: ask the server who the cookie belongs to.
  useEffect(() => {
    const controller = new AbortController();
    authApi
      .me({ signal: controller.signal })
      .then(({ user }) => setUser(user))
      .catch(() => {
        // 401 (signed out) or the API is unreachable: treat as signed out.
        if (!controller.signal.aborted) setUser(null);
      });
    return () => controller.abort();
  }, [setUser]);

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
    () => ({ ...state, login, register, logout, updateProfile, refresh }),
    [state, login, register, logout, updateProfile, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
