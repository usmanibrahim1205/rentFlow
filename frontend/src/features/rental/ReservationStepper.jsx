import { Check } from 'lucide-react';
import { TERMINAL } from './reservationStatus.js';

// Real lifecycle stages the backend models (reservations.service.js), not a
// fabricated progress bar: every reservation that isn't rejected/cancelled/
// expired passes through these in order.
const STAGES = ['Requested', 'Confirmed', 'Picked up', 'Returned'];

const STAGE_INDEX = {
  pending_confirmation: 0,
  confirmed: 1,
  preparing: 1,
  ready_for_pickup: 1,
  active: 2,
  partially_returned: 2,
  overdue: 2,
  awaiting_inspection: 3,
  completed: 3,
};

/**
 * Compact lifecycle stepper for a reservation card. Only renders for statuses
 * that actually move through the stages above; `rejected` / `cancelled` /
 * `expired` are dead ends with no stepper (their status pill already says so).
 */
export default function ReservationStepper({ status }) {
  if (TERMINAL.has(status)) return null;
  const current = STAGE_INDEX[status] ?? 0;
  const overdue = status === 'overdue';
  return (
    <ol aria-label="Rental progress" className="mt-3 flex items-center">
      {STAGES.map((label, index) => {
        const done = index < current;
        const isCurrent = index === current;
        return (
          <li key={label} className="flex min-w-0 flex-1 items-center last:flex-none">
            <div className="flex min-w-0 flex-col items-center gap-1 text-center">
              <span
                aria-hidden="true"
                className={`flex size-5 shrink-0 items-center justify-center rounded-full text-[0.625rem] font-bold ${
                  done
                    ? 'bg-forest text-ivory'
                    : isCurrent
                      ? `border-2 ${overdue ? 'border-danger' : 'border-forest'} bg-surface`
                      : 'bg-sunken text-muted'
                }`}
              >
                {done ? <Check strokeWidth={3} className="size-3" /> : index + 1}
              </span>
              <span
                className={`hidden truncate text-[0.6875rem] leading-tight sm:block ${
                  done || isCurrent ? 'font-medium text-ink' : 'text-muted'
                }`}
              >
                {label}
              </span>
            </div>
            {index < STAGES.length - 1 && (
              <span
                aria-hidden="true"
                className={`mx-1 h-0.5 min-w-4 flex-1 rounded-full ${done ? 'bg-forest' : 'bg-line'}`}
              />
            )}
          </li>
        );
      })}
      <span className="sr-only">
        {' '}
        — stage {Math.min(current + 1, STAGES.length)} of {STAGES.length}: {STAGES[current]}
      </span>
    </ol>
  );
}
