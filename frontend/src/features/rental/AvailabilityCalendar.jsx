import { useState } from 'react';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
import { useResource } from '../../lib/useResource.js';
import { rentalApi } from './rental.api.js';

const STATUS_STYLES = {
  available: 'bg-success/10 text-success',
  partial: 'bg-accent/10 text-accent-strong',
  unavailable: 'bg-danger/10 text-danger line-through',
  past: 'text-line',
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
      <div className="flex items-center justify-between gap-3">
        <h2 id="calendar-heading" className="text-base font-semibold">
          Availability
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={buttonStyles.small}
            disabled={month <= currentMonth()}
            onClick={() => setMonth((m) => shiftMonth(m, -1))}
            aria-label="Previous month"
          >
            ←
          </button>
          <span className="w-32 text-center text-sm" aria-live="polite">
            {label}
          </span>
          <button
            type="button"
            className={buttonStyles.small}
            onClick={() => setMonth((m) => shiftMonth(m, 1))}
            aria-label="Next month"
          >
            →
          </button>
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
              className={`rounded py-1.5 tabular-nums ${STATUS_STYLES[day.status]}`}
            >
              {Number(day.date.slice(8))}
            </div>
          ))}
        </div>
      )}
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
        {LEGEND.map(([status, text]) => (
          <li key={status} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`size-3 rounded ${STATUS_STYLES[status]}`} />
            {text}
          </li>
        ))}
      </ul>
    </section>
  );
}
