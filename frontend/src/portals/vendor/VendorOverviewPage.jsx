import {
  Ban,
  Box,
  CalendarCheck,
  CalendarClock,
  FolderArchive,
  FolderOpen,
  Info,
  PackageX,
  Plus,
  Tags,
  Truck,
  Wrench,
} from 'lucide-react';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import DistributionDonut from '../../components/ui/DistributionDonut.jsx';
import KpiCard from '../../components/ui/KpiCard.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { inventoryApi } from '../../features/inventory/inventory.api.js';
import { WorkspaceHeader } from '../../features/inventory/ui.jsx';
import { vendorReservationsApi } from '../../features/vendor-reservations/vendorReservations.api.js';
import { useResource } from '../../lib/useResource.js';

function SectionTitle({ id, title, description }) {
  return (
    <div>
      <h2 id={id} className="text-base leading-6 font-semibold tracking-[-0.01em] text-ink">
        {title}
      </h2>
      {description && <p className="mt-0.5 text-[0.8125rem] leading-5 text-muted">{description}</p>}
    </div>
  );
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * `/vendor/overview` — Stock summary (Phase R4). Only the counts the inventory
 * and reservation summary APIs report: physical units by operational status,
 * catalogue counts and the reservation summary. Units with customers or
 * awaiting inspection are listed in the Overview work queues, not here.
 */
export default function VendorOverviewPage() {
  const inventory = useResource((signal) => inventoryApi.summary({ signal }), 'inventory-summary');
  const reservations = useResource(
    (signal) => vendorReservationsApi.summary({ signal }),
    'reservation-summary',
  );
  const s = inventory.data;
  const loading = !s && inventory.status !== 'error';
  const failed = !s && inventory.status === 'error';
  const totalUnits = s ? s.units.available + s.units.maintenance + s.units.retired : 0;

  return (
    <div className="space-y-6 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Stock summary"
        description="Operational stock — units in service today. Date availability is checked per booking."
        actions={
          <>
            <Link
              to="/vendor/categories"
              className={`${buttonClass('secondary')} flex-1 sm:flex-none`}
            >
              <Tags aria-hidden="true" />
              Manage categories
            </Link>
            <Link
              to="/vendor/inventory/new"
              className={`${buttonClass('accent')} flex-1 sm:flex-none`}
            >
              <Plus aria-hidden="true" />
              Add equipment
            </Link>
          </>
        }
      />

      {failed && (
        <LoadError
          error={inventory.error}
          onRetry={inventory.reload}
          what="the inventory summary"
        />
      )}

      <section aria-labelledby="units-heading" className="space-y-3">
        <SectionTitle
          id="units-heading"
          title="Physical units"
          description="Units out with customers or awaiting inspection appear in the Overview work queues."
        />
        <div className="grid gap-4 sm:grid-cols-3">
          <KpiCard
            icon={Box}
            iconTone="success"
            label="Units in service"
            value={s ? s.units.available : '—'}
            loading={loading}
            testId="kpi-in-service"
          >
            Rentable in principle — not a booking guarantee
          </KpiCard>
          <KpiCard
            icon={Wrench}
            iconTone={s?.units.maintenance ? 'warning' : 'neutral'}
            label="Units in maintenance"
            value={s ? s.units.maintenance : '—'}
            to={s ? '/vendor/maintenance' : undefined}
            loading={loading}
            testId="kpi-maintenance"
          >
            {s && (s.units.maintenance ? 'Out of service until repaired' : 'None out of service')}
          </KpiCard>
          <KpiCard
            icon={Ban}
            label="Units retired"
            value={s ? s.units.retired : '—'}
            loading={loading}
            testId="kpi-retired"
          >
            Kept for records only
          </KpiCard>
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <Card aria-labelledby="distribution-heading" className="p-4 sm:p-5">
            <CardHeader
              id="distribution-heading"
              title="Stock distribution"
              description="Every physical unit by operational status."
            />
            {loading ? (
              <div className="mt-4 flex items-center gap-6" aria-busy="true">
                <Skeleton className="size-32 rounded-full" />
                <div className="flex-1 space-y-3">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-full" />
                </div>
              </div>
            ) : failed ? (
              <p className="mt-4 text-sm text-muted">Unavailable right now.</p>
            ) : totalUnits === 0 ? (
              <p className="mt-4 rounded-lg border border-dashed border-line-strong/60 px-4 py-6 text-center text-sm text-muted">
                No physical units yet. Add units from an equipment page.
              </p>
            ) : (
              <DistributionDonut
                className="mt-4"
                centerLabel={totalUnits === 1 ? 'Unit' : 'Units'}
                segments={[
                  {
                    key: 'available',
                    label: 'In service',
                    value: s.units.available,
                    color: 'var(--color-success)',
                  },
                  {
                    key: 'maintenance',
                    label: 'In maintenance',
                    value: s.units.maintenance,
                    color: 'var(--color-warning)',
                  },
                  {
                    key: 'retired',
                    label: 'Retired',
                    value: s.units.retired,
                    color: 'var(--color-chart-muted)',
                  },
                ]}
              />
            )}
          </Card>

          <Card aria-labelledby="context-heading" className="p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <Info aria-hidden="true" strokeWidth={1.75} className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0">
                <h3 id="context-heading" className="text-sm font-semibold text-ink">
                  What operational stock means
                </h3>
                <ul className="mt-2 space-y-2 text-[0.8125rem] leading-5 text-ink-soft">
                  <li>
                    <span className="font-medium text-ink">In service</span> units may be rented —
                    including units currently with customers. It is not guaranteed availability for
                    any particular dates; that is checked per booking.
                  </li>
                  <li>
                    Units with customers or awaiting inspection are tracked in the Overview work
                    queues.
                  </li>
                  <li>
                    Units in maintenance are not offered to customers until returned to service.
                  </li>
                </ul>
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] font-medium">
                  <Link to="/vendor" className="text-ink underline underline-offset-4">
                    Open work queues
                  </Link>
                  <Link to="/vendor/maintenance" className="text-ink underline underline-offset-4">
                    Open maintenance
                  </Link>
                </div>
              </div>
            </div>
          </Card>
        </div>
      </section>

      <section aria-labelledby="catalogue-heading" className="space-y-3">
        <SectionTitle
          id="catalogue-heading"
          title="Catalogue"
          description="Equipment models and categories — separate from physical units."
        />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            icon={Box}
            label="Active equipment"
            value={s ? s.equipment.active : '—'}
            to={s ? '/vendor/inventory' : undefined}
            loading={loading}
            testId="kpi-active-equipment"
          >
            {s && `${plural(s.equipment.archived, 'model', 'models')} archived`}
          </KpiCard>
          <KpiCard
            icon={PackageX}
            iconTone={s?.equipment.activeWithoutAvailableUnits ? 'danger' : 'neutral'}
            label="Without available units"
            value={s ? s.equipment.activeWithoutAvailableUnits : '—'}
            to={s ? '/vendor/inventory?stock=unavailable' : undefined}
            loading={loading}
            testId="kpi-without-units"
          >
            {s &&
              (s.equipment.activeWithoutAvailableUnits ? (
                <span className="font-medium text-danger-ink">
                  Active models with no unit in service
                </span>
              ) : (
                'Every active model has a unit in service'
              ))}
          </KpiCard>
          <KpiCard
            icon={FolderOpen}
            label="Active categories"
            value={s ? s.categories.active : '—'}
            to={s ? '/vendor/categories' : undefined}
            loading={loading}
            testId="kpi-active-categories"
          >
            Shown in the catalogue
          </KpiCard>
          <KpiCard
            icon={FolderArchive}
            label="Archived categories"
            value={s ? s.categories.archived : '—'}
            to={s ? '/vendor/categories' : undefined}
            loading={loading}
            testId="kpi-archived-categories"
          >
            Hidden from customers
          </KpiCard>
        </div>
      </section>

      <section aria-labelledby="bookings-heading" className="space-y-3">
        <SectionTitle id="bookings-heading" title="Reservations" />
        {reservations.status === 'error' && !reservations.data ? (
          <LoadError error={reservations.error} onRetry={reservations.reload} what="reservations" />
        ) : (
          <div className="grid gap-4 sm:grid-cols-3">
            <KpiCard
              icon={CalendarClock}
              iconTone={reservations.data?.pending ? 'warning' : 'neutral'}
              label="Awaiting confirmation"
              value={reservations.data ? reservations.data.pending : '—'}
              to={
                reservations.data ? '/vendor/reservations?status=pending_confirmation' : undefined
              }
              loading={!reservations.data}
            />
            <KpiCard
              icon={CalendarCheck}
              label="Upcoming confirmed"
              value={reservations.data ? reservations.data.upcomingConfirmed : '—'}
              to={reservations.data ? '/vendor/reservations?status=confirmed' : undefined}
              loading={!reservations.data}
            />
            <KpiCard
              icon={Truck}
              label="Pickups today"
              value={reservations.data ? reservations.data.startingToday : '—'}
              loading={!reservations.data}
            />
          </div>
        )}
      </section>
    </div>
  );
}
