import { ArrowRight, ChevronDown, SlidersHorizontal } from 'lucide-react';
import { useId, useState } from 'react';
import desktopBanner from '../../assets/storefront/packages-banner-desktop.webp';
import mobileBanner from '../../assets/storefront/packages-banner-mobile.webp';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import CatalogueToolbar from '../../components/storefront/CatalogueToolbar.jsx';
import ViewToggle from '../../components/storefront/ViewToggle.jsx';
import CatalogueBanner from '../../components/storefront/CatalogueBanner.jsx';
import { sfButton } from '../../components/storefront/styles.js';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { useUrlSearchParams } from '../../lib/routing.js';
import { useMediaQuery } from '../../lib/useMediaQuery.js';
import { useResource } from '../../lib/useResource.js';
import AssistantAvatar from '../assistant/AssistantAvatar.jsx';
import AssistantEntry from '../assistant/AssistantEntry.jsx';
import {
  FilterGroup,
  FilterHeading,
  PriceRange,
  StickyFilters,
} from '../catalog/CatalogFilters.jsx';
import { packageCategories } from './packageCategories.js';
import PackageTile from './PackageTile.jsx';
import { rentalApi } from './rental.api.js';

const GRID = 'grid gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3';
const SORTS = {
  name: { label: 'Name A–Z', compare: (a, b) => a.name.localeCompare(b.name) },
  'price-asc': {
    label: 'Lowest price',
    compare: (a, b) => a.pricing.dailyRateTotal - b.pricing.dailyRateTotal,
  },
  'price-desc': {
    label: 'Highest price',
    compare: (a, b) => b.pricing.dailyRateTotal - a.pricing.dailyRateTotal,
  },
};

function PlanWithFlo() {
  return (
    <section className="mt-5 flex flex-col items-center gap-3 rounded-[1.25rem] bg-linear-to-br from-sf-canvas to-sf-lime-soft px-4 py-4 text-center sm:flex-row sm:gap-5 sm:px-6 sm:text-left">
      <AssistantAvatar size="lg" state="welcome" />
      <div className="min-w-0 flex-1">
        <h2 className="font-manrope text-lg leading-tight font-extrabold text-ink">
          Not sure which package suits your event?
        </h2>
        <p className="mt-1 text-sm text-ink-soft">
          Tell Flo about your event and what equipment you need to build a package from real stock.
        </p>
      </div>
      <AssistantEntry
        variant="bare"
        context={{ intent: 'package' }}
        prompt="Help me build a rental package."
        className={sfButton()}
      >
        Plan with Flo <ArrowRight aria-hidden="true" />
      </AssistantEntry>
    </section>
  );
}

function PackageFilters({ categories, total, facets, query, update, clearAll }) {
  const group = useId();
  return (
    <>
      <FilterHeading clearAll={clearAll} />
      {categories.length > 0 && (
        <FilterGroup label="Equipment included" startOpen>
          <fieldset>
            <legend className="sr-only">Equipment included</legend>
            {[{ slug: '', name: 'All packages', count: total }, ...categories].map(
              ({ slug, name, count }) => (
                <label
                  key={slug}
                  className="flex min-h-8 cursor-pointer items-center gap-2.5 text-sm leading-tight text-ink max-lg:min-h-10"
                >
                  <input
                    type="radio"
                    name={group}
                    className="size-[1.125rem] shrink-0 accent-forest"
                    checked={query.includes === slug}
                    onChange={() => update({ includes: slug })}
                  />
                  <span>
                    {name} <span className="text-muted tabular-nums">({count})</span>
                  </span>
                </label>
              ),
            )}
          </fieldset>
        </FilterGroup>
      )}
      {facets && (
        <FilterGroup label="Package price" note="(per day)" startOpen>
          <PriceRange facets={facets} query={query} update={update} />
        </FilterGroup>
      )}
    </>
  );
}

