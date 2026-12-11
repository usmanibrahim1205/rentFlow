import { CalendarClock } from 'lucide-react';
import ActionRow from '../../../components/ui/ActionRow.jsx';
import Card, { CardHeader, CountBadge } from '../../../components/ui/Card.jsx';
import { formatPKR } from '../../../lib/format.js';
import { formatDateTime } from '../../../lib/time.js';
import { useResource } from '../../../lib/useResource.js';
import { operationsApi } from '../operations.api.js';

/**
 * Batch B: open extension requests (oldest first) on the vendor dashboard.
 * Shown only when there is something to decide; each row opens the rental's
 * operations tab, where the request is reviewed.
 */
export default function ExtensionRequestQueue() {
  const queue = useResource(
    (signal) =>
      operationsApi.extensionRequestQueue({ status: 'open' }, { signal }).then((r) => r.items),
    'vendor-extension-request-queue',
  );
  const items = queue.data ?? [];
  if (queue.status !== 'success' || items.length === 0) return null;

  return (
    <Card as="section" aria-labelledby="extension-queue-heading" className="p-5">
      <CardHeader
        id="extension-queue-heading"
        title="Extension requests"
        badge={<CountBadge count={items.length} tone="warning" label="open requests" />}
        description="Customers waiting for a decision, oldest first."
      />
      <ul className="mt-2 divide-y divide-line">
        {items.map((request) => (
          <ActionRow
            key={request.id}
            to={`/vendor/reservations/${request.reservation.id}?tab=operations`}
            testId={`extension-request-${request.id}`}
            leading={
              <CalendarClock
                aria-hidden="true"
                strokeWidth={1.75}
                className="size-5 shrink-0 text-muted"
              />
            }
            title={
              <>
                <span className="font-mono">{request.reservation.reference}</span>{' '}
                {request.reservation.customerName}
              </>
            }
            description={`${
              request.status === 'awaiting_customer' ? 'New terms sent · ' : ''
            }to ${formatDateTime(request.requestedEndAt)} · ${formatPKR(request.quote.totalDue)}`}
          />
        ))}
      </ul>
    </Card>
  );
}
