import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import LoadError from '../../components/ui/LoadError.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import { useResource } from '../../lib/useResource.js';
import { rentalApi } from './rental.api.js';

// Colour is backed by a marker shape AND visually hidden text per day.
const STATUS_STYLES = {
  available: 'bg-success-soft text-success-ink',
  partial: 'bg-warning-soft text-warning-ink',
  unavailable: 'bg-danger-soft text-danger-ink line-through',
  past: 'text-muted line-through decoration-line-strong',
};
const STATUS_TEXT = {
  available: 'available all day',
  partial: 'partly booked',
  unavailable: 'fully booked',
  past: 'past',
};
const LEGEND = [
  ['available', 'Available all day'],
  ['partial', 'Partly booked'],
  ['unavailable', 'Fully booked'],
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function currentMonth() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' })
    .format(new Date())
    .slice(0, 7);
}
function shiftMonth(month, delta) {
  const [year, m] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, m - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

/**
 * Month view of aggregate availability for one equipment item. Shows only
 * day statuses and unit counts — never other customers' bookings.
 */
export default function AvailabilityCalendar({ slug }) {
  const [month, setMonth] = useState(currentMonth);
  const calendar = useResource(
    (signal) => rentalApi.calendar(slug, month, { signal }),
    `calendar:${slug}:${month}`,
  );
  const label = new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}-01T00:00:00Z`));
  const firstWeekday = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first

  return (
    <section aria-labelledby="calendar-heading">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 id="calendar-heading" className="type-section">
          Availability
        </h2>
        <div className="flex items-center gap-2">
          <IconButton
            icon={ChevronLeft}
            label="Previous month"
            size="sm"
            disabled={month <= currentMonth()}
            onClick={() => setMonth((m) => shiftMonth(m, -1))}
          />
          <span className="min-w-28 text-center text-sm tabular-nums" aria-live="polite">
            {label}
          </span>
          <IconButton
            icon={ChevronRight}
            label="Next month"
            size="sm"
            onClick={() => setMonth((m) => shiftMonth(m, 1))}
          />
        </div>
      </div>

      {calendar.status === 'error' ? (
        <div className="mt-3">
          <LoadError error={calendar.error} onRetry={calendar.reload} what="availability" />
        </div>
      ) : (
        <div
          className={`mt-3 grid grid-cols-7 gap-1 text-center text-xs ${calendar.status === 'loading' ? 'opacity-50' : ''}`}
          aria-busy={calendar.status === 'loading'}
        >
          {WEEKDAYS.map((day) => (
            <div key={day} className="py-1 text-muted">
              {day}
            </div>
          ))}
          {Array.from({ length: firstWeekday }, (_, i) => (
            <div key={`pad-${i}`} />
          ))}
          {(calendar.data?.month === month ? calendar.data.days : []).map((day) => (
            <div
              key={day.date}
              title={
                day.status === 'past'
                  ? undefined
                  : `${day.date}: ${day.availableUnits} unit${day.availableUnits === 1 ? '' : 's'} free all day`
              }
              className={`relative rounded-xs py-1.5 tabular-nums ${STATUS_STYLES[day.status]}`}
            >
              {Number(day.date.slice(8))}
              <span className="sr-only">, {STATUS_TEXT[day.status]}</span>
              {day.status === 'partial' && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 bg-warning"
                />
              )}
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
      </ul>
    </section>
  );
}
