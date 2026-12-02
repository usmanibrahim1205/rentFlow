import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useAuth } from '../features/auth/AuthContext.js';

/**
 * TanStack Query client for the whole app.
 *
 * - `staleTime: 0`: a page always asks the API again when it mounts, so it never
 *   relies on old data after a change made elsewhere; cached data is shown at once
 *   while that request runs instead of an empty loading state.
 * - `retry: false`: the API's answer (including errors) is shown as is, as before;
 *   a failed request is retried only when the user asks (the "Try again" actions).
 */
export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 0, retry: false },
      mutations: { retry: false },
    },
  });
}

/**
 * Cached API data belongs to the signed-in account: when a different user signs in
 * or the user signs out, everything cached so far is dropped.
 */
export function useClearQueriesOnUserChange() {
  const queryClient = useQueryClient();
  const { status, user } = useAuth();
  const owner = status === 'loading' ? undefined : (user?.id ?? null);
  const previous = useRef(owner);

  useEffect(() => {
    if (owner === undefined) return;
    if (previous.current !== undefined && previous.current !== owner) queryClient.clear();
    previous.current = owner;
  }, [owner, queryClient]);
}
