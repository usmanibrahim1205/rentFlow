import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '../auth/AuthContext.js';
import { catalogApi } from '../catalog/catalog.api.js';
import { rentalApi } from '../rental/rental.api.js';
import { recentApi } from './browsing.api.js';
import {
  addGuestRecent,
  clearGuestRecent,
  readGuestRecent,
  removeGuestRecent,
  subscribeGuestRecent,
} from './browsingStorage.js';

/** Prefix for invalidation; each account's history lives under `recentKey(userId)`. */
export const RECENT_KEY = ['browsing', 'recent'];
export const recentKey = (userId) => [...RECENT_KEY, userId ?? 'none'];
const EMPTY = [];

/**
 * Records a legitimate view of a listing's detail page, once it has loaded (`ready`).
 * Signed-in customer → their account; guest → this browser only; vendor → nothing.
 */
export function useRecordView(kind, slug, ready) {
  const { status, user } = useAuth();
  const queryClient = useQueryClient();
  const role = user?.role;
  useEffect(() => {
    if (!ready || !slug || status === 'loading') return;
    if (status === 'authenticated') {
      if (role !== 'customer') return;
      recentApi
        .record(kind, slug)
        .then(() => queryClient.invalidateQueries({ queryKey: RECENT_KEY }))
        .catch(() => {}); // history is a convenience; a failure never disturbs the page
      return;
    }
    addGuestRecent(kind, slug);
  }, [ready, kind, slug, status, role, queryClient]);
}

/** A public detail payload in the same shape as a catalogue summary card. */
async function resolveGuestEntry(entry, signal) {
  try {
    if (entry.kind === 'equipment') {
      const { equipment } = await catalogApi.equipment(entry.slug, { signal });
      return {
        kind: 'equipment',
        viewedAt: entry.viewedAt,
        listing: {
          ...equipment,
          primaryImage: equipment.primaryImage ?? equipment.images?.[0] ?? null,
        },
      };
    }
    const { package: pkg } = await rentalApi.package(entry.slug, { signal });
    return { kind: 'package', viewedAt: entry.viewedAt, listing: pkg };
  } catch (error) {
    // No longer published: forget it rather than show a stale card.
    if (error?.status === 404) removeGuestRecent(entry.kind, entry.slug);
    return null;
  }
}

/**
 * Recently viewed listings with current catalogue data, newest first:
 * `{ items: [{ kind, viewedAt, listing }], status, clear() }`.
 */
export function useRecentlyViewed({ limit = 8 } = {}) {
  const { status: authStatus, user } = useAuth();
  const queryClient = useQueryClient();
  const isCustomer = authStatus === 'authenticated' && user?.role === 'customer';
  const isGuest = authStatus === 'unauthenticated';
  const guest = useSyncExternalStore(subscribeGuestRecent, readGuestRecent, () => EMPTY);
  const guestSlice = isGuest ? guest.slice(0, limit) : EMPTY;

  const account = useQuery({
    queryKey: recentKey(user?.id),
    queryFn: ({ signal }) => recentApi.list({ signal }),
    enabled: isCustomer,
  });
  const guestQuery = useQuery({
    queryKey: ['browsing', 'guest-recent', guestSlice.map((e) => `${e.kind}:${e.slug}`).join(',')],
    queryFn: async ({ signal }) =>
      (await Promise.all(guestSlice.map((e) => resolveGuestEntry(e, signal)))).filter(Boolean),
    enabled: isGuest && guestSlice.length > 0,
  });

  const clear = useCallback(async () => {
    if (isCustomer) {
      await recentApi.clear();
      queryClient.setQueryData(recentKey(user?.id), (old) => ({ ...(old ?? {}), items: [] }));
    } else {
      clearGuestRecent();
    }
  }, [isCustomer, queryClient, user?.id]);

  if (isCustomer) {
    return {
      items: (account.data?.items ?? EMPTY).slice(0, limit),
      status: account.isPending ? 'loading' : account.isError ? 'error' : 'success',
      clear,
    };
  }
  if (isGuest && guestSlice.length > 0) {
    return {
      items: guestQuery.data ?? EMPTY,
      status: guestQuery.isPending ? 'loading' : guestQuery.isError ? 'error' : 'success',
      clear,
    };
  }
  return { items: EMPTY, status: authStatus === 'loading' ? 'loading' : 'success', clear };
}
