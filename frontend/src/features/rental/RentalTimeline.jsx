import { Check, CircleAlert, X } from 'lucide-react';
import { formatDateTime } from '../../lib/time.js';
import { TERMINAL } from './reservationStatus.js';

/**
 * Customer rental progress (Phase 9C). Built only from the reservation the
 * API returns: status, statusHistory, lifecycle and completion. Times shown
 * are recorded events; scheduled times are labelled "Scheduled"/"Due" and
 * nothing is shown when no time exists. Not a simple line:
 *  - rejected / cancelled / expired end the timeline with that outcome;
 *  - overdue and partially returned are their own (current) states.
 * No asset codes, internal notes, evidence or maintenance details exist in
 * this data, so none can appear.
 */

const lastAt = (r, status) =>
  [...(r.statusHistory ?? [])].reverse().find((h) => h.to === status)?.at ?? null;

// Which step is "current" for each live status (index into STEPS).
const CURRENT = {
  pending_confirmation: 1,
  confirmed: 2,
  preparing: 2,
  ready_for_pickup: 3,
  active: 4,
  overdue: 4,
  partially_returned: 4,
  awaiting_inspection: 5,
  completed: 6,
};

function steps(r) {
  const s = r.status;
  const current = {
    1: { label: 'Waiting for confirmation' },
    2: { label: s === 'preparing' ? 'Being prepared' : 'Preparation' },
    3: { label: 'Ready — collect at pickup', note: `Pickup from ${formatDateTime(r.startAt)}` },
    4:
      s === 'overdue'
        ? { label: 'Return overdue', note: `Was due ${formatDateTime(r.endAt)}`, tone: 'danger' }
        : s === 'partially_returned'
          ? {
              label: 'Partly returned',
              note: `Rest due ${formatDateTime(r.endAt)}`,
              tone: 'warning',
            }
          : { label: 'With you', note: `Return due ${formatDateTime(r.endAt)}` },
    5: { label: 'Being inspected' },
  };
  return [
    { label: 'Request submitted', at: lastAt(r, 'pending_confirmation') ?? r.createdAt },
    { label: 'Request confirmed', at: lastAt(r, 'confirmed'), ...(CURRENT[s] === 1 && current[1]) },
    {
      label: 'Prepared',
      at: lastAt(r, 'ready_for_pickup'),
      ...(CURRENT[s] === 2 && current[2]),
    },
    {
      label: 'Picked up',
      at: r.lifecycle?.checkedOutAt ?? null,
      ...(CURRENT[s] === 3 && current[3]),
    },
    {
      label: 'Returned',
      at: lastAt(r, 'awaiting_inspection'),
      ...(CURRENT[s] === 4 && current[4]),
      ...(CURRENT[s] < 4 && { note: `Return due ${formatDateTime(r.endAt)}` }),
    },
    {
      // 'Completed', not 'settled': a completed rental can still owe a balance.
      label: 'Rental completed',
      at: r.completion?.at ?? lastAt(r, 'completed'),
      ...(CURRENT[s] === 5 && current[5]),
    },
  ];
}

// Worded differently from the status badge so each label is unique on the page.
const OUTCOME = {
  rejected: 'Not accepted',
  cancelled: 'Reservation cancelled',
  expired: 'Request expired',
};

export default function RentalTimeline({ reservation: r }) {
  let list;
  let currentIndex;
  if (TERMINAL.has(r.status)) {
    // Steps actually reached, then the outcome. Nothing after it.
    const reached = steps(r).filter((step, i) => i === 0 || step.at);
    list = [
      ...reached.map((step) => ({ ...step, note: undefined })),
      { label: OUTCOME[r.status], at: lastAt(r, r.status), tone: 'ended' },
    ];
    currentIndex = list.length - 1;
  } else {
    list = steps(r);
    currentIndex = CURRENT[r.status] ?? 0;
  }

  return (
    <ol className="relative" aria-label="Rental progress">
      {list.map((step, index) => {
        const done = index < currentIndex || (r.status === 'completed' && index <= currentIndex);
        const current = index === currentIndex && r.status !== 'completed';
        const ended = step.tone === 'ended';
        const state = ended ? 'outcome' : done ? 'done' : current ? 'current' : 'upcoming';
        const marker =
          state === 'done'
            ? 'border-ink bg-ink text-canvas'
            : state === 'outcome'
              ? 'border-line-strong bg-sunken text-ink-soft'
              : state === 'current'
                ? step.tone === 'danger'
                  ? 'border-danger bg-danger-soft text-danger-ink'
                  : 'border-ink bg-lime text-carbon'
                : 'border-line-strong bg-surface text-muted';
        return (
          <li
            key={`${step.label}-${index}`}
            className="relative flex gap-3 pb-5 last:pb-0"
            aria-current={current ? 'step' : undefined}
          >
            {index < list.length - 1 && (
              <span
                aria-hidden="true"
                className={`absolute top-6 bottom-0 left-[11px] w-px ${done ? 'bg-ink' : 'bg-line-strong/60'}`}
              />
            )}
            <span
              aria-hidden="true"
              className={`relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full border ${marker}`}
            >
              {state === 'done' && <Check className="size-3.5" strokeWidth={2.5} />}
              {state === 'outcome' && <X className="size-3.5" />}
              {state === 'current' && step.tone === 'danger' && (
                <CircleAlert className="size-3.5" />
              )}
              {state === 'current' && step.tone !== 'danger' && (
                <span className="size-1.5 rounded-full bg-carbon" />
              )}
            </span>
            <div className="min-w-0 pt-0.5 text-sm">
              <p
                className={
                  state === 'upcoming'
                    ? 'text-muted'
                    : step.tone === 'danger' && current
                      ? 'font-semibold text-danger-ink'
                      : 'font-medium text-ink'
                }
              >
                {step.label}
                <span className="sr-only">
                  {
                    {
                      done: ' (done)',
                      current: ' (current step)',
                      upcoming: ' (not yet)',
                      outcome: ' (final outcome)',
                    }[state]
                  }
                </span>
              </p>
              {step.at && (state === 'done' || state === 'outcome') && (
                <p className="text-xs text-muted tabular-nums">
                  <time dateTime={step.at}>{formatDateTime(step.at)}</time>
                </p>
              )}
              {step.note && state !== 'done' && (
                <p className="text-xs text-ink-soft tabular-nums">
                  {state === 'upcoming' ? 'Scheduled · ' : ''}
                  {step.note}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
