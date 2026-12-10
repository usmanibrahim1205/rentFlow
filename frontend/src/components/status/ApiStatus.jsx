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

/** Two-line wording for the vendor sidebar panel: headline + database detail. */
function describePanel(state) {
  if (state.status === 'checking') return ['Checking connection…', 'Contacting the API'];
  if (state.status === 'offline') return ['API unreachable', 'Data may be out of date'];
  const db = state.health?.database?.state ?? 'unknown';
  return [
    'API online',
    state.status === 'online' ? `Database ${db}` : `Database ${db} — check the server`,
  ];
}

/**
 * Small connectivity indicator that proves the frontend can reach the backend.
 * `variant="panel"` is the vendor sidebar treatment (Phase R1): a bordered
 * single-line block on the dark rail (dot centred when the rail is collapsed); the default is the
 * one-line footer form. `textClassName` lets the rail fade the text in as it
 * expands (the dot stays visible; the full state is also its tooltip).
 */
export default function ApiStatus({ variant = 'inline', className = '', textClassName = '' }) {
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

  if (variant === 'panel') {
    const [headline, detail] = describePanel(state);
    const db = state.health?.database?.state;
    return (
      <div
        title={`${headline} · ${detail}`}
        className={`flex h-8 items-center gap-2 overflow-hidden rounded-md border border-line-inverse pr-2.5 pl-[1.1875rem] ${className}`}
        aria-live="polite"
      >
        <span
          aria-hidden="true"
          className={`size-2 shrink-0 rounded-full ring-3 ring-white/5 ${TONES[state.status]}`}
        />
        <span
          className={`min-w-0 flex-1 truncate text-xs leading-none whitespace-nowrap ${textClassName}`}
          data-testid="api-status"
        >
          <span className="font-medium text-on-inverse">{headline}</span>
          {state.status !== 'offline' && state.status !== 'checking' && db && (
            <span className="text-on-inverse-muted"> · DB {db}</span>
          )}
        </span>
        {state.status === 'offline' && (
          <button
            type="button"
            onClick={retry}
            className={`text-xs text-on-inverse underline underline-offset-2 hover:text-brand-mark ${textClassName}`}
          >
            Retry
          </button>
        )}
      </div>
    );
  }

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
