import DateTimeField from '../../components/form/DateTimeField.jsx';
import { checkPeriod, durationLabel, nextHourInput } from '../../lib/time.js';

const HOUR = 60 * 60 * 1000;

/**
 * Pickup/return inputs for the common rental period (Asia/Karachi time).
 * `showErrors` delays messages until the customer has interacted.
 */
export default function PeriodPicker({ period, onChange, showErrors = true }) {
  const check = checkPeriod(period);
  const hours = check.valid
    ? Math.ceil((new Date(check.endAt) - new Date(check.startAt)) / HOUR)
    : null;

  return (
    <div className="@container">
      <div className="grid gap-4 min-[480px]:grid-cols-2 md:max-lg:grid-cols-1 md:max-lg:@md:grid-cols-2">
        <DateTimeField
          label="Pickup"
          name="start"
          hint={null}
          min={nextHourInput()}
          step={900}
          value={period.start}
          onChange={(event) => onChange({ start: event.target.value })}
          error={showErrors && period.start ? check.errors.start : undefined}
        />
        <DateTimeField
          label="Return"
          name="end"
          hint={null}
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
