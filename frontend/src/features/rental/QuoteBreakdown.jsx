import { formatPKR } from '../../lib/format.js';
import { durationLabel } from '../../lib/time.js';

/** "1 day + 2 h" style description of how a line was charged. */
function appliedPricing(pricing) {
  const parts = [];
  if (pricing.days) {
    parts.push(`${pricing.days} × ${formatPKR(pricing.dailyRate)}/day`);
  }
  if (pricing.hours) {
    parts.push(`${pricing.hours} × ${formatPKR(pricing.hourlyRate)}/hour`);
  }
  return parts.join(' + ');
}

/**
 * Pricing breakdown shared by the quotation, the reservation review and the
 * reservation details (customer and vendor). `lines` follow the API shape.
 */
export default function QuoteBreakdown({ lines, pricing, showAvailability = false }) {
  return (
    <div>
      {/* A stacked list rather than a table, so it fits narrow panels and phones. */}
      <ul className="divide-y divide-line border-y border-line text-sm">
        {lines.map((line, index) => (
          <li key={`${line.equipment.slug}-${line.package?.slug ?? ''}-${index}`} className="py-3">
            <div className="flex items-baseline justify-between gap-4">
              <p className="font-medium">
                <span className="tabular-nums">{line.quantity}</span> × {line.equipment.name}
              </p>
              <p className="shrink-0 tabular-nums">{formatPKR(line.pricing.rentalCharge)}</p>
            </div>
            {line.package && (
              <p className="text-xs text-muted">
                Part of {line.package.name}
                {line.package.quantity > 1 ? ` × ${line.package.quantity}` : ''}
              </p>
            )}
            <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-4 text-xs text-ink-soft">
              <span>
                {appliedPricing(line.pricing)}
                {line.quantity > 1 && ` (each = ${formatPKR(line.pricing.unitCharge)})`}
              </span>
              <span className="tabular-nums">Deposit {formatPKR(line.pricing.deposit)}</span>
            </div>
            {showAvailability && line.available === false && (
              <p className="mt-0.5 text-xs font-medium text-danger-ink">Not enough available</p>
            )}
          </li>
        ))}
      </ul>

      <dl className="mt-4 ml-auto max-w-xs space-y-1.5 text-sm">
        <div className="flex justify-between gap-4 text-ink-soft">
          <dt>Billable duration</dt>
          <dd>{durationLabel(pricing.billableHours)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt>Rental charges</dt>
          <dd className="tabular-nums">{formatPKR(pricing.rentalSubtotal)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt>Refundable deposits</dt>
          <dd className="tabular-nums">{formatPKR(pricing.depositTotal)}</dd>
        </div>
        <div className="flex justify-between gap-4 border-t border-line pt-1.5 text-base font-semibold">
          <dt>Total payable</dt>
          <dd className="tabular-nums" data-testid="total-payable">
            {formatPKR(pricing.totalPayable)}
          </dd>
        </div>
      </dl>
    </div>
  );
}
