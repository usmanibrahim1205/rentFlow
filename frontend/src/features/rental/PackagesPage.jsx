import { Link } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { formatPKR } from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import { rentalApi } from './rental.api.js';

/** Public list of rental packages: `/packages`. */
export default function PackagesPage() {
  const packages = useResource(
    (signal) => rentalApi.packages({ signal }).then((r) => r.items),
    'packages',
  );

  return (
    <div className="py-10">
      <header className="max-w-2xl">
        <p className="text-sm font-medium text-accent">Rental packages</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Ready-made kits</h1>
        <p className="mt-2 text-ink-soft">
          Bundles of equipment that work well together. Each item is reserved from our real stock
          for your dates; the price is the sum of the items.
        </p>
      </header>

      <div className="mt-8">
        {packages.status === 'error' ? (
          <LoadError error={packages.error} onRetry={packages.reload} what="packages" />
        ) : !packages.data ? (
          <LoadingState label="Loading packages" />
        ) : packages.data.length === 0 ? (
          <EmptyState title="No packages yet">Browse individual equipment instead.</EmptyState>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {packages.data.map((pkg) => (
              <li key={pkg.slug}>
                <Link
                  to={`/packages/${pkg.slug}`}
                  className="flex flex-wrap items-baseline justify-between gap-4 py-5 hover:bg-surface"
                >
                  <div className="min-w-0 max-w-2xl">
                    <h2 className="font-medium">{pkg.name}</h2>
                    <p className="mt-1 text-sm text-ink-soft">
                      {pkg.components.map((c) => `${c.quantity} × ${c.equipment.name}`).join(' · ')}
                    </p>
                  </div>
                  <p className="text-sm">
                    from{' '}
                    <span className="font-semibold tabular-nums">
                      {formatPKR(pkg.pricing.dailyRateTotal)}
                    </span>
                    <span className="text-muted"> / day</span>
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
