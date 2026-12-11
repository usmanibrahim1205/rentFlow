import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { RESERVATION_STATUS_LABELS } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';

const ACTORS = { customer: 'Customer', vendor: 'Rental team', system: 'System' };

/**
 * Vendor status history as a vertical timeline (Phase R3), newest first. Only
 * the recorded entries are shown — status, actor, time and the reason given.
 * The newest entry is the current status and is marked as such (dot + text).
 * `limit` shows only the newest N (the Overview preview).
 */
export default function StatusTimeline({ entries, limit }) {
  const ordered = [...entries].reverse();
  const shown = limit ? ordered.slice(0, limit) : ordered;
  return (
    <ol className="relative">
      {shown.map((entry, index) => {
        const current = index === 0;
        const last = index === shown.length - 1;
        return (
          <li key={`${entry.at}-${index}`} className="relative flex gap-3 pb-4 last:pb-0">
            {!last && (
              <span
                aria-hidden="true"
                className="absolute top-4 bottom-0 left-[0.4375rem] w-px bg-line"
              />
            )}
            <span
              aria-hidden="true"
              className={`relative mt-1 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full ${
                current ? 'bg-brand ring-4 ring-brand-soft' : 'border border-line-strong bg-surface'
              }`}
            >
              {current && <span className="size-1.5 rounded-full bg-on-brand" />}
            </span>
            <div className="min-w-0 text-sm">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className={current ? 'font-semibold text-ink' : 'font-medium text-ink'}>
                  {RESERVATION_STATUS_LABELS[entry.to] ?? entry.to}
                </span>
                {current && (
                  <StatusBadge tone="accent" marker={false}>
                    Current
                  </StatusBadge>
                )}
              </p>
              <p className="mt-0.5 text-xs text-muted tabular-nums">
                {ACTORS[entry.actorType] ?? entry.actorType} · {formatDateTime(entry.at)}
              </p>
              {entry.reason && (
                <p className="mt-1 break-words text-[0.8125rem] text-ink-soft">“{entry.reason}”</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
