import { Link } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import PlaceholderNotice from '../../components/layout/PlaceholderNotice.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
import { inventoryApi } from '../../features/inventory/inventory.api.js';
import { vendorReservationsApi } from '../../features/vendor-reservations/vendorReservations.api.js';
import { useResource } from '../../lib/useResource.js';

function Stat({ label, value, to, tone }) {
  const content = (
    <>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`mt-1 text-2xl font-semibold tabular-nums ${tone ?? ''}`}>{value}</dd>
    </>
  );
  return (
    <div className="border-l border-line pl-4">
      {to ? (
        <Link to={to} className="block hover:text-accent-strong">
          {content}
        </Link>
      ) : (
        content
      )}
    </div>
  );
}

function ReservationSummary() {
  const summary = useResource(
    (signal) => vendorReservationsApi.summary({ signal }),
    'reservation-summary',
  );
  return (
    <div className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">Reservations</h2>
        <Link to="/vendor/reservations" className={buttonStyles.secondary}>
          View reservations
        </Link>
      </div>
      {summary.status === 'error' ? (
        <div className="mt-4">
          <LoadError error={summary.error} onRetry={summary.reload} what="reservations" />
        </div>
      ) : !summary.data ? (
        <LoadingState label="Loading reservations" />
      ) : (
        <dl className="mt-6 grid grid-cols-2 gap-6 sm:grid-cols-3">
          <Stat
            label="Awaiting confirmation"
            value={summary.data.pending}
            to="/vendor/reservations?status=pending_confirmation"
            tone={summary.data.pending ? 'text-accent-strong' : undefined}
          />
          <Stat
            label="Upcoming confirmed"
            value={summary.data.upcomingConfirmed}
            to="/vendor/reservations?status=confirmed"
          />
          <Stat label="Pickups today" value={summary.data.startingToday} />
        </dl>
      )}
    </div>
  );
}

export default function VendorOverviewPage() {
  const summary = useResource((signal) => inventoryApi.summary({ signal }), 'inventory-summary');

  return (
    <section className="py-12">
      <h1 className="text-3xl font-semibold tracking-tight">Business overview</h1>

      <ReservationSummary />

      <div className="mt-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Inventory</h2>
          <div className="flex gap-2">
            <Link to="/vendor/inventory/new" className={buttonStyles.primary}>
              Add equipment
            </Link>
            <Link to="/vendor/categories" className={buttonStyles.secondary}>
              Manage categories
            </Link>
          </div>
        </div>

        {summary.status === 'error' ? (
          <div className="mt-4">
            <LoadError
              error={summary.error}
              onRetry={summary.reload}
              what="the inventory summary"
            />
          </div>
        ) : !summary.data ? (
          <LoadingState label="Loading summary" />
        ) : (
          <dl className="mt-6 grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-6">
            <Stat
              label="Active equipment"
              value={summary.data.equipment.active}
              to="/vendor/inventory"
            />
            <Stat
              label="Without available units"
              value={summary.data.equipment.activeWithoutAvailableUnits}
              to="/vendor/inventory?stock=unavailable"
              tone={summary.data.equipment.activeWithoutAvailableUnits ? 'text-danger' : undefined}
            />
            <Stat label="Units available" value={summary.data.units.available} />
            <Stat label="Units in maintenance" value={summary.data.units.maintenance} />
            <Stat label="Units retired" value={summary.data.units.retired} />
            <Stat
              label="Active categories"
              value={summary.data.categories.active}
              to="/vendor/categories"
            />
          </dl>
        )}
      </div>

      <PlaceholderNotice>
        Checkout and returns, inspections, maintenance history and notifications will be added in
        later phases.
      </PlaceholderNotice>
    </section>
  );
}
