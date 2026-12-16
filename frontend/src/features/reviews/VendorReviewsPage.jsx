import { Flag, MessageSquareText } from 'lucide-react';
import { useState } from 'react';
import { useUrlSearchParams } from '../../lib/routing.js';
import { useVendorFloSelection } from '../business-assistant/vendorFloSelection.js';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmDialog from '../../components/ui/ConfirmDialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { formatDay } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { RatingLine } from './ListingReviews.jsx';
import ReportReviewDialog from './ReportReviewDialog.jsx';
import { REVIEW_REPORT_REASONS, reviewsApi, TARGET_LABELS } from './reviews.api.js';
import { Stars } from './StarRating.jsx';

const FILTERS = [
  { value: '', label: 'All reviews' },
  { value: 'equipment', label: 'Equipment' },
  { value: 'package', label: 'Packages' },
  { value: 'shop', label: 'Shop service' },
];

function ResponseEditor({ review, onSaved, onCancel }) {
  const [body, setBody] = useState(review.response?.body ?? '');
  const [state, setState] = useState({ busy: false, error: null });
  async function submit(event) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      await reviewsApi.respond(review.id, body.trim());
      setState({ busy: false, error: null });
      onSaved();
    } catch (error) {
      setState({ busy: false, error });
    }
  }
  return (
    <form onSubmit={submit} className="mt-3 max-w-xl space-y-2">
      <TextAreaField
        label="Public response"
        rows={3}
        maxLength={1500}
        value={body}
        autoFocus
        onChange={(e) => setBody(e.target.value)}
        hint="Shown under the review as a response from the shop. The customer's review cannot be changed."
      />
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={state.busy} disabled={body.trim().length < 2}>
          {review.response ? 'Save response' : 'Publish response'}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function VendorReview({ review, onChanged, onReport }) {
  const flo = useVendorFloSelection();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Stars value={review.rating} />
        <span className="text-sm font-semibold text-ink">
          {review.targetType === 'shop' ? 'Shop service' : review.target.name}
        </span>
        <span className="text-xs text-muted">
          {TARGET_LABELS[review.targetType]} · {review.displayName} · rental {review.reservation} ·{' '}
          {formatDay(review.publishedAt)}
          {review.editedAt && ' · edited'}
        </span>
        {review.hidden && (
          <StatusBadge tone="warning">
            Hidden: {REVIEW_REPORT_REASONS[review.hidden.reason] ?? review.hidden.reason}
          </StatusBadge>
        )}
        {review.openReports > 0 && <StatusBadge tone="info">Reported</StatusBadge>}
      </div>
      <p className="mt-2 max-w-reading text-sm break-words whitespace-pre-line text-ink-soft">
        {review.body}
      </p>
      {review.response && !editing && (
        <div className="mt-2 ml-4 border-l-2 border-line-strong pl-3 text-sm">
          <p className="text-xs font-semibold text-ink">
            Your response · {formatDay(review.response.at)}
            {review.response.editedAt && ' · edited'}
          </p>
          <p className="mt-0.5 break-words whitespace-pre-line text-ink-soft">
            {review.response.body}
          </p>
        </div>
      )}
      {editing ? (
        <ResponseEditor
          review={review}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onChanged();
          }}
        />
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {!review.hidden && (
            <Button
              size="sm"
              variant="ghost"
              icon={MessageSquareText}
              onClick={() => setEditing(true)}
            >
              {review.response ? 'Edit response' : 'Respond'}
            </Button>
          )}
          {!review.hidden && flo && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                flo.select({
                  kind: 'review',
                  id: review.id,
                  label: `Review by ${review.displayName}`,
                })
              }
            >
              Ask Flo
            </Button>
          )}
          {review.response && (
            <Button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
              Remove response
            </Button>
          )}
          {!review.hidden && (
            <Button size="sm" variant="ghost" icon={Flag} onClick={() => onReport(review)}>
              Report
            </Button>
          )}
        </div>
      )}
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={async () => {
          await reviewsApi.removeResponse(review.id);
          setRemoving(false);
          onChanged();
        }}
        title="Remove your response?"
        confirmLabel="Remove response"
        tone="danger"
      >
        The customer&apos;s review stays published; only the shop&apos;s response is removed.
      </ConfirmDialog>
    </li>
  );
}

/** `/vendor/reviews`: verified reviews of the shop's listings and service, with responses. */
export default function VendorReviewsPage() {
  const [params, setParams] = useUrlSearchParams();
  const targetType =
    FILTERS.find((filter) => filter.value === params.get('targetType'))?.value ?? '';
  const status = params.get('status') === 'all' ? 'all' : 'published';
  const updateFilters = (changes) => {
    setPage(1);
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next);
  };
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [reporting, setReporting] = useState(null);
  const list = useResource(
    (signal) =>
      reviewsApi.vendorList(
        { page, limit: 20, status, ...(targetType && { targetType }) },
        { signal },
      ),
    ['vendor-reviews', targetType, status, page, version],
  );
  const shop = list.data?.shop;

  return (
    <div>
      <WorkspaceHeader
        title="Reviews"
        description="Verified reviews from completed rentals. You can respond publicly or report a review; reviews cannot be edited or removed by the shop."
      />
      {shop && (
        <div className="mt-4 rounded-lg border border-line bg-surface px-4 py-3">
          <p className="text-xs text-muted">Shop service rating</p>
          <RatingLine summary={shop.rating} />
        </div>
      )}
      <div
        className="mt-4 flex flex-wrap items-center gap-2"
        role="group"
        aria-label="Filter reviews"
      >
        {FILTERS.map((f) => (
          <Button
            key={f.value}
            size="sm"
            variant={targetType === f.value ? 'primary' : 'secondary'}
            aria-pressed={targetType === f.value}
            onClick={() => updateFilters({ targetType: f.value || null })}
          >
            {f.label}
          </Button>
        ))}
        <label className="ml-auto inline-flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={status === 'all'}
            onChange={(e) => updateFilters({ status: e.target.checked ? 'all' : null })}
          />
          Include hidden reviews
        </label>
      </div>
      <div className="mt-2">
        {list.status === 'error' ? (
          <LoadError error={list.error} onRetry={list.reload} what="reviews" />
        ) : list.status === 'loading' && !list.data ? (
          <p className="py-4 text-sm text-muted" role="status">
            Loading reviews…
          </p>
        ) : list.data.items.length === 0 ? (
          <EmptyState title="No reviews yet" compact>
            Customers can review equipment, packages and the shop after a completed rental.
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y divide-line">
              {list.data.items.map((review) => (
                <VendorReview
                  key={review.id}
                  review={review}
                  onReport={setReporting}
                  onChanged={() => setVersion((v) => v + 1)}
                />
              ))}
            </ul>
            <Pagination pagination={list.data.pagination} onPageChange={setPage} label="reviews" />
          </>
        )}
      </div>
      <ReportReviewDialog review={reporting} portal="vendor" onClose={() => setReporting(null)} />
    </div>
  );
}
