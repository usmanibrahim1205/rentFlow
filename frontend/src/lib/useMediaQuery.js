import { useCallback, useSyncExternalStore } from 'react';

/**
 * `true` while the media query matches. Server render and environments without
 * matchMedia report `false`, so layout-only extras (e.g. a phone chip rail)
 * appear after hydration instead of causing a mismatch.
 */
export function useMediaQuery(query) {
  const subscribe = useCallback(
    (onChange) => {
      const list = window.matchMedia?.(query);
      list?.addEventListener?.('change', onChange);
      return () => list?.removeEventListener?.('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(query).matches ?? false,
    () => false,
  );
}
