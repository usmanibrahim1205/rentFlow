import { ArrowRight } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { linkTo, useUrlSearchParams } from '../../lib/routing.js';
import { useResource } from '../../lib/useResource.js';
import AssistantAvatar from '../assistant/AssistantAvatar.jsx';
import AssistantEntry from '../assistant/AssistantEntry.jsx';
import { categoryIcon } from '../catalog/categoryIcons.js';
import { packageCategories } from './packageCategories.js';
import PackageTile from './PackageTile.jsx';
import { rentalApi } from './rental.api.js';

/** "Plan with Flo" band: a real entry point into the assistant's package-building tool. */
function PlanWithFlo() {
  return (
    <div className="mt-8 flex flex-col items-center gap-4 rounded-3xl bg-sf-lime-soft p-5 text-center sm:flex-row sm:gap-5 sm:p-6 sm:text-left">
      <AssistantAvatar size="lg" state="welcome" />
      <div className="min-w-0 flex-1">
        <p className="font-bold text-ink">Not sure which package to pick?</p>
        <p className="mt-0.5 text-sm text-ink-soft">
          Tell Flo what you're shooting and it can put together a package from real stock.
        </p>
      </div>
      <AssistantEntry
        variant="primary"
        context={{ intent: 'package' }}
        prompt="Help me build a rental package."
        className="shrink-0"
      >
        Plan with Flo
      </AssistantEntry>
    </div>
  );
}

const GRID = 'grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4';

/**
 * Public list of vendor-defined rental packages: `/packages`. Packages carry
 * no categories of their own, so the navigation filters by the catalogue
 * categories a package actually includes (`?includes=<category>`).
 */
export default function PackagesPage() {
  const [params] = useUrlSearchParams();
  const includes = params.get('includes') ?? '';
  const packages = useResource(
    (signal) => rentalApi.packages({ signal }).then((r) => r.items),
    'packages',
  );

  const all = packages.data ?? [];
  const categories = [
    ...new Map(all.flatMap(packageCategories).map((c) => [c.slug, c])).values(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const shown = includes
    ? all.filter((pkg) => packageCategories(pkg).some((c) => c.slug === includes))
    : all;
  const chip = (active) =>
    `inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[0.8125rem] font-semibold transition-colors duration-200 ${
      active
        ? 'border-transparent bg-sf-lime-soft text-forest'
        : 'border-linen bg-porcelain text-ink-soft hover:border-sf-line-hover hover:text-ink'
    }`;

  return (
    <div className="pt-4 pb-4 sm:pt-6">
      <header className="pb-4 sm:pt-2 sm:pb-5">
        <p className="text-[0.6875rem] font-bold tracking-[0.16em] text-muted uppercase">
          Packages
        </p>
        <h1 className="mt-1.5 font-manrope text-[1.75rem] leading-tight font-bold tracking-[-0.02em] text-ink sm:text-[2.125rem]">
          Rental packages
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm text-ink-soft sm:text-[0.9375rem]">
          Kits curated by our rental team to work together. Each item is reserved from real stock
          for your dates, and the price is simply the sum of the items.{' '}
          <Link
            to="/equipment"
            className="group inline-flex items-center gap-1 rounded-xs font-bold whitespace-nowrap text-ink"
          >
            Browse equipment
            <ArrowRight
              aria-hidden="true"
              className="size-3.5 transition-transform duration-300 group-hover:translate-x-0.5"
            />
          </Link>
        </p>
      </header>

      {categories.length > 1 && (
        <nav
          aria-label="Package categories"
          className="-mx-4 flex gap-2 overflow-x-auto border-t border-linen px-4 pt-4 pb-1 [scrollbar-width:none] sm:-mx-6 sm:flex-wrap sm:px-6 lg:mx-0 lg:px-0"
        >
          <Link
            {...linkTo('/packages')}
            aria-current={!includes ? 'page' : undefined}
            className={chip(!includes)}
          >
            All packages
          </Link>
          {categories.map((category) => {
            const Icon = categoryIcon(category);
            return (
              <Link
                key={category.slug}
                {...linkTo(`/packages?includes=${category.slug}`)}
                aria-current={includes === category.slug ? 'page' : undefined}
                className={chip(includes === category.slug)}
              >
                <Icon aria-hidden="true" strokeWidth={1.8} className="size-3.5" />
                With {category.name.toLowerCase()}
              </Link>
            );
          })}
        </nav>
      )}

      <div className="pt-4">
        {packages.status === 'error' ? (
          <LoadError error={packages.error} onRetry={packages.reload} what="packages" />
        ) : !packages.data ? (
          <div aria-busy="true" className={GRID}>
            <p role="status" className="sr-only">
              Loading packages…
            </p>
            {[0, 1, 2, 3].map((n) => (
              <div key={n} className="rounded-2xl border border-linen bg-sf-card p-2">
                <Skeleton className="aspect-[16/9] w-full rounded-xl bg-sf-skeleton" />
                <div className="space-y-2 px-2 pt-3 pb-1.5">
                  <Skeleton className="h-4 w-2/3 bg-sf-skeleton" />
                  <Skeleton className="h-3 w-full bg-sf-skeleton" />
                  <Skeleton className="mt-4 h-4 w-1/3 bg-sf-skeleton" />
                </div>
              </div>
            ))}
          </div>
        ) : all.length === 0 ? (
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
        ) : shown.length === 0 ? (
          <EmptyState
            title="No packages include that"
            action={
              <Link to="/packages" className={buttonClass('secondary')}>
                Show all packages
              </Link>
            }
          >
            Try another category, or browse all packages.
          </EmptyState>
        ) : (
          <>
            <p aria-live="polite" className="mb-3 text-sm font-medium text-ink-soft tabular-nums">
              {shown.length} package{shown.length === 1 ? '' : 's'}
            </p>
            <ul className={GRID}>
              {shown.map((pkg, index) => (
                <PackageTile key={pkg.slug} pkg={pkg} priority={index < 4} />
              ))}
            </ul>
          </>
        )}
      </div>
      <PlanWithFlo />
    </div>
  );
}
