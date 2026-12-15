import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';

/**
 * Loads API data with TanStack Query: `load(signal)` is the query function and `key`
 * (a string or an array) identifies the data in the query cache, so it must capture
 * every input `load` depends on (e.g. id + query string) and differ between
 * different kinds of data. Returns:
 *   status  'loading' | 'success' | 'error'
 *   data    the last loaded value (kept while a new key is in flight)
 *   error   the ApiError when status is 'error'
 *   reload  fetch again (shows the loading state until it settles)
 *   setData replace the cached data (e.g. with an API response after a change)
 *
 * Requests are cancelled through `signal` when the data is no longer needed. Data
 * already in the cache (e.g. when returning to a page) is shown immediately while
 * a fresh copy is fetched in the background.
 */
export function useResource(load, key, { enabled = true } = {}) {
  const queryClient = useQueryClient();
  const queryKey = ['resource', ...(Array.isArray(key) ? key : [key])];
  const [reloading, setReloading] = useState(false);

  const query = useQuery({
    queryKey,
    enabled,
    // TanStack Query does not allow `undefined` as data; an empty answer is `null`.
    queryFn: async ({ signal }) => (await load(signal)) ?? null,
    placeholderData: keepPreviousData,
  });
  const { refetch } = query;

  const reload = useCallback(() => {
    setReloading(true);
    refetch().finally(() => setReloading(false));
  }, [refetch]);

  const keyHash = JSON.stringify(queryKey);
  const setData = useCallback(
    (data) => queryClient.setQueryData(JSON.parse(keyHash), data),
    [queryClient, keyHash],
  );

  const loading = query.isPending || query.isPlaceholderData || reloading;
  return {
    status: loading ? 'loading' : query.isError ? 'error' : 'success',
    data: query.data ?? null,
    error: loading ? null : query.error,
    reload,
    setData,
  };
}
