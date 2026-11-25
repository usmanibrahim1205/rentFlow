import { useRef, useState } from 'react';
import { newKey } from './operations.api.js';

/**
 * Runs one operation at a time, keeps its error, and hands the returned
 * reservation to `onDone`. `key()` returns an idempotency key that stays the
 * same until the operation succeeds, so a retry after a timeout is replayed
 * by the server instead of applied twice.
 */
export function useOperation(onDone) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const keyRef = useRef(null);

  async function run(call) {
    setBusy(true);
    setError(null);
    try {
      const result = await call();
      keyRef.current = null;
      if (result?.reservation) onDone?.(result.reservation, result);
      return result;
    } catch (caught) {
      setError(caught);
      return null;
    } finally {
      setBusy(false);
    }
  }

  return {
    busy,
    error,
    run,
    setError,
    key: () => (keyRef.current ??= newKey()),
  };
}

/** "Battery, Charger" ↔ ['Battery', 'Charger'] */
export const toList = (text) => [
  ...new Set(
    String(text ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
export const fromList = (list) => (list ?? []).join(', ');

export const CONDITION_OPTIONS = [
  { value: 'new', label: 'New' },
  { value: 'excellent', label: 'Excellent' },
  { value: 'good', label: 'Good' },
  { value: 'fair', label: 'Fair' },
  { value: 'poor', label: 'Poor' },
];
