import {
  CalendarCheck,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Hourglass,
  Package,
  PackageCheck,
  ScanSearch,
} from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Button from '../../components/ui/Button.jsx';
import Card from '../../components/ui/Card.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { iconButtonClass } from '../../components/ui/styles.js';
import { UNIT_STATUS_LABELS } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { inventoryApi } from '../inventory/inventory.api.js';
import { vendorReservationsApi } from './vendorReservations.api.js';

const DAYS = 14;
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
// Calendar dates are business (PKT) dates as plain YYYY-MM-DD strings, formatted in UTC
// so the label is the date itself, never shifted by the browser's zone.
const utc = (isoDate) => new Date(`${isoDate}T00:00:00Z`);
const weekdayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
const dayMonthFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const rangeFormat = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

const HATCH =
  'bg-[repeating-linear-gradient(45deg,var(--color-sunken)_0,var(--color-sunken)_4px,transparent_4px,transparent_8px)]';

// Booking bars by the booking's own status (as the calendar API returns it).
// Each kind has a colour, an icon and a border treatment, a legend entry and
// screen-reader text — never colour alone.
const BAR_KINDS = [
  {
    key: 'held',
    label: 'Pending (held)',
    icon: Hourglass,
    statuses: ['pending_confirmation'],
    style: 'border border-dashed border-warning bg-warning-soft text-warning-ink',
  },
  {
    key: 'booked',
    label: 'Confirmed',
    icon: CalendarCheck,
    statuses: ['confirmed', 'preparing', 'ready_for_pickup'],
    style: 'border border-ink bg-ink text-canvas',
  },
  {
    key: 'custody',
    label: 'With customer',
    icon: PackageCheck,
    statuses: ['active', 'overdue', 'partially_returned'],
    style: 'border border-l-4 border-sage bg-brand-soft text-carbon',
  },
  {
    key: 'inspection',
    label: 'Returned — inspection',
    icon: ScanSearch,
    statuses: ['awaiting_inspection'],
    style: 'border border-info/40 bg-info-soft text-info-ink',
  },
];
const kindOf = (status) =>
  BAR_KINDS.find((k) => k.statuses.includes(status)) ?? {
    label: status,
    icon: CalendarDays,
    style: 'border border-line-strong bg-surface text-ink',
  };

