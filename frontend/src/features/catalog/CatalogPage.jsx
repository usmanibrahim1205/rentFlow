import { ChevronDown, LayoutGrid, LayoutList, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams, returnLocation } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import CatalogueBanner from '../../components/storefront/CatalogueBanner.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import { useMediaQuery } from '../../lib/useMediaQuery.js';
import { useResource } from '../../lib/useResource.js';
import desktopBanner from '../../assets/storefront/equipment-banner-desktop.webp';
import mobileBanner from '../../assets/storefront/equipment-banner-mobile.webp';
import { useWishlist } from '../browsing/useWishlist.js';
import { catalogApi } from './catalog.api.js';
import { FilterPanel, StickyFilters } from './CatalogFilters.jsx';
import EquipmentTile from './EquipmentTile.jsx';

const FILTERS = { search: '', category: '', stock: '', brand: '', minPrice: '', maxPrice: '' };
const DEFAULTS = { ...FILTERS, sort: 'popular', page: '1', saved: '', view: '' };
const API_KEYS = [...Object.keys(FILTERS), 'sort', 'page'];
const SORTS = [
  ['popular', 'Popular'],
  ['rating', 'Top rated'],
  ['name', 'Name A–Z'],
  ['price-asc', 'Price: low to high'],
  ['price-desc', 'Price: high to low'],
  ['newest', 'Newest'],
];

function EquipmentBanner({ saved, category }) {
  return (
    <CatalogueBanner desktop={desktopBanner} mobile={mobileBanner}>
      <div className="min-w-0 max-w-[68%] sm:max-w-md">
        <h1 className="max-w-[8em] font-manrope text-[clamp(1.5rem,4vw,2.65rem)] leading-[1.04] font-extrabold tracking-[-0.04em] text-ink">
          {saved ? 'Saved equipment' : (category?.name ?? 'Equipment Catalogue')}
        </h1>
        <p className="mt-2 max-w-[22rem] text-[0.8125rem] leading-snug text-ink sm:text-base">
          {saved
            ? 'Your wishlist equipment with current prices and stock.'
            : category?.description ||
              'Browse professional event equipment and rent what you need for your next event.'}
        </p>
      </div>
    </CatalogueBanner>
  );
}

function ViewToggle({ view, onChange }) {
  const button = (active) =>
    `inline-flex h-9 w-8 items-center justify-center sm:w-10 transition-colors [&_svg]:size-4 ${
      active ? 'bg-forest text-ivory' : 'text-muted hover:bg-sf-hover hover:text-ink'
    }`;
  return (
    <div
      role="group"
      aria-label="Layout"
      className="inline-flex shrink-0 items-center overflow-hidden rounded-xl border border-linen bg-sf-canvas"
    >
      <button
        type="button"
        aria-pressed={view !== 'list'}
        aria-label="Grid view"
        title="Grid view"
        className={button(view !== 'list')}
        onClick={() => onChange('')}
      >
        <LayoutGrid aria-hidden="true" strokeWidth={1.8} />
      </button>
      <button
        type="button"
        aria-pressed={view === 'list'}
        aria-label="List view"
        title="List view"
        className={button(view === 'list')}
        onClick={() => onChange('list')}
      >
        <LayoutList aria-hidden="true" strokeWidth={1.8} />
      </button>
    </div>
  );
}

const gridClass = (view) =>
  view === 'list'
    ? 'grid gap-3 2xl:grid-cols-2'
    : 'grid grid-cols-2 gap-2.5 sm:gap-4 md:grid-cols-3 xl:grid-cols-4';

