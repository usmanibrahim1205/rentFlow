import { Link } from 'react-router';
import { formatDateTime } from '../../lib/time.js';

/**
 * Error from a vendor action. When an inventory change is blocked by
 * reservations (409 with a list of them), links to each one so the vendor can
 * resolve them first.
 */
export default function ActionError({ error }) {
  if (!error) return null;
  const blocking = Array.isArray(error.details)
    ? error.details.filter((d) => d && d.reference)
    : [];

  return (
    <div
      role="alert"
      className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger"
    >
      <p>{error.message}</p>
      {blocking.length > 0 && (
        <ul className="mt-2 space-y-1 text-ink-soft">
          {blocking.map((r) => (
            <li key={r.id}>
              <Link
                to={`/vendor/reservations/${r.id}`}
                className="font-mono text-xs font-medium text-ink underline underline-offset-2"
              >
                {r.reference}
              </Link>{' '}
              <span className="text-xs">
                {formatDateTime(r.startAt)} → {formatDateTime(r.endAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
