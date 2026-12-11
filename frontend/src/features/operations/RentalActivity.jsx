import { CalendarClock, History } from 'lucide-react';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';

/**
 * Batch B rental timeline, rendered from the server's projection (customer or
 * vendor). Recorded events carry their recorded time; upcoming steps are shown
 * apart, as "scheduled" or "expected", and never as things that happened.
 */
export default function RentalActivity({ load, cacheKey, audience = 'customer' }) {
  const timeline = useResource(
    (signal) => load({ signal }).then((r) => r.timeline),
    ['rental-timeline', ...cacheKey],
  );

  if (timeline.status === 'loading' && !timeline.data) {
    return <p className="text-sm text-muted">Loading activity…</p>;
  }
  if (timeline.status === 'error') {
    return <LoadError error={timeline.error} onRetry={timeline.reload} what="the activity" />;
  }
  const t = timeline.data;
  const events = [...t.events].reverse(); // newest first

  return (
    <div className="space-y-6 text-sm">
      {t.upcoming.length > 0 && (
        <section aria-label="Coming up">
          <h3 className="type-caption text-muted">Coming up</h3>
          <ul className="mt-2 space-y-2" data-testid="timeline-upcoming">
            {t.upcoming.map((u, index) => (
              <li key={`${u.kind}-${index}`} className="flex gap-2.5">
                <CalendarClock aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted" />
                <div className="min-w-0">
                  <p className="font-medium">{u.title}</p>
                  <p className="text-xs text-muted tabular-nums">
                    {u.at ? `Scheduled ${formatDateTime(u.at)}` : 'Expected'}
                    {u.detail ? ` · ${u.detail}` : ''}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="What happened">
        <h3 className="type-caption text-muted">What happened</h3>
        {events.length === 0 ? (
          <div className="mt-2">
            <EmptyState compact icon={History} title="Nothing recorded yet" />
          </div>
        ) : (
          <ol className="mt-2 border-l border-line" data-testid="timeline-events">
            {events.map((e) => (
              <li key={e.id} className="relative pb-4 pl-4 last:pb-0">
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 -left-[3px] size-[5px] rounded-full bg-ink"
                />
                <p className="font-medium">{e.title}</p>
                <p className="text-xs text-muted tabular-nums">
                  <time dateTime={e.at}>{formatDateTime(e.at)}</time>
                  {audience === 'vendor' && e.actor?.type ? ` · by ${e.actor.type}` : ''}
                </p>
                {e.detail && <p className="mt-0.5 text-ink-soft">{e.detail}</p>}
              </li>
            ))}
          </ol>
        )}
        {t.historyIncomplete && (
          <p className="mt-3 text-xs text-muted">
            Earlier steps of this rental were recorded before detailed history was kept, so they are
            not listed.
          </p>
        )}
      </section>
    </div>
  );
}
