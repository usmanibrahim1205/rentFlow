import Link from '../../components/ui/Link.jsx';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { useResource } from '../../lib/useResource.js';
import PackageTile from './PackageTile.jsx';
import { rentalApi } from './rental.api.js';

/** Public list of vendor-defined rental packages: `/packages`. */
export default function PackagesPage() {
  const packages = useResource(
    (signal) => rentalApi.packages({ signal }).then((r) => r.items),
    'packages',
  );

  return (
    <div className="pt-10 pb-4 sm:pt-14">
      <header className="border-b border-line pb-8">
        <p className="type-overline text-muted">Packages</p>
        <h1 className="mt-2 type-headline">Ready-made kits</h1>
        <p className="mt-3 max-w-2xl text-ink-soft">
          Equipment curated by our rental team to work together. Each item is reserved from real
          stock for your dates, and the price is simply the sum of the items — no bundle pricing.
        </p>
      </header>

      <div className="pt-10">
        {packages.status === 'error' ? (
          <LoadError error={packages.error} onRetry={packages.reload} what="packages" />
        ) : !packages.data ? (
          <div aria-busy="true" className="grid gap-10 md:grid-cols-2 lg:grid-cols-3">
            <p role="status" className="sr-only">
              Loading packages…
            </p>
            {[0, 1, 2].map((n) => (
              <Skeleton key={n} className="h-72 w-full" />
            ))}
          </div>
        ) : packages.data.length === 0 ? (
          <EmptyState
            title="No packages yet"
            action={
              <Link to="/equipment" className={buttonClass('secondary')}>
                Browse equipment
              </Link>
            }
          >
            Browse individual equipment instead.
          </EmptyState>
        ) : (
          <ul className="grid gap-x-8 gap-y-14 md:grid-cols-2 lg:grid-cols-3">
            {packages.data.map((pkg) => (
              <PackageTile key={pkg.slug} pkg={pkg} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
