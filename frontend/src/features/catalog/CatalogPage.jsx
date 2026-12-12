import { ArrowRight, Heart, LayoutGrid, LayoutList, Search, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams, linkTo, returnLocation } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import CheckboxField from '../../components/form/CheckboxField.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import { useMediaQuery } from '../../lib/useMediaQuery.js';
import { useResource } from '../../lib/useResource.js';
import { CATALOGUE_ART } from '../../components/storefront/assets.js';
import { catalogApi } from './catalog.api.js';
import { categoryIcon } from './categoryIcons.js';
import EquipmentTile from './EquipmentTile.jsx';
import { useWishlist } from '../browsing/useWishlist.js';

// `saved` and `view` are page-only: they never reach the catalogue API.
const DEFAULTS = {
  search: '',
  category: '',
  stock: '',
  sort: 'name',
  page: '1',
  saved: '',
  view: '',
};
const API_KEYS = ['search', 'category', 'stock', 'sort', 'page'];
const PAGE_SIZE = '24';
const SORTS = [
  ['name', 'Name A–Z'],
  ['price-asc', 'Price: low to high'],
  ['price-desc', 'Price: high to low'],
  ['newest', 'Newest'],
];

const rowClass = (active) =>
  `group/row flex min-h-11 items-center gap-3 rounded-md px-3 text-[0.9375rem] transition-colors duration-200 lg:min-h-9.5 lg:text-sm ${
    active
      ? 'bg-sf-lime-soft font-semibold text-forest'
      : 'text-ink-soft hover:bg-sf-hover hover:text-ink'
  }`;

function Count({ value, active }) {
  if (value === undefined) return null;
  return (
    <span className={`ml-auto text-xs tabular-nums ${active ? 'text-forest' : 'text-muted'}`}>
      {value}
    </span>
  );
}

/** Categories, the saved list and the operational-stock filter (sidebar on desktop, drawer on phones). */
function FilterPanel({ categories, query, hrefFor, update, savedCount, onNavigate }) {
  const total = categories?.reduce((sum, c) => sum + (c.equipmentCount ?? 0), 0);
  const all = !query.category && !query.saved;
  return (
    <div className="space-y-6">
      <nav aria-label="Categories">
        <h2 className="px-3 text-[0.6875rem] font-bold tracking-[0.14em] text-muted uppercase">
          Category
        </h2>
        <ul className="mt-2 space-y-0.5">
          <li>
            <Link
              {...linkTo(hrefFor({ category: '', saved: '' }))}
              aria-current={all ? 'page' : undefined}
              className={rowClass(all)}
              onClick={onNavigate}
            >
              <LayoutGrid aria-hidden="true" strokeWidth={1.7} className="size-4 shrink-0" />
              All equipment
              <Count value={total} active={all} />
            </Link>
          </li>
          {(categories ?? []).map((category) => {
            const Icon = categoryIcon(category);
            const active = !query.saved && query.category === category.slug;
            return (
              <li key={category.slug}>
                <Link
                  {...linkTo(hrefFor({ category: category.slug, saved: '' }))}
                  aria-current={active ? 'page' : undefined}
                  className={rowClass(active)}
                  onClick={onNavigate}
                >
                  <Icon aria-hidden="true" strokeWidth={1.7} className="size-4 shrink-0" />
                  <span className="min-w-0 truncate">{category.name}</span>
                  <Count value={category.equipmentCount} active={active} />
                </Link>
              </li>
            );
          })}
          {!categories && (
            <li aria-hidden="true" className="space-y-2 px-3 pt-1">
              {[0, 1, 2, 3].map((n) => (
                <Skeleton key={n} className="h-5 w-full rounded-sm bg-sf-skeleton" />
              ))}
            </li>
          )}
        </ul>
      </nav>
      <div className="border-t border-linen pt-4">
        <Link
          {...linkTo(hrefFor({ saved: '1', category: '', search: '', stock: '' }))}
          aria-current={query.saved ? 'page' : undefined}
          className={rowClass(Boolean(query.saved))}
          onClick={onNavigate}
        >
          <Heart aria-hidden="true" strokeWidth={1.7} className="size-4 shrink-0" />
          Saved
          <Count value={savedCount} active={Boolean(query.saved)} />
        </Link>
      </div>
      {!query.saved && (
        <div className="border-t border-linen px-3 pt-4">
          <h2 className="text-[0.6875rem] font-bold tracking-[0.14em] text-muted uppercase">
            Stock
          </h2>
          <CheckboxField
            className="mt-1"
            label="In stock only"
            description="Units in service today. Your dates are checked on the equipment page."
            checked={query.stock === 'available'}
            onChange={(event) => update({ stock: event.target.checked ? 'available' : '' })}
          />
        </div>
      )}
    </div>
  );
}

