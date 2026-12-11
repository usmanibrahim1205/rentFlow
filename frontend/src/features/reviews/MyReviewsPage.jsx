import { CircleCheck, Star } from 'lucide-react';
import { useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmDialog from '../../components/ui/ConfirmDialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formatDay } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import AccountHeader from '../account/AccountHeader.jsx';
import { REVIEW_REPORT_REASONS, reviewsApi, TARGET_LABELS } from './reviews.api.js';
import { StarInput, Stars } from './StarRating.jsx';

const MIN = 10;
const MAX = 2000;

/** Rating + text form, used to write a new review and to edit one. */
export function ReviewForm({ initial, submitLabel, onSubmit, onCancel }) {
  const [rating, setRating] = useState(initial?.rating ?? null);
  const [body, setBody] = useState(initial?.body ?? '');
  const [state, setState] = useState({ busy: false, error: null, ratingError: null });

  async function submit(event) {
    event.preventDefault();
    if (!rating) {
      setState({ busy: false, error: null, ratingError: 'Choose a rating from 1 to 5' });
      return;
    }
    setState({ busy: true, error: null, ratingError: null });
    try {
      await onSubmit({ rating, body: body.trim() });
      setState({ busy: false, error: null, ratingError: null });
    } catch (error) {
      setState({ busy: false, error, ratingError: null });
    }
  }

  const length = body.trim().length;
  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <StarInput value={rating} onChange={setRating} error={state.ratingError} />
      <TextAreaField
        label="Your review"
        rows={4}
        maxLength={MAX}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        hint={`${length}/${MAX} characters${length < MIN ? ` (at least ${MIN})` : ''}. Shown publicly with your first name and initial.`}
      />
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          loading={state.busy}
          loadingLabel="Saving…"
          disabled={length < MIN}
        >
          {submitLabel}
        </Button>
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

function AwaitingReviews({ eligible, onCreated }) {
  const [open, setOpen] = useState(null); // `${reference}:${type}:${slug}`
  const rows = (eligible.data?.items ?? []).flatMap((rental) =>
    rental.targets
      .filter((t) => t.canReview)
      .map((t) => ({
        rental,
        target: t,
        key: `${rental.reference}:${t.targetType}:${t.slug ?? ''}`,
      })),
  );
  if (eligible.status === 'error') {
    return <LoadError error={eligible.error} onRetry={eligible.reload} what="rentals to review" />;
  }
  if (eligible.status === 'loading' && !eligible.data) {
    return (
      <p className="text-sm text-muted" role="status">
        Loading…
      </p>
    );
  }
  if (rows.length === 0) {
    return (
      <EmptyState title="Nothing waiting for a review" compact icon={CircleCheck}>
        Completed rentals you have not reviewed yet appear here.
      </EmptyState>
    );
  }
  return (
    <ul className="divide-y divide-line border-y border-line">
      {rows.map(({ rental, target, key }) => (
        <li key={key} className="py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">
                {target.targetType === 'shop' ? `Service from ${target.name}` : target.name}
              </p>
              <p className="text-xs text-muted">
                {TARGET_LABELS[target.targetType]} · rental{' '}
                <Link
                  to="/account/reservations/$reference"
                  params={{ reference: rental.reference }}
                  className="underline underline-offset-2"
                >
                  {rental.reference}
                </Link>
                {rental.completedAt && ` · completed ${formatDay(rental.completedAt)}`}
              </p>
            </div>
            {open !== key && (
              <Button size="sm" variant="secondary" icon={Star} onClick={() => setOpen(key)}>
                Write a review
              </Button>
            )}
          </div>
          {open === key && (
            <div className="mt-3 max-w-xl">
              <ReviewForm
                submitLabel="Publish review"
                onCancel={() => setOpen(null)}
                onSubmit={async (values) => {
                  await reviewsApi.create({
                    reservation: rental.reference,
                    targetType: target.targetType,
                    ...(target.slug && { target: target.slug }),
                    ...values,
                  });
                  setOpen(null);
                  onCreated();
                }}
              />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function MyReview({ review, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const link =
    review.targetType === 'equipment' && review.target.slug
      ? `/equipment/${review.target.slug}`
      : review.targetType === 'package' && review.target.slug
        ? `/packages/${review.target.slug}`
        : null;
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Stars value={review.rating} />
        <span className="text-sm font-semibold text-ink">
          {link ? (
            <Link to={link} className="underline-offset-2 hover:underline">
              {review.target.name}
            </Link>
          ) : (
            `Service from ${review.target.name}`
          )}
        </span>
        <span className="text-xs text-muted">
          {TARGET_LABELS[review.targetType]} · {review.reservation} ·{' '}
          {formatDay(review.publishedAt)}
          {review.editedAt && ' · edited'}
        </span>
        {review.hidden && (
          <StatusBadge tone="warning">
            Hidden by moderation:{' '}
            {REVIEW_REPORT_REASONS[review.hidden.reason] ?? review.hidden.reason}
          </StatusBadge>
        )}
      </div>
      {editing ? (
        <div className="mt-3 max-w-xl">
          <ReviewForm
            initial={review}
            submitLabel="Save changes"
            onCancel={() => setEditing(false)}
            onSubmit={async (values) => {
              await reviewsApi.update(review.id, values);
              setEditing(false);
              onChanged();
            }}
          />
        </div>
      ) : (
        <p className="mt-2 max-w-reading text-sm break-words whitespace-pre-line text-ink-soft">
          {review.body}
        </p>
      )}
      {review.response && !editing && (
        <div className="mt-2 ml-4 border-l-2 border-line-strong pl-3 text-sm">
          <p className="text-xs font-semibold text-ink">Response from {review.response.from}</p>
          <p className="mt-0.5 break-words whitespace-pre-line text-ink-soft">
            {review.response.body}
          </p>
        </div>
      )}
      {!editing && (
        <div className="mt-2 flex gap-2">
          {review.canEdit && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
            Delete
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={async () => {
          await reviewsApi.remove(review.id);
          setConfirming(false);
          onChanged();
        }}
        title="Delete this review?"
        confirmLabel="Delete review"
        busyLabel="Deleting…"
        tone="danger"
      >
        The text is removed and the review no longer counts in the rating.
        {review.hidden
          ? ' Because a moderator hid it, you cannot review this rental again.'
          : ' You can write a new review for this rental later.'}
      </ConfirmDialog>
    </li>
  );
}

/** `/account/reviews`: rentals awaiting a review, and the customer's own reviews. */
export default function MyReviewsPage() {
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const eligible = useResource(
    (signal) => reviewsApi.eligible({ signal }),
    ['reviews-eligible', version],
  );
  const mine = useResource(
    (signal) => reviewsApi.mine({ page, limit: 10 }, { signal }),
    ['reviews-mine', page, version],
  );
  const refresh = () => setVersion((v) => v + 1);
  const pending = eligible.data?.pending ?? 0;

  return (
    <div className="space-y-8 pb-4">
      <AccountHeader
        overline="Account"
        title="Reviews"
        description="Review equipment, packages and the shop's service after a completed rental. Every review is linked to a real rental."
      />
      <section aria-labelledby="awaiting-heading">
        <h2 id="awaiting-heading" className="type-section">
          Waiting for your review{pending > 0 && ` (${pending})`}
        </h2>
        <div className="mt-3">
          <AwaitingReviews eligible={eligible} onCreated={refresh} />
        </div>
      </section>
      <section aria-labelledby="mine-heading">
        <h2 id="mine-heading" className="type-section">
          Your reviews
        </h2>
        {mine.status === 'error' ? (
          <div className="mt-3">
            <LoadError error={mine.error} onRetry={mine.reload} what="your reviews" />
          </div>
        ) : mine.status === 'loading' && !mine.data ? (
          <p className="mt-3 text-sm text-muted" role="status">
            Loading…
          </p>
        ) : (mine.data?.items ?? []).length === 0 ? (
          <div className="mt-3">
            <EmptyState title="No reviews yet" compact>
              Reviews you publish appear here. You can edit or delete them at any time.
            </EmptyState>
          </div>
        ) : (
          <>
            <ul className="mt-2 divide-y divide-line">
              {mine.data.items.map((review) => (
                <MyReview key={review.id} review={review} onChanged={refresh} />
              ))}
            </ul>
            <Pagination pagination={mine.data.pagination} onPageChange={setPage} label="reviews" />
          </>
        )}
      </section>
    </div>
  );
}
