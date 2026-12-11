import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { useToast } from '../../components/ui/toast.js';
import { returnLocation } from '../../lib/routing.js';
import { useAuth } from '../auth/AuthContext.js';
import { wishlistApi } from './browsing.api.js';
import { setPendingSave } from './browsingStorage.js';

/** Prefix for invalidation; each account's list lives under `wishlistKey(userId)`. */
export const WISHLIST_KEY = ['browsing', 'wishlist'];
/**
 * The cache entry is per account, so a different account on the same device never sees
 * (not even for one render) or optimistically writes into the previous account's list.
 */
export const wishlistKey = (userId) => [...WISHLIST_KEY, userId ?? 'none'];

const slugOf = (item) => item.listing?.slug ?? item.slug ?? null;
const keyOf = (kind, slug) => `${kind}:${slug}`;

/** True when the signed-in account is a customer (the only role with a wishlist). */
export function useIsCustomer() {
  const { status, user } = useAuth();
  return status === 'authenticated' && user?.role === 'customer';
}

/**
 * The signed-in customer's wishlist (Batch A) plus a toggle shared by every heart
 * button, so all of them stay in sync through one query cache entry.
 *
 * Saving is optimistic: the heart fills at once, and the change is rolled back with a
 * message if the API refuses it. A guest who taps a heart is sent to sign in; the item is
 * remembered for this tab and saved right after sign-in (see BrowsingSync).
 */
export function useWishlist() {
  const isCustomer = useIsCustomer();
  const { status, user } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  const key = useMemo(() => wishlistKey(user?.id), [user?.id]);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => wishlistApi.list({ signal }),
    enabled: isCustomer,
  });

  const mutation = useMutation({
    mutationFn: ({ kind, slug, save }) =>
      save ? wishlistApi.save(kind, slug) : wishlistApi.remove(kind, slug),
    onMutate: async ({ kind, slug, save, name }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData(key);
      queryClient.setQueryData(key, (old) => {
        const items = (old?.items ?? []).filter(
          (item) => !(item.kind === kind && slugOf(item) === slug),
        );
        const placeholder = {
          id: `optimistic:${keyOf(kind, slug)}`,
          kind,
          slug,
          name,
          state: 'pending',
          savedAt: new Date().toISOString(),
        };
        return { ...(old ?? {}), items: save ? [placeholder, ...items] : items };
      });
      return { previous, key };
    },
    onError: (error, { save, name }, context) => {
      if (context) queryClient.setQueryData(context.key, context.previous);
      toast.show({
        tone: 'error',
        title: save ? 'Could not save' : 'Could not remove',
        message: error?.message ?? name,
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: WISHLIST_KEY }),
  });

  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  const savedKeys = useMemo(
    () => new Set(items.map((item) => keyOf(item.kind, slugOf(item)))),
    [items],
  );
  const isSaved = useCallback((kind, slug) => savedKeys.has(keyOf(kind, slug)), [savedKeys]);

  const { mutate } = mutation;
  const toggle = useCallback(
    (kind, slug, name) => {
      if (status === 'loading') return;
      if (status !== 'authenticated') {
        setPendingSave({ kind, slug, name });
        navigate({ to: '/login', state: { from: returnLocation(location), reason: 'wishlist' } });
        return;
      }
      if (user?.role !== 'customer') return;
      mutate({ kind, slug, name, save: !savedKeys.has(keyOf(kind, slug)) });
    },
    [status, user?.role, navigate, location, mutate, savedKeys],
  );

  const save = useCallback(
    (kind, slug, name) => mutate({ kind, slug, name, save: true }),
    [mutate],
  );

  return {
    isCustomer,
    items,
    status: !isCustomer
      ? 'idle'
      : query.isPending
        ? 'loading'
        : query.isError
          ? 'error'
          : 'success',
    error: query.error,
    reload: query.refetch,
    isSaved,
    toggle,
    save,
  };
}
