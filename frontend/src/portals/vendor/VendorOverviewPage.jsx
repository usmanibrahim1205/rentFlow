import { Plus } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Metric from '../../components/ui/Metric.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { inventoryApi } from '../../features/inventory/inventory.api.js';
import { vendorReservationsApi } from '../../features/vendor-reservations/vendorReservations.api.js';
import { useResource } from '../../lib/useResource.js';

function Section({ id, title, description, resource, what, children }) {
  return (
    <section aria-labelledby={id} className="mt-8 border-t border-line pt-6">
      <h2 id={id} className="type-section">
        {title}
      </h2>
      {description && <p className="mt-1 text-sm text-ink-soft">{description}</p>}
      {resource.status === 'error' ? (
        <div className="mt-4">
          <LoadError error={resource.error} onRetry={resource.reload} what={what} />
        </div>
      ) : !resource.data ? (
        <div aria-busy="true" className="mt-4 grid grid-cols-2 gap-6 sm:grid-cols-3">
          <p role="status" className="sr-only">
            Loading {what}…
          </p>
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-12 w-full" />
          ))}
        </div>
      ) : (
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3">
          {children(resource.data)}
        </dl>
      )}
    </section>
  );
}

/**
 * `/vendor/overview` — stock summary (Phase 9D). Only the counts the inventory
 * and reservation summary APIs actually report; units out with customers or
 * awaiting inspection are listed in the dashboard work queues instead.
 */
export default function VendorOverviewPage() {
  const inventory = useResource((signal) => inventoryApi.summary({ signal }), 'inventory-summary');
  const reservations = useResource(
    (signal) => vendorReservationsApi.summary({ signal }),
    'reservation-summary',
  );

  return (
    <div className="pt-6 sm:pt-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="type-title">Stock summary</h1>
          <p className="mt-1 text-sm text-ink-soft">
            Operational stock — units in service today. Date availability is checked per booking.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/vendor/inventory/new" className={buttonClass('primary', 'sm')}>
            <Plus aria-hidden="true" />
            Add equipment
          </Link>
          <Link to="/vendor/categories" className={buttonClass('secondary', 'sm')}>
            Manage categories
          </Link>
        </div>
      </div>

      <Section
        id="units-heading"
        title="Physical units"
        description="Units out with customers or awaiting inspection appear in the Overview work queues."
        resource={inventory}
        what="the inventory summary"
      >
        {(s) => (
          <>
            <Metric label="Units available" value={s.units.available} tone="success" />
            <Metric
              label="Units in maintenance"
              value={s.units.maintenance}
              to="/vendor/maintenance"
              tone={s.units.maintenance ? 'warning' : 'default'}
            />
            <Metric label="Units retired" value={s.units.retired} />
          </>
        )}
      </Section>

      <Section
        id="catalogue-heading"
        title="Catalogue"
        resource={inventory}
        what="the catalogue summary"
      >
        {(s) => (
          <>
            <Metric label="Active equipment" value={s.equipment.active} to="/vendor/inventory" />
            <Metric
              label="Without available units"
              value={s.equipment.activeWithoutAvailableUnits}
              to="/vendor/inventory?stock=unavailable"
              tone={s.equipment.activeWithoutAvailableUnits ? 'danger' : 'default'}
            />
            <Metric
              label="Active categories"
              value={s.categories.active}
              to="/vendor/categories"
              hint={`${s.categories.archived} archived`}
            />
          </>
        )}
      </Section>

      <Section
        id="bookings-heading"
        title="Reservations"
        resource={reservations}
        what="reservations"
      >
        {(s) => (
          <>
            <Metric
              label="Awaiting confirmation"
              value={s.pending}
              to="/vendor/reservations?status=pending_confirmation"
              tone={s.pending ? 'warning' : 'default'}
            />
            <Metric
              label="Upcoming confirmed"
              value={s.upcomingConfirmed}
              to="/vendor/reservations?status=confirmed"
            />
            <Metric label="Pickups today" value={s.startingToday} />
          </>
        )}
      </Section>
    </div>
  );
}
