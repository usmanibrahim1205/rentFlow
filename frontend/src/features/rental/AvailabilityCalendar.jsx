import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import IconButton from '../../components/ui/IconButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import {
  datePart,
  karachiToday,
  rangeRole,
  selectDate,
  shiftDate,
  shiftMonth,
} from './calendarSelection.js';
import { rentalApi } from './rental.api.js';

// Colour is always backed by text (visually hidden per day) and a legend.
const STATUS_STYLES = {
  available: 'bg-success-soft text-success-ink',
  limited: 'bg-warning-soft text-warning-ink',
  unavailable: 'bg-danger-soft text-danger-ink line-through',
  past: 'text-muted line-through decoration-line-strong',
};
const STATUS_TEXT = {
  available: 'available all day',
  limited: 'limited — free for part of the day only',
  unavailable: 'not available',
  past: 'past',
};
const LEGEND = [
  ['available', 'Available all day'],
  ['limited', 'Limited (part of the day)'],
  ['unavailable', 'Not available'],
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MAX_MONTHS_AHEAD = 12;

const monthLabel = (month) =>
  new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
const dayLabel = (date) =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));

/** Month data for one listing and quantity (TanStack Query; previous month kept while loading). */
function useAvailabilityCalendar(kind, slug, month, quantity) {
  return useQuery({
    queryKey: ['calendar', kind, slug, month, quantity],
    queryFn: ({ signal }) => rentalApi.calendar(kind, slug, { month, quantity }, { signal }),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

function countText(kind, day, quantity) {
  if (day.status === 'past') return '';
  const free = kind === 'package' ? day.availablePackages : day.availableUnits;
  const noun = kind === 'package' ? 'complete set' : 'unit';
  return `${free} ${noun}${free === 1 ? '' : 's'} free all day (you need ${quantity})`;
}

/**
 * Month view of date-specific availability (Batch A) for equipment or a package, for the
 * customer's quantity. Choosing days sets the rental period's pickup and return dates
 * (times are kept and edited in the period fields). Keyboard: arrow keys move by day or
 * week, Home/End to the week's ends, Page Up/Down change month, Enter/Space choose.
 *
 * Informational only: nothing is held until a reservation request is submitted, and the
 * request is checked again then.
 */
export default function AvailabilityCalendar({
  kind = 'equipment',
  slug,
  quantity = 1,
  period = { start: '', end: '' },
  onSelectPeriod,
}) {
  const today = karachiToday();
  const firstMonth = today.slice(0, 7);
  const lastMonth = shiftMonth(firstMonth, MAX_MONTHS_AHEAD);
  const [month, setMonth] = useState(() => {
    const chosen = datePart(period.start).slice(0, 7);
    return chosen && chosen >= firstMonth && chosen <= lastMonth ? chosen : firstMonth;
  });
  const [phase, setPhase] = useState('start');
  const [focused, setFocused] = useState(null);
  const gridRef = useRef(null);
  const moveFocus = useRef(false);

  const calendar = useAvailabilityCalendar(kind, slug, month, quantity);
  const days = calendar.data?.month === month ? calendar.data.days : [];
  const loading = calendar.isPending || calendar.isPlaceholderData;
  const firstWeekday = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
  const active =
    focused && focused.startsWith(month)
      ? focused
      : (days.find((d) => d.date >= today)?.date ?? days[0]?.date);

  useEffect(() => {
    if (!moveFocus.current || !active) return;
    moveFocus.current = false;
    gridRef.current?.querySelector(`[data-date="${active}"]`)?.focus();
  }, [active, calendar.data]);

  function go(date) {
    const target = date.slice(0, 7);
    if (target < firstMonth || target > lastMonth) return;
    moveFocus.current = true;
    setFocused(date);
    if (target !== month) setMonth(target);
  }

  function onKeyDown(event, date) {
    const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
    const moves = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -weekday,
      End: 6 - weekday,
    };
    if (event.key in moves) {
      event.preventDefault();
      go(shiftDate(date, moves[event.key]));
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      const next = shiftMonth(date.slice(0, 7), event.key === 'PageUp' ? -1 : 1);
      const lastDay = shiftDate(`${shiftMonth(next, 1)}-01`, -1).slice(8);
      go(`${next}-${date.slice(8) > lastDay ? lastDay : date.slice(8)}`);
    }
  }

  function choose(day) {
    if (day.status === 'past' || !onSelectPeriod) return;
    const next = selectDate(period, day.date, phase);
    setPhase(next.phase);
    setFocused(day.date);
    onSelectPeriod(next.period);
  }

  // Pad to whole weeks so every row has seven cells (grid semantics).
  const cells = [...Array.from({ length: firstWeekday }, () => null), ...days];
  while (cells.length % 7 !== 0) cells.push(null);
  const rows = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
  const headingId = `calendar-heading-${kind}`;
  const hint =
    phase === 'end' && datePart(period.start)
      ? 'Now choose the return date.'
      : 'Choose a pickup date, then a return date.';

  return (
    <section aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 id={headingId} className="text-[0.9375rem] font-bold text-ink">
          Availability{quantity > 1 ? ` for ${quantity}` : ''}
        </h3>
        <div className="flex items-center gap-2">
          <IconButton
            icon={ChevronLeft}
            label="Previous month"
            size="sm"
            className="max-lg:size-10"
            disabled={month <= firstMonth}
            onClick={() => setMonth((m) => shiftMonth(m, -1))}
          />
          <span className="min-w-32 text-center text-sm tabular-nums" aria-live="polite">
            {monthLabel(month)}
          </span>
          <IconButton
            icon={ChevronRight}
            label="Next month"
            size="sm"
            className="max-lg:size-10"
            disabled={month >= lastMonth}
            onClick={() => setMonth((m) => shiftMonth(m, 1))}
          />
        </div>
      </div>
      {onSelectPeriod && <p className="mt-1 text-xs text-muted">{hint}</p>}

      {calendar.isError && !calendar.data ? (
        <div className="mt-3">
          <LoadError error={calendar.error} onRetry={calendar.refetch} what="availability" />
        </div>
      ) : (
        <div
          ref={gridRef}
          role="grid"
          aria-labelledby={headingId}
          aria-busy={loading || undefined}
          className={`mt-3 text-center text-xs transition-opacity ${loading ? 'opacity-50' : ''}`}
        >
          <div role="row" className="grid grid-cols-7 gap-1">
            {WEEKDAYS.map((day) => (
              <div key={day} role="columnheader" className="py-1 text-muted">
                <abbr title={day} className="no-underline">
                  {day}
                </abbr>
              </div>
            ))}
          </div>
          {rows.map((row, index) => (
            <div key={index} role="row" className="mt-1 grid grid-cols-7 gap-1">
              {row.map((day, cell) => {
                if (!day) return <div key={`pad-${index}-${cell}`} role="gridcell" />;
                const role = rangeRole(period, day.date);
                const selected = role === 'start' || role === 'end';
                return (
                  <div key={day.date} role="gridcell" aria-selected={selected}>
                    <button
                      type="button"
                      data-date={day.date}
                      tabIndex={day.date === active ? 0 : -1}
                      disabled={!onSelectPeriod}
                      aria-disabled={day.status === 'past' || undefined}
                      onClick={() => choose(day)}
                      onKeyDown={(event) => onKeyDown(event, day.date)}
                      onFocus={() => setFocused(day.date)}
                      title={countText(kind, day, quantity) || undefined}
                      className={`relative flex min-h-10 w-full items-center justify-center rounded-xs tabular-nums focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-forest sm:min-h-9 ${
                        STATUS_STYLES[day.status]
                      } ${selected ? 'ring-2 ring-forest ring-offset-1 font-bold' : ''} ${
                        role === 'between' ? 'ring-1 ring-forest/40' : ''
                      } ${day.status === 'past' ? 'cursor-default' : 'cursor-pointer'}`}
                    >
                      {Number(day.date.slice(8))}
                      <span className="sr-only">
                        {`, ${dayLabel(day.date)}, ${STATUS_TEXT[day.status]}`}
                        {day.status !== 'past' ? `, ${countText(kind, day, quantity)}` : ''}
                        {role === 'start' ? ', pickup date' : role === 'end' ? ', return date' : ''}
                      </span>
                      {day.status === 'limited' && (
                        <span
                          aria-hidden="true"
                          className="absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 bg-warning"
                        />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
        {LEGEND.map(([status, text]) => (
          <li key={status} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`size-3 rounded-xs ${STATUS_STYLES[status]}`} />
            {text}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="size-3 rounded-xs ring-2 ring-forest" />
          Your dates
        </li>
      </ul>
      <p className="mt-2 text-xs text-muted">
        Pakistan time. A guide only — nothing is held until you submit a reservation request, which
        is checked again.
      </p>
    </section>
  );
}
