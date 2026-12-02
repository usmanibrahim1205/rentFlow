import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonClass, filterSelectStyles } from '../../components/ui/styles.js';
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
const dayLabel = (isoDate) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${isoDate}T00:00:00Z`),
  );

// Booking bars by the booking's own status (as the calendar API returns it).
// Each style is paired with a legend entry and screen-reader text — never colour alone.
const BAR_KINDS = [
  {
    key: 'held',
    label: 'Pending (held)',
    statuses: ['pending_confirmation'],
    style: 'border border-dashed border-warning bg-warning-soft text-warning-ink',
  },
  {
    key: 'booked',
    label: 'Confirmed',
    statuses: ['confirmed', 'preparing', 'ready_for_pickup'],
    style: 'bg-ink text-canvas',
  },
  {
    key: 'custody',
    label: 'With customer',
    statuses: ['active', 'overdue', 'partially_returned'],
    style: 'border-l-4 border-lime bg-graphite text-canvas',
  },
  {
    key: 'inspection',
    label: 'Returned — inspection',
    statuses: ['awaiting_inspection'],
    style: 'border border-line-strong bg-sunken text-ink',
  },
];
const kindOf = (status) =>
  BAR_KINDS.find((k) => k.statuses.includes(status)) ?? {
    label: status,
    style: 'border border-line-strong bg-surface text-ink',
  };

/** `/vendor/calendar`: unit-by-unit schedule of pending and confirmed bookings. */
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

  return (
    <div className="pb-12">
      <div className="pt-6 sm:pt-8">
        <h1 className="type-title">Availability calendar</h1>
        <p className="mt-1 text-sm text-ink-soft">
          Physical units and their bookings, 14 days at a time (PKT). Read-only: open a booking to
          act on it.
        </p>
      </div>

      <div className="mt-6 flex flex-wrap items-end gap-3 border-y border-line py-4">
        <label className="text-sm">
          <span className="block text-xs text-muted">Equipment</span>
          <select
            aria-label="Equipment"
            className={`${filterSelectStyles} mt-1`}
            value={equipmentId}
            onChange={(event) => {
              setSelected(event.target.value);
              setParams({ from, equipment: event.target.value });
            }}
          >
            {(equipmentList.data ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={buttonClass('secondary', 'sm')}
            onClick={() => setFrom(addDays(from, -7))}
          >
            Previous week
          </button>
          <button
            type="button"
            className={buttonClass('secondary', 'sm')}
            onClick={() => setFrom(today())}
          >
            Today
          </button>
          <button
            type="button"
            className={buttonClass('secondary', 'sm')}
            onClick={() => setFrom(addDays(from, 7))}
          >
            Next week
          </button>
        </div>
        <ul
          className="flex w-full flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft lg:ml-auto lg:w-auto"
          aria-label="Legend"
        >
          {BAR_KINDS.map((k) => (
            <li key={k.key} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={`h-3 w-5 rounded-xs ${k.style}`} />
              {k.label}
            </li>
          ))}
          <li className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-3 w-5 rounded-xs border border-line-strong bg-[repeating-linear-gradient(45deg,var(--color-sunken)_0,var(--color-sunken)_3px,var(--color-surface)_3px,var(--color-surface)_6px)]"
            />
            Unit not in service
          </li>
        </ul>
      </div>

      {equipmentList.status === 'error' ? (
        <LoadError error={equipmentList.error} onRetry={equipmentList.reload} what="equipment" />
      ) : equipmentList.data && equipmentList.data.length === 0 ? (
        <div className="py-6">
          <EmptyState title="No active equipment">Add equipment and units first.</EmptyState>
        </div>
      ) : calendar.status === 'error' ? (
        <div className="py-6">
          <LoadError error={calendar.error} onRetry={calendar.reload} what="the calendar" />
        </div>
      ) : !calendar.data ? (
        <LoadingState label="Loading calendar" />
      ) : calendar.data.units.length === 0 ? (
        <div className="py-6">
          <EmptyState title="This equipment has no physical units yet" />
        </div>
      ) : (
        <div className="overflow-x-auto pt-4" aria-busy={calendar.status === 'loading'}>
          <div className="min-w-[56rem]">
            <div className="grid grid-cols-[9rem_1fr] text-xs text-muted">
              <div />
              <div
                className="grid"
                style={{ gridTemplateColumns: `repeat(${DAYS}, minmax(0, 1fr))` }}
              >
                {days.map((day) => (
                  <div key={day} className="border-l border-line px-1 pb-1">
                    {dayLabel(day)}
                  </div>
                ))}
              </div>
            </div>
            {calendar.data.units.map((unit) => (
              <div key={unit.id} className="grid grid-cols-[9rem_1fr] border-t border-line">
                <div className="py-2 pr-2">
                  <Link
                    to={`/vendor/units/${unit.id}`}
                    className="font-mono text-xs font-medium hover:underline"
                  >
                    {unit.assetCode}
                  </Link>
                  {unit.status !== 'available' && (
                    <p className="text-xs text-muted">{UNIT_STATUS_LABELS[unit.status]}</p>
                  )}
                </div>
                <div
                  className={`relative h-12 ${unit.status !== 'available' ? 'bg-[repeating-linear-gradient(45deg,var(--color-sunken)_0,var(--color-sunken)_4px,transparent_4px,transparent_8px)]' : ''}`}
                  style={{
                    backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent calc(100% / ${DAYS} - 1px), var(--color-line) calc(100% / ${DAYS} - 1px), var(--color-line) calc(100% / ${DAYS}))`,
                  }}
                >
                  {unit.bookings.map((booking) => (
                    <Link
                      key={booking.reservationId}
                      to={`/vendor/reservations/${booking.reservationId}`}
                      aria-describedby={`bar-${unit.id}-${booking.reservationId}`}
                      title={`${booking.reference} · ${booking.customerName} · ${formatDateTime(booking.startAt)} → ${formatDateTime(booking.endAt)}`}
                      className={`absolute top-2 flex h-8 items-center overflow-hidden rounded-xs px-1.5 text-xs whitespace-nowrap ${kindOf(booking.status).style}`}
                      style={position(booking)}
                    >
                      {booking.reference}
                    </Link>
                  ))}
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
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