function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-ink-soft" aria-label="Legend">
      {BAR_KINDS.map((k) => (
        <li key={k.key} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-3.5 w-6 items-center justify-center rounded-xs ${k.style}`}
          />
          {k.label}
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className={`h-3.5 w-6 rounded-xs border border-line-strong ${HATCH}`}
        />
        Unit not in service
      </li>
    </ul>
  );
}

function UnitAgenda({ units }) {
  return (
    <ul aria-label="Unit booking agenda" className="divide-y divide-line lg:hidden">
      {units.map((unit) => (
        <li key={unit.id} className="min-w-0 p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <Link
              to={`/vendor/units/${unit.id}`}
              className="min-w-0 max-w-full py-1 font-mono text-sm font-semibold text-forest underline-offset-4 wrap-anywhere hover:underline"
            >
              {unit.assetCode}
            </Link>
            <span className="text-xs font-medium text-ink-soft">
              {UNIT_STATUS_LABELS[unit.status]}
            </span>
          </div>
          {unit.bookings.length ? (
            <ul className="mt-2 space-y-2">
              {unit.bookings.map((booking) => {
                const kind = kindOf(booking.status);
                const Icon = kind.icon;
                return (
                  <li key={booking.reservationId}>
                    <Link
                      to={`/vendor/reservations/${booking.reservationId}`}
                      className="block min-h-11 rounded-lg border border-line bg-sunken/40 px-3 py-2.5 hover:bg-brand-soft"
                    >
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-sm font-semibold text-forest">
                          {booking.reference}
                        </span>{' '}
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-soft">
                          <Icon aria-hidden="true" className="size-3.5" />
                          {kind.label}
                        </span>
                      </span>
                      {booking.customerName && (
                        <>
                          {' '}
                          <span className="mt-1 block text-sm wrap-anywhere">
                            {booking.customerName}
                          </span>
                        </>
                      )}{' '}
                      <span className="mt-1 block text-xs leading-5 text-muted tabular-nums">
                        {formatDateTime(booking.startAt)} → {formatDateTime(booking.endAt)}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-muted">No bookings in this period.</p>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * `/vendor/calendar` (Phase R3 design): unit-by-unit schedule of the bookings
 * that hold each physical unit, 14 days at a time in PKT. Read-only — a bar
 * opens its reservation. Positions come straight from the booking times
 * (clipped to the visible range), so the bars are exact, never rounded to days.
 */
export default function VendorCalendarPage() {
  const [params, setParams] = useUrlSearchParams();
  const from = params.get('from') ?? today();
  const equipmentParam = params.get('equipment') ?? '';
  const [selected, setSelected] = useState(equipmentParam);

  const equipmentList = useResource(
    (signal) =>
      inventoryApi
        .equipmentList({ status: 'active', limit: 100, sort: 'name' }, { signal })
        .then((r) => r.items),
    'calendar-equipment',
  );
  const equipmentId = selected || equipmentList.data?.[0]?.id || '';
  const calendar = useResource(
    (signal) =>
      equipmentId
        ? vendorReservationsApi.calendar({ equipment: equipmentId, from, days: DAYS }, { signal })
        : Promise.resolve(null),
    `vendor-calendar:${equipmentId}:${from}`,
  );

  const setFrom = (value) =>
    setParams({ from: value, ...(equipmentId && { equipment: equipmentId }) });
  const days = Array.from({ length: DAYS }, (_, i) => addDays(from, i));
  const todayIso = today();
  const todayIndex = days.indexOf(todayIso);
  const span = calendar.data
    ? new Date(calendar.data.rangeEnd) - new Date(calendar.data.rangeStart)
    : 1;
  const position = (booking) => {
    const rangeStart = new Date(calendar.data.rangeStart).getTime();
    const start = Math.max(new Date(booking.startAt).getTime(), rangeStart);
    const end = Math.min(
      new Date(booking.endAt).getTime(),
      new Date(calendar.data.rangeEnd).getTime(),
    );
    return {
      left: `${((start - rangeStart) / span) * 100}%`,
      width: `${Math.max(((end - start) / span) * 100, 0.8)}%`,
    };
  };
  const equipmentName =
    calendar.data?.equipment?.name ??
    equipmentList.data?.find((item) => item.id === equipmentId)?.name ??
    '';
  const noBookings = calendar.data?.units.every((unit) => unit.bookings.length === 0);
  const columns = `minmax(9.5rem, 11rem) repeat(${DAYS}, minmax(4.25rem, 1fr))`;

  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <div className="min-w-0">
        <h1 className="text-[1.625rem] leading-8 font-semibold tracking-[-0.02em] text-ink sm:text-[1.75rem] sm:leading-9">
          Availability calendar
        </h1>
        <p className="mt-1 text-sm text-ink-soft">
          Physical units and the bookings that hold them, 14 days at a time (PKT). Read-only —
          select a booking to open the reservation and act on it.
        </p>
      </div>

      {/* Toolbar: one set of navigation controls. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
        <InlineSelect
          label="Equipment"
          icon={Package}
          value={equipmentId}
          onChange={(value) => {
            setSelected(value);
            setParams({ from, equipment: value });
          }}
          options={(equipmentList.data ?? []).map((item) => ({
            value: item.id,
            label: item.name,
          }))}
          className="w-full sm:w-72"
        />
        <div className="flex w-full min-w-0 items-center justify-between gap-1 rounded-md border border-line-strong bg-surface p-0.5 sm:w-auto">
          <button
            type="button"
            aria-label="Previous week"
            className={`${iconButtonClass('sm')} shrink-0 rounded-sm max-sm:size-11`}
            onClick={() => setFrom(addDays(from, -7))}
          >
            <ChevronLeft aria-hidden="true" />
          </button>
          <p
            className="flex min-w-0 items-center gap-2 px-1.5 text-center text-sm font-medium text-ink tabular-nums sm:whitespace-nowrap"
            aria-live="polite"
            data-testid="calendar-range"
          >
            <CalendarDays
              aria-hidden="true"
              className="hidden size-4 shrink-0 text-ink-soft sm:block"
            />
            <span>
              {rangeFormat.format(utc(days[0]))} – {rangeFormat.format(utc(days[DAYS - 1]))}
            </span>
          </p>
          <button
            type="button"
            aria-label="Next week"
            className={`${iconButtonClass('sm')} shrink-0 rounded-sm max-sm:size-11`}
            onClick={() => setFrom(addDays(from, 7))}
          >
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
        <Button
          variant="secondary"
          className="min-h-9"
          disabled={from === todayIso}
          onClick={() => setFrom(todayIso)}
        >
          Today
        </Button>
        <div className="hidden w-full lg:block xl:ml-auto xl:w-auto">
          <Legend />
        </div>
      </div>

      {equipmentList.status === 'error' ? (
        <LoadError error={equipmentList.error} onRetry={equipmentList.reload} what="equipment" />
      ) : equipmentList.data && equipmentList.data.length === 0 ? (
        <Card className="p-4">
          <EmptyState compact icon={Package} title="No active equipment">
            Add equipment and units first.
          </EmptyState>
        </Card>
      ) : calendar.status === 'error' ? (
        <LoadError error={calendar.error} onRetry={calendar.reload} what="the calendar" />
      ) : !calendar.data ? (
        <Card className="p-4">
          <LoadingState label="Loading calendar" />
        </Card>
      ) : calendar.data.units.length === 0 ? (
        <Card className="p-4">
          <EmptyState compact icon={Package} title="This equipment has no physical units yet">
            Add units to see their bookings here.
          </EmptyState>
        </Card>
      ) : (
        <Card
          aria-labelledby="calendar-caption"
          className={`overflow-hidden transition-opacity ${
            calendar.status === 'loading' ? 'opacity-60' : ''
          }`}
        >
          <h2 id="calendar-caption" className="sr-only">
            {equipmentName} units, {rangeFormat.format(utc(days[0]))} to{' '}
            {rangeFormat.format(utc(days[DAYS - 1]))}
          </h2>
          <UnitAgenda units={calendar.data.units} />
          {/* Controlled scrolling: the grid scrolls inside the card, never the page. */}
          <div
            role="region"
            aria-label="Unit timeline"
            tabIndex={0}
            aria-busy={calendar.status === 'loading'}
            className="scrollbar-subtle hidden max-h-[70vh] overflow-auto focus-visible:outline-offset-[-2px] lg:block"
          >
            <div className="min-w-[68rem]">
              {/* Date header (sticky on vertical scroll) */}
              <div
                className="sticky top-0 z-20 grid border-b border-line bg-surface"
                style={{ gridTemplateColumns: columns }}
              >
                <div className="sticky left-0 z-10 flex items-end border-r border-line bg-surface px-4 py-2.5 text-xs font-semibold text-ink-soft">
                  Unit
                </div>
                {days.map((day, index) => {
                  const isToday = index === todayIndex;
                  return (
                    <div
                      key={day}
                      aria-current={isToday ? 'date' : undefined}
                      className={`border-l border-line px-1 py-2 text-center text-xs ${
                        isToday ? 'bg-brand-soft text-carbon' : 'text-ink-soft'
                      }`}
                    >
                      <span className={`block ${isToday ? 'font-semibold' : 'font-medium'}`}>
                        {weekdayFormat.format(utc(day))}
                      </span>
                      <span className="block text-muted tabular-nums">
                        {isToday ? 'Today' : dayMonthFormat.format(utc(day))}
                      </span>
                    </div>
                  );
                })}
              </div>

              {calendar.data.units.map((unit) => {
                const outOfService = unit.status !== 'available';
                return (
                  <div
                    key={unit.id}
                    className="grid border-b border-line last:border-b-0"
                    style={{ gridTemplateColumns: columns }}
                  >
                    {/* Unit label (sticky on horizontal scroll) */}
                    <div className="sticky left-0 z-10 min-w-0 border-r border-line bg-surface px-4 py-2.5">
                      <Link
                        to={`/vendor/units/${unit.id}`}
                        className="font-mono text-[0.8125rem] font-semibold text-ink underline-offset-4 hover:underline"
                      >
                        {unit.assetCode}
                      </Link>
                      {outOfService ? (
                        <p className="text-xs font-medium text-warning-ink">
                          {UNIT_STATUS_LABELS[unit.status]}
                        </p>
                      ) : (
                        <p className="truncate text-xs text-muted" title={equipmentName}>
                          {equipmentName}
                        </p>
                      )}
                    </div>

                    {/* Booking track across every day column */}
                    <div
                      className={`relative h-14 ${outOfService ? HATCH : ''}`}
                      style={{ gridColumn: '2 / -1' }}
                    >
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0"
                        style={{
                          backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent calc(100% / ${DAYS} - 1px), var(--color-line) calc(100% / ${DAYS} - 1px), var(--color-line) calc(100% / ${DAYS}))`,
                        }}
                      />
                      {todayIndex >= 0 && (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-y-0 bg-brand-soft/50"
                          style={{
                            left: `${(todayIndex / DAYS) * 100}%`,
                            width: `${100 / DAYS}%`,
                          }}
                        />
                      )}
                      {outOfService && (
                        <span className="sr-only">
                          {unit.assetCode} is not in service ({UNIT_STATUS_LABELS[unit.status]}).
                        </span>
                      )}
                      {unit.bookings.map((booking) => {
                        const kind = kindOf(booking.status);
                        const Icon = kind.icon;
                        return (
                          <Link
                            key={booking.reservationId}
                            to={`/vendor/reservations/${booking.reservationId}`}
                            aria-describedby={`bar-${unit.id}-${booking.reservationId}`}
                            title={`${booking.reference} · ${booking.customerName} · ${formatDateTime(booking.startAt)} → ${formatDateTime(booking.endAt)} PKT`}
                            className={`absolute top-2.5 flex h-9 items-center gap-1.5 overflow-hidden rounded-md px-2 text-xs font-medium whitespace-nowrap shadow-card transition-[filter,box-shadow] duration-(--duration-fast) hover:shadow-card-hover hover:brightness-[0.97] focus-visible:z-10 ${kind.style}`}
                            style={position(booking)}
                          >
                            <Icon
                              aria-hidden="true"
                              className="size-3.5 shrink-0"
                              strokeWidth={2}
                            />
                            <span className="truncate">
                              <span className="font-mono font-semibold">{booking.reference}</span>
                              {booking.customerName && (
                                <span className="font-normal opacity-80">
                                  {' '}
                                  · {booking.customerName}
                                </span>
                              )}
                            </span>
                          </Link>
                        );
                      })}
                      {unit.bookings.map((booking) => (
                        <span
                          key={booking.reservationId}
                          id={`bar-${unit.id}-${booking.reservationId}`}
                          className="sr-only"
                        >
                          {`${kindOf(booking.status).label}, ${booking.customerName}, ${formatDateTime(booking.startAt)} to ${formatDateTime(booking.endAt)}`}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <p className="border-t border-line px-4 py-2.5 text-xs text-muted">
            {noBookings ? (
              'No bookings hold these units in this fortnight. '
            ) : (
              <span className="hidden lg:inline">
                Bars show each booking’s exact pickup and return times.{' '}
              </span>
            )}
            <span className="hidden lg:inline">An empty cell is not a guarantee. </span>
            Availability for a new booking also depends on turnaround buffers and unit status, and
            is checked when it is made.
          </p>
        </Card>
      )}
    </div>
  );
}
