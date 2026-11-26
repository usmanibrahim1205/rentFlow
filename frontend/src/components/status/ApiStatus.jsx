import { useCallback, useEffect, useState } from 'react';
import { getHealth } from '../../lib/api/health.js';

const TONES = {
  checking: 'bg-line-strong',
  online: 'bg-success',
  degraded: 'bg-warning',
  offline: 'bg-danger',
};

function describe(state) {
  if (state.status === 'checking') return 'Checking API…';
  if (state.status === 'offline') return 'API unreachable';
  const db = state.health?.database?.state ?? 'unknown';
  return `API online · Database ${db}`;
}

/** Small connectivity indicator that proves the frontend can reach the backend. */
export default function ApiStatus() {
  const [state, setState] = useState({ status: 'checking' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    getHealth({ signal: controller.signal, timeoutMs: 5000 })
      .then((health) =>
        setState({ status: health?.database?.connected ? 'online' : 'degraded', health }),
      )
      .catch((error) => {
        if (!controller.signal.aborted) setState({ status: 'offline', error });
      });

    return () => controller.abort();
  }, [attempt]);

  const retry = useCallback(() => {
    setState({ status: 'checking' });
    setAttempt((n) => n + 1);
  }, []);

  return (
    <div className="flex items-center gap-2 text-xs text-muted" aria-live="polite">
      <span aria-hidden="true" className={`size-2 rounded-full ${TONES[state.status]}`} />
      <span data-testid="api-status">{describe(state)}</span>
      {state.status === 'offline' && (
        <button
          type="button"
          onClick={retry}
          className="underline underline-offset-2 hover:text-ink"
        >
          Retry
        </button>
      )}
    </div>
  );
}
