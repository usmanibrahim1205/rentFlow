import TextField from '../../components/form/TextField.jsx';
import { checkPeriod, durationLabel, nextHourInput } from '../../lib/time.js';

const HOUR = 60 * 60 * 1000;

/**
 * Pickup/return inputs for the common rental period (Asia/Karachi time).
 * `showErrors` delays messages until the customer has interacted.
 */
export default function PeriodPicker({ period, onChange, showErrors = true, compact = false }) {
  const check = checkPeriod(period);
  const hours = check.valid
    ? Math.ceil((new Date(check.endAt) - new Date(check.startAt)) / HOUR)
    : null;

  return (
    <div>
      <div className={`grid gap-4 ${compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2'}`}>
        <TextField
          label="Pickup"
          type="datetime-local"
          name="start"
          min={nextHourInput()}
          step={900}
          value={period.start}
          onChange={(event) => onChange({ start: event.target.value })}
          error={showErrors && period.start ? check.errors.start : undefined}
        />
        <TextField
          label="Return"
          type="datetime-local"
          name="end"
          min={period.start || nextHourInput(2)}
          step={900}
          value={period.end}
          onChange={(event) => onChange({ end: event.target.value })}
          error={showErrors && period.end ? check.errors.end : undefined}
        />
      </div>
      <p className="mt-2 text-xs text-muted">
        Times are Pakistan time (PKT).{' '}
        {hours !== null && <span className="text-ink-soft">Billable: {durationLabel(hours)}.</span>}
      </p>
    </div>
  );
}
