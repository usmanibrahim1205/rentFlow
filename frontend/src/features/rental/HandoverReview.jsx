import { CircleCheck } from 'lucide-react';
import { useState } from 'react';
import Button from '../../components/ui/Button.jsx';
import { formatPKR } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { customerOperationsApi } from '../operations/operations.api.js';

const GRADE = {
  new: 'New',
  excellent: 'Excellent',
  good: 'Good',
  fair: 'Fair',
  poor: 'Poor',
};

/**
 * Phase 4: before pickup, the customer reviews the prepared equipment — condition,
 * accessories, the amounts still due, the period, late-fee terms — and accepts them on
 * their phone. The shop then hands over without re-entering any of it. Any later change
 * (a substituted unit, a payment) makes the acceptance out of date automatically.
 */
export default function HandoverReview({ reservation: r }) {
  const resource = useResource(
    (signal) => customerOperationsApi.handoverReview(r.reference, { signal }),
    `handover-review:${r.reference}:${r.status}`,
  );
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const review = resource.data?.review;
  if (!review?.available) return null;
  const current = review.acknowledgement?.current;

  async function submit() {
    setBusy(true);
    setProblem('');
    try {
      resource.setData(
        await customerOperationsApi.acknowledgeHandover(r.reference, review.snapshotHash),
      );
    } catch (error) {
      setProblem(error?.message ?? 'Please try again.');
      resource.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="handover-review-heading" className="rf-panel">
      <h2 id="handover-review-heading" className="type-section">
        Review before pickup
      </h2>
      <ul className="mt-3 divide-y divide-line text-sm">
        {review.items.map((item) => (
          <li key={item.position} className="py-2">
            <p className="font-medium">{item.equipmentName}</p>
            <p className="text-ink-soft">
              Condition: {GRADE[item.conditionGrade] ?? item.conditionGrade}
              {item.conditionNotes ? ` — ${item.conditionNotes}` : ''}
            </p>
            {item.accessories.length > 0 && (
              <p className="text-ink-soft">Includes: {item.accessories.join(', ')}</p>
            )}
          </li>
        ))}
      </ul>
      <dl className="mt-3 grid gap-1 text-sm">
        <div className="flex justify-between">
          <dt className="text-ink-soft">Rental period</dt>
          <dd>
            {formatDateTime(review.period.startAt)} – {formatDateTime(review.period.endAt)}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-soft">Rental still due</dt>
          <dd className="tabular-nums">{formatPKR(review.money.rentalDue)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-soft">Deposit still due (refundable)</dt>
          <dd className="tabular-nums">{formatPKR(review.money.depositDue)}</dd>
        </div>
        {review.lateFee && (
          <div className="flex justify-between">
            <dt className="text-ink-soft">Late returns</dt>
            <dd>
              {formatPKR(review.lateFee.hourlyFeePerUnit)} per started hour per item after{' '}
              {review.lateFee.graceMinutes} min
            </dd>
          </div>
        )}
      </dl>
      {current ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-success-ink" role="status">
          <CircleCheck aria-hidden="true" className="size-4" />
          Accepted {formatDateTime(review.acknowledgement.at)} — show your pickup code at the shop.
        </p>
      ) : (
        <>
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-carbon"
              checked={accept}
              onChange={(e) => setAccept(e.target.checked)}
            />
            <span>
              I accept the condition and accessories listed above, the amounts due and the{' '}
              <a href="/terms" className="underline underline-offset-2">
                rental terms
              </a>{' '}
              (version {review.termsVersion}).
            </span>
          </label>
          <Button className="mt-3" disabled={!accept || busy} onClick={submit}>
            {busy ? 'Saving…' : 'Accept'}
          </Button>
        </>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-sm text-danger-ink">
          {problem}
        </p>
      )}
    </section>
  );
}