function TileSkeletons({ view }) {
  return (
    <div aria-busy="true">
      <p role="status" className="sr-only">
        Loading equipment…
      </p>
      <div className={gridClass(view)}>
        {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
          <div
            key={n}
            className={`rounded-lg border border-linen bg-sf-card p-2 ${view === 'list' ? 'flex gap-4' : ''}`}
          >
            <Skeleton
              className={`aspect-[1.85] rounded-md bg-sf-skeleton ${view === 'list' ? 'w-32 sm:w-44' : 'w-full'}`}
            />
            <div className="flex-1 space-y-2 px-1.5 pt-3 pb-1.5">
              <Skeleton className="h-3 w-1/3 bg-sf-skeleton" />
              <Skeleton className="h-4 w-4/5 bg-sf-skeleton" />
              <Skeleton className="mt-4 h-4 w-1/2 bg-sf-skeleton" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Saved equipment: the account wishlist's equipment (Batch A), with the current
 * catalogue data the API returns. Packages and listings that are no longer available
 * are managed on the full wishlist page.
 */
function SavedItems({ view, wishlist }) {
  const location = useLocation();
  if (!wishlist.isCustomer) {
    return (
      <EmptyState
        title="Sign in to see your wishlist"
        action={
          <Link
            to="/login"
            state={{ from: returnLocation(location) }}
            className="inline-flex min-h-10 items-center gap-2 rounded-full bg-forest px-4 text-sm font-semibold text-ivory hover:bg-pine"
          >
            Sign in
          </Link>
        }
      >
        Your wishlist is kept in your account, so it follows you to every device.
      </EmptyState>
    );
  }
  if (wishlist.status === 'error') {
    return <LoadError error={wishlist.error} onRetry={wishlist.reload} what="your wishlist" />;
  }
  if (wishlist.status === 'loading') return <TileSkeletons view={view} />;
  const found = wishlist.items.filter((i) => i.kind === 'equipment' && i.state === 'available');
  if (found.length === 0) {
    return (
      <EmptyState
        title="No saved equipment"
        action={
          <Link
            to="/equipment"
            className="inline-flex min-h-10 items-center gap-2 rounded-full bg-forest px-4 text-sm font-semibold text-ivory hover:bg-pine"
          >
            Browse equipment
          </Link>
        }
      >
        Tap the heart on any item to keep it in your wishlist.
      </EmptyState>
    );
  }
  return (
    <>
      <ul className={gridClass(view)}>
        {found.map((entry, index) => (
          <EquipmentTile
            key={entry.id}
            item={entry.listing}
            priority={index < 4}
            layout={view}
            catalogue
          />
        ))}
      </ul>
      <p className="mt-6 text-sm text-ink-soft">
        <Link
          to="/account/wishlist"
          className="font-semibold text-forest underline underline-offset-4"
        >
          Open your full wishlist
        </Link>{' '}
        — saved packages and items that are no longer available are listed there.
      </p>
    </>
  );
}

function CatalogueSearch({ search, onSearch }) {
  const [text, setText] = useState(search);
  return (
    <form
      role="search"
      aria-label="Catalogue"
      className="relative order-first w-full min-w-0 lg:order-none lg:max-w-lg lg:flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(text.trim());
      }}
    >
      <SearchField
        label="Filter equipment"
        placeholder="Search in equipment…"
        className="[&_input]:rounded-full [&_input]:border-transparent [&_input]:bg-porcelain [&_input]:pr-[6.5rem] [&_button]:right-[4.5rem]"
        value={text}
        maxLength={100}
        onChange={(event) => setText(event.target.value)}
        onClear={() => {
          setText('');
          if (search) onSearch('');
        }}
      />
      <button
        type="submit"
        className="absolute inset-y-1 right-1 rounded-full px-3 text-xs font-bold text-forest hover:bg-sf-hover"
      >
        Search
      </button>
    </form>
  );
}

export default function CatalogPage() {
  const [params, setParams] = useUrlSearchParams();
  const query = Object.fromEntries(
    Object.entries(DEFAULTS).map(([key, fallback]) => [key, params.get(key) || fallback]),
  );
  const [filtersOpen, setFiltersOpen] = useState(false);
  const compact = useMediaQuery('(max-width: 63.999rem)');
  const wishlist = useWishlist();
  const savedCount = wishlist.items.filter(
    (item) => item.kind === 'equipment' && item.state === 'available',
  ).length;
  const view = query.view === 'list' ? 'list' : 'grid';

  const metadata = useResource(
    (signal) => catalogApi.categories({ signal, query: { facets: '1' } }),
    'catalog-filters',
  );
  const categories = metadata.data?.items ?? [];
  const apiQuery = {
    ...Object.fromEntries(API_KEYS.map((key) => [key, query[key]])),
    limit: '24',
  };
  const list = useResource(
    (signal) =>
      query.saved ? Promise.resolve(null) : catalogApi.equipmentList(apiQuery, { signal }),
    ['catalog-equipment', new URLSearchParams(apiQuery).toString(), query.saved],
  );

  const toParams = (changes) =>
    new URLSearchParams(
      Object.entries({ ...query, page: '1', ...changes }).filter(
        ([key, value]) => value && value !== DEFAULTS[key],
      ),
    );
  const update = (changes, options) =>
    setParams(toParams(changes), { resetScroll: false, ...options });
  const hrefFor = (changes) => {
    const search = toParams(changes).toString();
    return search ? `/equipment?${search}` : '/equipment';
  };
  const clearAll = () =>
    setParams(new URLSearchParams(query.view ? { view: query.view } : {}), { resetScroll: false });

  const category =
    !query.saved && query.category
      ? ((list.data?.category?.slug === query.category ? list.data.category : null) ??
        categories.find(({ slug }) => slug === query.category))
      : null;
  const items = list.data?.items ?? [];
  const total = query.saved ? savedCount : list.data?.pagination?.total;
  const activeFilters = ['category', 'stock', 'brand', 'minPrice', 'maxPrice'].filter(
    (key) => query[key],
  ).length;
  const filterProps = {
    categories,
    facets: metadata.data?.facets,
    query,
    hrefFor,
    update,
    clearAll,
    savedCount,
  };

  return (
    <div className="mx-auto w-full max-w-[100rem] px-3.5 pb-8 sm:px-5">
      <EquipmentBanner saved={query.saved} category={category} />
      <div className="mt-4 sm:px-3 lg:mt-6 lg:px-4">
        {metadata.status === 'error' && (
          <LoadError error={metadata.error} onRetry={metadata.reload} what="catalogue filters" />
        )}

        <div className="grid gap-4 lg:grid-cols-[clamp(13.5rem,20vw,18.875rem)_minmax(0,1fr)] lg:gap-5 xl:gap-6">
          <StickyFilters>
            <FilterPanel {...filterProps} />
          </StickyFilters>

          <section aria-label="Equipment results" className="min-w-0">
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[1.125rem] border border-linen bg-porcelain/65 p-2.5 shadow-card sm:px-4">
              <p
                aria-live="polite"
                className="min-w-0 text-sm font-extrabold text-ink tabular-nums"
              >
                {total !== undefined && `${total} item${total === 1 ? '' : 's'} found`}
              </p>
              {!query.saved && (
                <CatalogueSearch
                  key={query.search}
                  search={query.search}
                  onSearch={(search) => update({ search })}
                />
              )}
              <div className="flex shrink-0 items-center gap-2 max-[399px]:w-full max-sm:flex-wrap lg:gap-3">
                <Button
                  variant="secondary"
                  icon={SlidersHorizontal}
                  className="min-h-10 rounded-full border-linen bg-porcelain max-[399px]:px-2.5 lg:hidden"
                  aria-haspopup="dialog"
                  onClick={() => setFiltersOpen(true)}
                >
                  Filters{activeFilters > 0 && ` (${activeFilters})`}
                </Button>
                {!query.saved && (
                  <div className="relative">
                    <label htmlFor="catalog-sort" className="sr-only">
                      Sort
                    </label>
                    <select
                      id="catalog-sort"
                      className="min-h-10 w-[8rem] appearance-none rounded-full border border-transparent bg-porcelain pr-6 pl-3 text-xs font-bold text-ink hover:border-linen sm:w-[10.25rem] sm:text-sm xl:w-[11.5rem]"
                      value={query.sort}
                      onChange={(event) => update({ sort: event.target.value })}
                    >
                      {SORTS.map(([value, label]) => (
                        <option key={value} value={value}>
                          Sort by: {label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-ink"
                    />
                  </div>
                )}
                <ViewToggle
                  view={view}
                  onChange={(next) => update({ view: next, page: query.page })}
                />
              </div>
            </div>

            {query.saved ? (
              <SavedItems view={view} wishlist={wishlist} />
            ) : list.status === 'error' ? (
              <LoadError
                error={list.error}
                onRetry={list.error?.status === 404 ? undefined : list.reload}
                what="the catalogue"
              />
            ) : !list.data ? (
              <TileSkeletons view={view} />
            ) : items.length === 0 && list.status === 'success' ? (
              <EmptyState
                title="No equipment found"
                action={
                  (activeFilters > 0 || query.search) && (
                    <Button variant="secondary" onClick={clearAll}>
                      Clear filters
                    </Button>
                  )
                }
              >
                Try another search or adjust your filters.
              </EmptyState>
            ) : (
              <>
                <ul
                  aria-busy={list.status === 'loading'}
                  className={`${gridClass(view)} transition-opacity ${list.status === 'loading' ? 'opacity-60' : ''}`}
                >
                  {items.map((item, index) => (
                    <EquipmentTile
                      key={item.slug}
                      item={item}
                      priority={index < 4}
                      layout={view}
                      catalogue
                    />
                  ))}
                </ul>
                {list.data.pagination.totalPages > 1 && (
                  <div className="mt-6 border-t border-linen">
                    <Pagination
                      pagination={list.data.pagination}
                      label="items"
                      onPageChange={(page) => update({ page: String(page) }, { resetScroll: true })}
                    />
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>

      <Dialog
        open={compact && filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        placement="right"
        surfaceClassName="bg-sf-sidebar"
        footer={
          <Button onClick={() => setFiltersOpen(false)}>
            Show {total ?? ''} item{total === 1 ? '' : 's'}
          </Button>
        }
      >
        {compact && filtersOpen && (
          <FilterPanel {...filterProps} onNavigate={() => setFiltersOpen(false)} />
        )}
      </Dialog>
    </div>
  );
}
