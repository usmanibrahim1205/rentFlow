import { useCallback, useEffect, useState } from 'react';

/**
 * Loads data with `load(signal)` whenever `key` changes, cancelling stale
 * requests. Returns:
 *   status  'loading' | 'success' | 'error'
 *   data    the last loaded value (kept while a new request is in flight)
 *   error   the ApiError when status is 'error'
 *   reload  re-run the request
 *   setData replace the data locally (e.g. with an API response after a change)
 *
 * `key` must capture every input `load` depends on (e.g. id + query string).
 */
export function useResource(load, key) {
  const [version, setVersion] = useState(0);
  const requestKey = `${key}#${version}`;
  const [result, setResult] = useState({ key: null, data: null, error: null });

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(
      (data) => setResult({ key: requestKey, data, error: null }),
      (error) => {
        if (!controller.signal.aborted) {
          setResult((previous) => ({ key: requestKey, data: previous.data, error }));
        }
      },
    );
    return () => controller.abort();
    // `load` is recreated on every render; `requestKey` captures its inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const settled = result.key === requestKey;
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const setData = useCallback(
    (data) => setResult({ key: requestKey, data, error: null }),
    [requestKey],
  );

  return {
    status: !settled ? 'loading' : result.error ? 'error' : 'success',
    data: result.data,
    error: settled ? result.error : null,
    reload,
    setData,
  };
}
