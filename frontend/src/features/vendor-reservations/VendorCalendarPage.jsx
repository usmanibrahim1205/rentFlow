import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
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

const BAR_STYLES = {
  confirmed: 'bg-ink text-paper',
  pending_confirmation: 'border border-dashed border-accent-strong bg-accent/15 text-accent-strong',
};

/** `/vendor/calendar`: unit-by-unit schedule of pending and confirmed bookings. */
export default function VendorCalendarPage() {
  const [params, setParams] = useSearchParams();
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
    `calendar:${equipmentId}:${from}`,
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
      <PageHeader
        title="Availability calendar"
        meta={<span>Physical units and their pending and confirmed bookings (PKT).</span>}
      />

      <div className="flex flex-wrap items-end gap-3 border-y border-line py-4">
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
            className={buttonStyles.small}
            onClick={() => setFrom(addDays(from, -7))}
          >
            ← Week
          </button>
          <button type="button" className={buttonStyles.small} onClick={() => setFrom(today())}>
            Today
          </button>
          <button
            type="button"
            className={buttonStyles.small}
            onClick={() => setFrom(addDays(from, 7))}
          >
            Week →
          </button>
        </div>
        <ul className="ml-auto flex gap-4 text-xs text-ink-soft">
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`h-3 w-5 rounded ${BAR_STYLES.confirmed}`} />
            Confirmed
          </li>
          <li className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`h-3 w-5 rounded ${BAR_STYLES.pending_confirmation}`}
            />
            Pending (held)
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
                  className={`relative h-12 ${unit.status !== 'available' ? 'bg-line/40' : ''}`}
                  style={{
                    backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent calc(100% / ${DAYS} - 1px), var(--color-line) calc(100% / ${DAYS} - 1px), var(--color-line) calc(100% / ${DAYS}))`,
                  }}
                >
                  {unit.bookings.map((booking) => (
                    <Link
                      key={booking.reservationId}
                      to={`/vendor/reservations/${booking.reservationId}`}
                      title={`${booking.reference} · ${booking.customerName} · ${formatDateTime(booking.startAt)} → ${formatDateTime(booking.endAt)}`}
                      className={`absolute top-2 flex h-8 items-center overflow-hidden rounded px-1.5 text-xs whitespace-nowrap ${BAR_STYLES[booking.status]}`}
                      style={position(booking)}
                    >
                      {booking.reference}
                    </Link>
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
