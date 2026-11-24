import { RESERVATION_STATUS_LABELS } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';

const ACTORS = { customer: 'Customer', vendor: 'Rental team', system: 'System' };

/** Chronological status history (customer and vendor views). */
export default function StatusHistory({ entries, actorKey = 'actorType' }) {
  return (
    <ol className="space-y-3 border-l border-line pl-4 text-sm">
      {entries.map((entry, index) => (
        <li key={`${entry.at}-${index}`}>
          <p>
            <span className="font-medium">{RESERVATION_STATUS_LABELS[entry.to] ?? entry.to}</span>
            <span className="text-muted"> · {ACTORS[entry[actorKey]] ?? entry[actorKey]}</span>
          </p>
          <p className="text-xs text-muted">{formatDateTime(entry.at)}</p>
          {entry.reason && <p className="mt-0.5 text-ink-soft">“{entry.reason}”</p>}
        </li>
      ))}
    </ol>
  );
}