function PackageSkeletons() {
  return (
    <div aria-busy="true" className={GRID}>
      <p role="status" className="sr-only">
        Loading packages…
      </p>
      {[0, 1, 2].map((n) => (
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
  );
}

export default function PackagesPage() {
  const [params, setParams] = useUrlSearchParams();
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const compact = useMediaQuery('(max-width: 63.999rem)');
  const packages = useResource(
    (signal) => rentalApi.packages({ signal }).then((r) => r.items),
    'packages',
  );

  const query = {
    includes: params.get('includes') ?? '',
    minPrice: params.get('minPrice') ?? '',
    maxPrice: params.get('maxPrice') ?? '',
  };
  const view = compact && params.get('view') === 'list' ? 'list' : 'grid';
  const sort = Object.hasOwn(SORTS, params.get('sort')) ? params.get('sort') : 'name';
  const update = (changes, options) =>
    setParams(
      (next) => {
        for (const [key, value] of Object.entries(changes)) {
          if (value && !(key === 'sort' && value === 'name')) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { resetScroll: false, ...options },
    );
  const clearAll = () => {
    setSearch('');
    setParams(new URLSearchParams(params.has('view') ? { view: params.get('view') } : {}), {
      resetScroll: false,
    });
  };

  const all = packages.data ?? [];
  const counts = new Map();
  const entries = all.map((pkg) => {
    const categories = packageCategories(pkg);
    for (const category of categories) {
      const count = counts.get(category.slug)?.count ?? 0;
      counts.set(category.slug, { ...category, count: count + 1 });
    }
    return { pkg, categories };
  });
  const categories = [...counts.values()].sort((a, b) => a.name.localeCompare(b.name));
  const rates = all.map((pkg) => pkg.pricing.dailyRateTotal);
  const facets = rates.length
    ? { minPrice: Math.min(...rates), maxPrice: Math.max(...rates) }
    : null;
  const term = search.trim().toLowerCase();
  const min = Number(query.minPrice) || 0;
  const max = Number(query.maxPrice) || Infinity;
  const shown = entries
    .filter(
      ({ pkg, categories }) =>
        (!query.includes || categories.some(({ slug }) => slug === query.includes)) &&
        pkg.pricing.dailyRateTotal >= min &&
        pkg.pricing.dailyRateTotal <= max &&
        (!term ||
          [
            pkg.name,
            pkg.description,
            ...pkg.components.map(({ equipment }) => equipment.name),
          ].some((value) => value?.toLowerCase().includes(term))),
    )
    .map(({ pkg }) => pkg)
    .sort(SORTS[sort].compare);
  const activeFilters = Object.values(query).filter(Boolean).length;
  const filterProps = { categories, total: all.length, facets, query, update, clearAll };
  const resultCount =
    packages.data && `${shown.length} package${shown.length === 1 ? '' : 's'} found`;

  return (
    <div className="mx-auto w-full max-w-[100rem] px-3.5 pb-8 sm:px-5">
      <CatalogueBanner desktop={desktopBanner} mobile={mobileBanner}>
        <div className="min-w-0 max-w-[76%] sm:max-w-md">
          <p className="mb-1 text-xs font-extrabold tracking-widest text-forest uppercase">
            Event packages
          </p>
          <h1 className="font-manrope text-[clamp(1.625rem,4vw,2.5rem)] leading-[1.04] font-extrabold tracking-[-0.04em] text-ink">
            Complete setups
            <br />
            for <em className="text-forest">every event.</em>
          </h1>
          <p className="mt-2 max-w-[24rem] text-[0.8125rem] leading-snug text-ink sm:text-base">
            Rent equipment that works together, from interview kits to lighting and sound for your
            next event.
          </p>
        </div>
      </CatalogueBanner>

      <div className="mt-4 grid gap-4 sm:px-3 lg:mt-6 lg:grid-cols-[clamp(13.5rem,20vw,18.875rem)_minmax(0,1fr)] lg:gap-5 lg:px-4 xl:gap-6">
        <StickyFilters>
          <PackageFilters {...filterProps} />
        </StickyFilters>

        <section aria-label="Package results" className="min-w-0">
          <CatalogueToolbar
            count={resultCount}
            search={
              <SearchField
                label="Search packages"
                placeholder="Search packages…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onClear={() => setSearch('')}
                className="w-full min-w-0 [&_input]:rounded-full [&_input]:border-transparent [&_input]:bg-porcelain"
              />
            }
            view={compact && <ViewToggle view={view} onChange={(next) => update({ view: next })} />}
          >
            <Button
              variant="secondary"
              icon={SlidersHorizontal}
              className="min-h-10 rounded-full border-linen bg-porcelain max-sm:gap-1.5 max-sm:px-2.5 max-sm:text-xs lg:hidden"
              aria-haspopup="dialog"
              onClick={() => setFiltersOpen(true)}
            >
              Filters{activeFilters > 0 && ` (${activeFilters})`}
            </Button>
            <div className="relative min-w-0 flex-1 lg:flex-none">
              <label
                htmlFor="package-sort"
                className="pointer-events-none absolute top-1 left-3 text-[0.625rem] font-medium text-muted lg:sr-only"
              >
                Sort by
              </label>
              <select
                id="package-sort"
                value={sort}
                onChange={(event) => update({ sort: event.target.value })}
                className="min-h-10 w-full appearance-none max-lg:pt-3.5 rounded-full border border-transparent bg-porcelain pr-8 pl-3 text-xs font-bold text-ink hover:border-linen sm:text-sm"
              >
                {Object.entries(SORTS).map(([value, { label }]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <ChevronDown
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2"
              />
            </div>
          </CatalogueToolbar>

          {packages.status === 'error' ? (
            <LoadError error={packages.error} onRetry={packages.reload} what="packages" />
          ) : !packages.data ? (
            <PackageSkeletons />
          ) : all.length === 0 ? (
            <EmptyState
              title="No packages yet"
              action={
                <Link to="/equipment" className={buttonClass('secondary')}>
                  Browse equipment
                </Link>
              }
            >
              Browse individual equipment for your event.
            </EmptyState>
          ) : shown.length === 0 ? (
            <EmptyState
              title="No packages match your filters"
              action={
                <Button variant="secondary" onClick={clearAll}>
                  Clear filters
                </Button>
              }
            >
              Try another search or adjust your filters.
            </EmptyState>
          ) : (
            <ul className={view === 'list' ? 'grid gap-3' : GRID}>
              {shown.map((pkg, index) => (
                <PackageTile key={pkg.slug} pkg={pkg} priority={index < 3} view={view} />
              ))}
            </ul>
          )}
          <PlanWithFlo />
        </section>
      </div>

      <Dialog
        open={compact && filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        placement="right"
        surfaceClassName="bg-sf-sidebar"
        footer={
          <Button onClick={() => setFiltersOpen(false)}>
            {resultCount
              ? `Show ${shown.length} package${shown.length === 1 ? '' : 's'}`
              : 'Show packages'}
          </Button>
        }
      >
        {compact && filtersOpen && <PackageFilters {...filterProps} />}
      </Dialog>
    </div>
  );
}
