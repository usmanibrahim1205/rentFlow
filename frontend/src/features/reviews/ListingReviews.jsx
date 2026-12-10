import { BadgeCheck, Flag, MessageSquareText } from 'lucide-react';
import { useState } from 'react';
import SelectField from '../../components/form/SelectField.jsx';
import Button from '../../components/ui/Button.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import { formatDay } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { useAuth } from '../auth/AuthContext.js';
import ReportReviewDialog from './ReportReviewDialog.jsx';
import { reviewsApi } from './reviews.api.js';
import { Distribution, Stars } from './StarRating.jsx';

const SORTS = [
  { value: 'recent', label: 'Most recent' },
  { value: 'highest', label: 'Highest rated' },
  { value: 'lowest', label: 'Lowest rated' },
];

/** "4.3 · 12 reviews" — or an honest "No reviews yet". */
export function RatingLine({ summary, className = '' }) {
  if (!summary || summary.count === 0) {
    return <p className={`text-[0.8125rem] text-muted ${className}`}>No reviews yet</p>;
  }
  return (
    <p className={`flex items-center gap-2 text-[0.8125rem] ${className}`}>
      <Stars value={summary.average} label={`Rated ${summary.average} out of 5`} />
      <span className="font-semibold text-ink tabular-nums">{summary.average.toFixed(1)}</span>
      <span className="text-muted">
        · {summary.count} {summary.count === 1 ? 'review' : 'reviews'}
      </span>
    </p>
  );
}

/** One published review as plain text (never HTML), with the shop's response. */
export function ReviewItem({ review, onReport }) {
  return (
    <article
      className="border-b border-linen py-4 last:border-b-0"
      aria-label={`Review by ${review.displayName}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Stars value={review.rating} label={`${review.rating} out of 5 stars`} />
        <span className="text-sm font-semibold text-ink">{review.displayName}</span>
        {review.verifiedRental && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-success-ink">
            <BadgeCheck aria-hidden="true" className="size-3.5" />
            Verified rental
          </span>
        )}
        <span className="text-xs text-muted">
          {formatDay(review.publishedAt)}
          {review.editedAt && ' · edited'}
        </span>
      </div>
      <p className="mt-2 max-w-reading text-[0.9375rem] leading-relaxed break-words whitespace-pre-line text-ink-soft">
        {review.body}
      </p>
      {review.response && (
        <div className="mt-3 ml-4 border-l-2 border-line-strong pl-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-ink">
            <MessageSquareText aria-hidden="true" className="size-3.5" />
            Response from {review.response.from}
            <span className="font-normal text-muted">· {formatDay(review.response.at)}</span>
          </p>
          <p className="mt-1 text-sm break-words whitespace-pre-line text-ink-soft">
            {review.response.body}
          </p>
        </div>
      )}
      {onReport && (
        <button
          type="button"
          onClick={() => onReport(review)}
          className="mt-2 inline-flex min-h-8 items-center gap-1 rounded-xs text-xs text-muted underline-offset-2 hover:text-ink hover:underline"
        >
          <Flag aria-hidden="true" className="size-3" />
          Report
        </button>
      )}
    </article>
  );
}

/**
 * Reviews section of an equipment or package page. Bounded pages of 10; sorting and the
 * rating filter are server-side. Only customers with a completed rental can write one
 * (from their account), so there is no write form here.
 */
export default function ListingReviews({ kind, slug, className = '' }) {
  const { user } = useAuth();
  const [sort, setSort] = useState('recent');
  const [rating, setRating] = useState(null);
  const [page, setPage] = useState(1);
  const [reporting, setReporting] = useState(null);
  const load = kind === 'package' ? reviewsApi.forPackage : reviewsApi.forEquipment;
  const reviews = useResource(
    (signal) => load(slug, { sort, page, limit: 10, ...(rating && { rating }) }, { signal }),
    ['reviews', kind, slug, sort, rating ?? 'all', page],
  );

  // A listing that cannot be found already shows the page's own not-found state.
  if (reviews.status === 'error' && reviews.error?.status === 404) return null;
  const data = reviews.data;
  const summary = data?.summary;

  return (
    <section aria-labelledby={`reviews-${slug}`} className={className}>
      <h2 id={`reviews-${slug}`} className="text-lg font-bold text-ink">
        Customer reviews
      </h2>
      <p className="mt-1 text-[0.8125rem] text-muted">
        Only customers who completed a rental of this {kind === 'package' ? 'package' : 'item'} can
        review it.
      </p>
      {reviews.status === 'error' ? (
        <div className="mt-4">
          <LoadError error={reviews.error} onRetry={reviews.reload} what="reviews" />
        </div>
      ) : !summary ? (
        <p className="mt-4 text-sm text-muted" role="status">
          Loading reviews…
        </p>
      ) : summary.count === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong px-4 py-6 text-sm text-ink-soft">
          No reviews yet. Ratings appear here once customers who rented it share their experience.
        </p>
      ) : (
        <div className="mt-4 grid gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
          <div>
            <p className="text-[2rem] leading-none font-bold text-ink tabular-nums">
              {summary.average.toFixed(1)}
              <span className="ml-1 text-sm font-medium text-muted">/ 5</span>
            </p>
            <div className="mt-2">
              <Stars
                value={summary.average}
                size="lg"
                label={`Rated ${summary.average} out of 5`}
              />
            </div>
            <p className="mt-1 text-[0.8125rem] text-muted">
              {summary.count} verified {summary.count === 1 ? 'review' : 'reviews'}
            </p>
            <div className="mt-4">
              <Distribution
                summary={summary}
                selected={rating}
                onSelect={(n) => {
                  setRating(n);
                  setPage(1);
                }}
              />
            </div>
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="w-44">
                <SelectField
                  label="Sort reviews"
                  options={SORTS}
                  value={sort}
                  onChange={(e) => {
                    setSort(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
              {rating && (
                <Button variant="ghost" size="sm" onClick={() => setRating(null)}>
                  Show all ratings
                </Button>
              )}
            </div>
            <div className="mt-2" aria-busy={reviews.status === 'loading' || undefined}>
              {data.items.length === 0 ? (
                <p className="py-4 text-sm text-muted">No reviews with this rating.</p>
              ) : (
                data.items.map((review) => (
                  <ReviewItem
                    key={review.id}
                    review={review}
                    onReport={user ? setReporting : undefined}
                  />
                ))
              )}
            </div>
            {data.pagination.totalPages > 1 && (
              <Pagination pagination={data.pagination} onPageChange={setPage} label="reviews" />
            )}
          </div>
        </div>
      )}
      <ReportReviewDialog
        review={reporting}
        portal={user?.role === 'vendor' ? 'vendor' : 'customer'}
        onClose={() => setReporting(null)}
      />
    </section>
  );
}
