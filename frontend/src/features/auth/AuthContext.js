import { createContext, useContext } from 'react';

export const AuthContext = createContext(null);

/**
 * Current authentication state:
 *   status: 'loading' | 'authenticated' | 'unauthenticated'
 *   user:   the signed-in user (from the server) or null
 * plus login / register / logout / updateProfile actions.
 */
export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}

/** Where a signed-in user lands by default. */
export function homePathFor(user) {
  return user?.role === 'vendor' ? '/vendor' : '/account';
}