/** Phones and tablets: categories as a horizontal chip rail under the toolbar. */
function CategoryRail({ categories, query, hrefFor }) {
  if (!categories?.length) return null;
  const chip = (active) =>
    `inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[0.8125rem] font-semibold transition-colors ${
      active
        ? 'border-transparent bg-sf-lime-soft text-forest'
        : 'border-linen bg-porcelain text-ink-soft hover:border-sf-line-hover hover:text-ink'
    }`;
  const all = !query.category && !query.saved;
  return (
    <nav
      aria-label="Category shortcuts"
      className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:-mx-6 sm:px-6"
    >
      <Link
        {...linkTo(hrefFor({ category: '', saved: '' }))}
        aria-current={all ? 'page' : undefined}
        className={chip(all)}
      >
        All
      </Link>
      {categories.map((category) => {
        const Icon = categoryIcon(category);
        const active = !query.saved && query.category === category.slug;
        return (
          <Link
            key={category.slug}
            {...linkTo(hrefFor({ category: category.slug, saved: '' }))}
            aria-current={active ? 'page' : undefined}
            className={chip(active)}
          >
            <Icon aria-hidden="true" strokeWidth={1.8} className="size-3.5" />
            {category.name}
          </Link>
        );
      })}
    </nav>
  );
}

