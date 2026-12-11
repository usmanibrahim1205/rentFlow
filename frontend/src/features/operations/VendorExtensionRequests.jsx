import { CalendarClock, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { useToast } from '../../components/ui/toast.js';
import { formatPKR } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { ExtensionTerms } from '../rental/CustomerExtension.jsx';
import { requestStatusLabel, requestStatusTone } from './extensionRequestStatus.js';
import { operationsApi } from './operations.api.js';
import { OperationError, Panel } from './shared.jsx';

/**
 * Review one request: the server re-quotes it now and lists any bookings that
 * would collide. Approving re-checks everything again inside the transaction;
 * if the price changed, the customer is asked to accept the new terms first.
 */
function ReviewDialog({ requestId, onClose, onDecided }) {
  const toast = useToast();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const review = useResource(
    (signal) => operationsApi.reviewExtensionRequest(requestId, { signal }),
    ['extension-request-review', requestId],
  );

  async function decide(call, success) {
    setBusy(true);
    setError(null);
    try {
      const result = await call();
      toast.show(success(result));
      onDecided(result.reservation);
      onClose();
    } catch (caught) {
      setError(caught);
      review.reload();
    } finally {
      setBusy(false);
    }
  }

  const data = review.data;
  const request = data?.request;
  const open = request?.status === 'pending';
  const blocked = Boolean(data?.inapplicable) || (data?.conflicts?.length ?? 0) > 0;

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={request ? `Extension request for ${request.reservation?.reference ?? ''}` : 'Review'}
      dismissible={!busy}
      footer={
        open && (
          <>
            {rejecting ? (
              <>
                <Button variant="secondary" disabled={busy} onClick={() => setRejecting(false)}>
                  Back
                </Button>
                <Button
                  variant="danger"
                  loading={busy}
                  loadingLabel="Rejecting…"
                  disabled={!reason.trim()}
                  onClick={() =>
                    decide(
                      () => operationsApi.rejectExtensionRequest(requestId, reason.trim()),
                      () => ({ title: 'Extension request rejected' }),
                    )
                  }
                >
                  Reject request
                </Button>
              </>
            ) : (
              <>
                <Button variant="secondary" disabled={busy} onClick={() => setRejecting(true)}>
                  Reject…
                </Button>
                <Button
                  loading={busy}
                  loadingLabel="Approving…"
                  disabled={blocked}
                  onClick={() =>
                    decide(
                      () => operationsApi.approveExtensionRequest(requestId),
                      (result) =>
                        result.outcome === 'revised'
                          ? {
                              title: 'New terms sent to the customer',
                              message: 'The price changed; the rental extends once they accept.',
                            }
                          : {
                              title: 'Extension approved',
                              message: `New return time ${formatDateTime(result.reservation?.endAt)}`,
                            },
                    )
                  }
                >
                  {data?.termsChanged ? 'Approve with new terms' : 'Approve extension'}
                </Button>
              </>
            )}
          </>
        )
      }
    >
      {review.status === 'loading' && !data && <p className="text-sm text-muted">Loading…</p>}
      {review.status === 'error' && (
        <LoadError error={review.error} onRetry={review.reload} what="this request" />
      )}
      {data && (
        <div className="space-y-4 text-sm">
          <p className="text-ink-soft">
            {request.reservation?.customerName || 'The customer'} asked to return at{' '}
            <strong className="font-medium text-ink tabular-nums">
              {formatDateTime(request.requestedEndAt)}
            </strong>{' '}
            (currently {formatDateTime(request.reservation?.endAt)}).
          </p>
          {request.note && <p className="italic text-ink-soft">“{request.note}”</p>}
          {data.inapplicable && (
            <Notice tone="warning" icon={TriangleAlert} title="Cannot be approved">
              {data.inapplicable}
            </Notice>
          )}
          {data.conflicts?.length > 0 && (
            <Notice tone="danger" icon={TriangleAlert} title="The units are booked after this">
              <ul className="mt-1 space-y-0.5">
                {data.conflicts.map((c) => (
                  <li key={c.id} className="tabular-nums">
                    {c.reference} · {c.customerName} · from {formatDateTime(c.startAt)} ({c.units}{' '}
                    unit{c.units === 1 ? '' : 's'})
                  </li>
                ))}
              </ul>
            </Notice>
          )}
          {data.termsChanged && data.current && (
            <Notice tone="info" title="The price changed since the customer asked">
              Approving sends the new terms ({formatPKR(data.current.totalDue)}) to the customer;
              the rental is extended only once they accept.
            </Notice>
          )}
          <div className="border border-line p-3">
            <p className="mb-2 text-xs font-medium text-muted">
              {data.current ? 'Terms now' : 'Quoted terms'}
            </p>
            <ExtensionTerms quote={data.current ?? request.quote} />
          </div>
          {rejecting && (
            <TextAreaField
              label="Reason (shown to the customer)"
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
          <OperationError error={error} />
        </div>
      )}
    </Dialog>
  );
}

/** Extension requests for one rental (vendor): review, approve or reject. */
export default function VendorExtensionRequests({ reservation, onChange }) {
  const [reviewing, setReviewing] = useState(null);
  const requests = useResource(
    (signal) => operationsApi.extensionRequests(reservation.id, { signal }).then((r) => r.items),
    ['vendor-extension-requests', reservation.id, reservation.updatedAt],
  );
  const items = requests.data ?? [];

  return (
    <Panel
      title="Extension requests"
      id="extension-requests-heading"
      description="Customers ask; you decide. Approval re-checks price and availability."
    >
      {requests.status === 'error' && (
        <LoadError error={requests.error} onRetry={requests.reload} what="extension requests" />
      )}
      {requests.status === 'success' && items.length === 0 && (
        <EmptyState compact icon={CalendarClock} title="No extension requests">
          Requests from the customer appear here.
        </EmptyState>
      )}
      {items.length > 0 && (
        <ul className="divide-y divide-line text-sm" aria-label="Extension requests">
          {items.map((request) => (
            <li key={request.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium tabular-nums">
                  To {formatDateTime(request.requestedEndAt)}
                </p>
                <StatusBadge tone={requestStatusTone(request.status)}>
                  {requestStatusLabel(request.status, 'vendor')}
                </StatusBadge>
              </div>
              <p className="mt-1 text-xs text-muted tabular-nums">
                Asked {formatDateTime(request.createdAt)} · quoted{' '}
                {formatPKR(request.quote.totalDue)}
              </p>
              {request.reason && (
                <p className="mt-1 text-xs text-ink-soft">Reason: {request.reason}</p>
              )}
              {request.status === 'pending' && (
                <Button
                  className="mt-2"
                  size="sm"
                  variant="secondary"
                  onClick={() => setReviewing(request.id)}
                >
                  Review request
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {reviewing && (
        <ReviewDialog
          requestId={reviewing}
          onClose={() => setReviewing(null)}
          onDecided={(updated) => {
            requests.reload();
            if (updated) onChange(updated);
          }}
        />
      )}
    </Panel>
  );
}

export { ReviewDialog };
