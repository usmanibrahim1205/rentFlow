import { CircleCheck, CircleX } from 'lucide-react';
import { formatPKR } from '../../lib/format.js';
import { durationLabel } from '../../lib/time.js';

/**
 * Date-specific availability from an authoritative quote line, as text with an
 * icon (never colour alone). `name` is used when several lines are shown.
 */
export function AvailabilityLine({ availability, name }) {
  const ok = availability.available;
  const text = ok
    ? `Available: ${availability.availableQuantity} free for these dates`
    : availability.availableQuantity === 0
      ? 'Fully booked for these dates'
      : `Only ${availability.availableQuantity} available for these dates`;
  const Icon = ok ? CircleCheck : CircleX;
  return (
    <p
      className={`flex items-start gap-2 text-sm font-medium ${ok ? 'text-success-ink' : 'text-danger-ink'}`}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        {name && <span className="text-ink">{name}: </span>}
        {text}
      </span>
    </p>
  );
}

/**
 * The three money figures every quote must keep apart: rental charges,
 * refundable deposits and the total payable. Values come straight from the
 * API quote (`pricing`).
 */
export default function QuoteSummary({ pricing, compact = false }) {
  return (
    <dl className={`space-y-1.5 text-sm ${compact ? '' : 'border-t border-line pt-3'}`}>
      {pricing.billableHours !== undefined && (
        <div className="flex justify-between gap-4 text-ink-soft">
          <dt>Billable duration</dt>
          <dd>{durationLabel(pricing.billableHours)}</dd>
        </div>
      )}
      <div className="flex justify-between gap-4">
        <dt>Rental charges</dt>
        <dd className="tabular-nums">{formatPKR(pricing.rentalSubtotal)}</dd>
      </div>
      <div className="flex justify-between gap-4">
        <dt>Refundable deposit</dt>
        <dd className="tabular-nums">{formatPKR(pricing.depositTotal)}</dd>
      </div>
      <div className="flex justify-between gap-4 border-t border-line pt-1.5 font-semibold">
        <dt>Total payable</dt>
        <dd className="tabular-nums">{formatPKR(pricing.totalPayable)}</dd>
      </div>
    </dl>
  );
}