function ViewToggle({ view, onChange }) {
  const button = (active) =>
    `inline-flex size-9 items-center justify-center rounded-md transition-colors [&_svg]:size-4 ${
      active ? 'bg-sf-lime text-forest' : 'text-muted hover:bg-sf-hover hover:text-ink'
    }`;
  return (
    <div
      role="group"
      aria-label="Layout"
      className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-linen bg-porcelain p-0.5"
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
    ? 'grid gap-3 xl:grid-cols-2'
    : 'grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4';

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
              className={`aspect-[4/3] rounded-md bg-sf-skeleton ${view === 'list' ? 'w-32 sm:w-44' : 'w-full'}`}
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
            layout={view === 'list' ? 'list' : 'grid'}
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

/** Public equipment catalogue: `/equipment`. Filters live in the URL. */
export default function CatalogPage() {
  const [params, setParams] = useUrlSearchParams();
  const query = Object.fromEntries(
    Object.entries(DEFAULTS).map(([key, fallback]) => [key, params.get(key) ?? fallback]),
  );
  const [searchText, setSearchText] = useState(query.search);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const compact = useMediaQuery('(max-width: 63.999rem)');
  const wishlist = useWishlist();
  const savedCount = wishlist.items.filter(
    (i) => i.kind === 'equipment' && i.state !== 'unavailable' && i.state !== 'removed',
  ).length;
  const view = query.view === 'list' ? 'list' : 'grid';

  const categories = useResource(
    (signal) => catalogApi.categories({ signal }).then((r) => r.items),
    'catalog-categories',
  );
  const apiQuery = {
    ...Object.fromEntries(API_KEYS.map((key) => [key, query[key]])),
    limit: PAGE_SIZE,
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
  const update = (changes) => setParams(toParams(changes));
  const hrefFor = (changes) => {
    const search = toParams(changes).toString();
    return search ? `/equipment?${search}` : '/equipment';
  };
  const clearAll = () => {
    setSearchText('');
    setParams(new URLSearchParams(query.view ? { view: query.view } : {}));
  };

  const activeCategory = query.saved ? null : list.data?.category;
  const items = list.data?.items ?? [];
  const total = query.saved ? savedCount : list.data?.pagination?.total;
  const filtered = Boolean(query.search || query.category || query.stock);
  const activeFilters = [query.category, query.stock].filter(Boolean).length;

  return (
    <div className="pt-4 pb-4 sm:pt-6">
      <header className="relative isolate overflow-hidden pb-4 sm:pt-2 sm:pb-6">
        {/* Decorative art direction only — not a product listing. */}
        <img
          src={CATALOGUE_ART.src}
          srcSet={CATALOGUE_ART.webp}
          sizes="(min-width: 768px) 560px, 1px"
          alt=""
          aria-hidden="true"
          width={CATALOGUE_ART.width}
          height={CATALOGUE_ART.height}
          decoding="async"
          fetchPriority="low"
          className="pointer-events-none absolute -top-6 right-0 -z-10 hidden h-[calc(100%+2.5rem)] w-auto max-w-[48%] object-contain object-right opacity-[0.13] grayscale [mask-image:linear-gradient(to_right,transparent,black_35%)] md:block"
        />
        <p className="text-[0.6875rem] font-bold tracking-[0.16em] text-muted uppercase">
          {query.saved ? 'Saved' : activeCategory ? 'Category' : 'Catalogue'}
        </p>
        <h1 className="mt-1.5 font-manrope text-[1.75rem] leading-tight font-bold tracking-[-0.02em] text-ink sm:text-[2.125rem]">
          {query.saved ? 'Saved equipment' : activeCategory ? activeCategory.name : 'All equipment'}
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm text-ink-soft sm:text-[0.9375rem]">
          {activeCategory?.description
            ? activeCategory.description
            : query.saved
              ? 'Items you’ve hearted on this device, with today’s prices and stock.'
              : 'Daily and hourly rates with refundable deposits shown up front. Prefer a ready-made kit?'}{' '}
          <Link
            to="/packages"
            className="group inline-flex items-center gap-1 rounded-xs font-bold whitespace-nowrap text-ink"
          >
            Browse packages
            <ArrowRight
              aria-hidden="true"
              className="size-3.5 transition-transform duration-300 group-hover:translate-x-0.5"
            />
          </Link>
        </p>
      </header>

      <div className="grid gap-6 border-t border-linen pt-4 sm:pt-5 lg:grid-cols-[14.5rem_minmax(0,1fr)] lg:gap-7">
        <aside
          className="rf-scrollbar-hidden hidden lg:sticky lg:top-[calc(var(--sf-header-h)+1rem)] lg:max-h-[calc(100dvh-var(--sf-header-h)-2rem)] lg:block lg:self-start lg:overflow-y-auto lg:overscroll-contain"
          aria-label="Filters"
        >
          <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
            <FilterPanel
              categories={categories.data}
              query={query}
              hrefFor={hrefFor}
              update={update}
              savedCount={savedCount}
            />
          </div>
        </aside>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {!query.saved && (
              <form
                role="search"
                className="relative flex min-w-0 flex-[1_1_18rem]"
                onSubmit={(event) => {
                  event.preventDefault();
                  update({ search: searchText.trim() });
                }}
              >
                <SearchField
                  label="Filter equipment"
                  placeholder="Search equipment (e.g. cameras, lenses, lights)…"
                  className="min-w-0 flex-1 [&_input]:min-h-11 [&_input]:rounded-full [&_input]:border-linen [&_input]:bg-porcelain [&_input]:pr-32 [&_input]:hover:border-sf-line-hover [&_input]:focus:border-forest/60 [&_button]:right-[5.25rem]"
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                  onClear={() => {
                    setSearchText('');
                    if (query.search) update({ search: '' });
                  }}
                />
                <button
                  type="submit"
                  className="absolute top-1/2 right-1.5 inline-flex h-8 -translate-y-1/2 items-center gap-1.5 rounded-full bg-forest px-3 text-xs font-semibold text-ivory transition-colors hover:bg-pine"
                >
                  <Search aria-hidden="true" className="size-3.5 max-sm:hidden" />
                  Search
                </button>
              </form>
            )}
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <Button
                variant="secondary"
                icon={SlidersHorizontal}
                className="min-h-11 flex-1 rounded-lg border-linen bg-porcelain sm:flex-none lg:hidden"
                aria-haspopup="dialog"
                onClick={() => setFiltersOpen(true)}
              >
                Filters
                {activeFilters > 0 && (
                  <span className="rounded-full bg-forest px-1.5 text-xs text-ivory">
                    {activeFilters}
                  </span>
                )}
              </Button>
              {!query.saved && (
                <div className="relative min-w-0 flex-1 sm:flex-none">
                  <label className="sr-only" htmlFor="catalog-sort">
                    Sort
                  </label>
                  <select
                    id="catalog-sort"
                    className="min-h-11 w-full appearance-none rounded-lg border border-linen bg-porcelain bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2216%22 height=%2216%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%235e6a62%22 stroke-width=%222%22><path d=%22m6 9 6 6 6-6%22/></svg>')] bg-[length:1rem] bg-[position:right_0.75rem_center] bg-no-repeat py-2 pr-9 pl-3 text-sm font-medium text-ink transition-colors hover:border-sf-line-hover focus:border-forest/60 sm:w-auto"
                    value={query.sort}
                    onChange={(event) => update({ sort: event.target.value })}
                  >
                    {SORTS.map(([value, label]) => (
                      <option key={value} value={value}>
                        Sort: {label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <ViewToggle
                view={view}
                onChange={(next) => update({ view: next, page: query.page })}
              />
            </div>
          </div>

          {compact && <CategoryRail categories={categories.data} query={query} hrefFor={hrefFor} />}

          <div className="mt-3 flex min-h-8 flex-wrap items-center justify-between gap-3 text-sm">
            <p aria-live="polite" className="font-medium text-ink-soft tabular-nums">
              {total === undefined
                ? ' '
                : `${total} item${total === 1 ? '' : 's'}${query.search && !query.saved ? ` matching “${query.search}”` : ''}`}
            </p>
            {filtered && !query.saved && (
              <button
                type="button"
                className="min-h-11 rounded-xs text-sm font-semibold text-forest underline underline-offset-4 sm:min-h-8"
                onClick={clearAll}
              >
                Clear all filters
              </button>
            )}
          </div>

          <div className="pt-2">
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
            ) : items.length === 0 ? (
              <EmptyState
                title="No equipment found"
                action={
                  filtered && (
                    <Button variant="secondary" onClick={clearAll}>
                      Clear filters
                    </Button>
                  )
                }
              >
                Try another search or category.
              </EmptyState>
            ) : (
              <>
                <ul
                  aria-busy={list.status === 'loading'}
                  className={`${gridClass(view)} transition-opacity ${
                    list.status === 'loading' ? 'opacity-60' : ''
                  }`}
                >
                  {items.map((item, index) => (
                    <EquipmentTile key={item.slug} item={item} priority={index < 4} layout={view} />
                  ))}
                </ul>
                {list.data.pagination.totalPages > 1 && (
                  <div className="mt-6 border-t border-linen">
                    <Pagination
                      pagination={list.data.pagination}
                      label="items"
                      onPageChange={(page) => update({ page: String(page) })}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <Dialog
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        placement="right"
        footer={
          <Button onClick={() => setFiltersOpen(false)}>
            Show {total ?? ''} item{total === 1 ? '' : 's'}
          </Button>
        }
      >
        {filtersOpen && (
          <FilterPanel
            categories={categories.data}
            query={query}
            hrefFor={hrefFor}
            update={update}
            savedCount={savedCount}
            onNavigate={() => setFiltersOpen(false)}
          />
        )}
      </Dialog>
    </div>
  );
}
