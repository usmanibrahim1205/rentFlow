import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams, linkTo } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import CheckboxField from '../../components/form/CheckboxField.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import { filterSelectStyles } from '../../components/ui/styles.js';
import { useResource } from '../../lib/useResource.js';
import { catalogApi } from './catalog.api.js';
import EquipmentTile from './EquipmentTile.jsx';

const DEFAULTS = { search: '', category: '', stock: '', sort: 'name', page: '1' };
const SORTS = [
  ['name', 'Name A–Z'],
  ['price-asc', 'Price: low to high'],
  ['price-desc', 'Price: high to low'],
  ['newest', 'Newest'],
];

/** Category links + the operational-stock filter (sidebar on desktop, drawer on phones). */
function FilterPanel({ categories, query, hrefFor, update, onNavigate }) {
  const linkClass = (active) =>
    `flex min-h-9 items-center justify-between gap-3 border-l-2 py-1.5 pl-3 text-sm ${
      active
        ? 'border-ink font-medium text-ink'
        : 'border-transparent text-ink-soft hover:border-line-strong hover:text-ink'
    }`;
  return (
    <div className="space-y-8">
      <nav aria-label="Categories">
        <h2 className="type-overline text-muted">Category</h2>
        <ul className="mt-3">
          <li>
            <Link
              {...linkTo(hrefFor({ category: '' }))}
              aria-current={!query.category ? 'page' : undefined}
              className={linkClass(!query.category)}
              onClick={onNavigate}
            >
              All equipment
            </Link>
          </li>
          {(categories ?? []).map((category) => (
            <li key={category.slug}>
              <Link
                {...linkTo(hrefFor({ category: category.slug }))}
                aria-current={query.category === category.slug ? 'page' : undefined}
                className={linkClass(query.category === category.slug)}
                onClick={onNavigate}
              >
                <span className="min-w-0">{category.name}</span>
                <span className="text-xs text-muted tabular-nums">{category.equipmentCount}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div>
        <h2 className="type-overline text-muted">Stock</h2>
        <CheckboxField
          className="mt-1"
          label="In stock only"
          description="Units in service today. Your dates are checked on the equipment page."
          checked={query.stock === 'available'}
          onChange={(event) => update({ stock: event.target.checked ? 'available' : '' })}
        />
      </div>
    </div>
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

  const categories = useResource(
    (signal) => catalogApi.categories({ signal }).then((r) => r.items),
    'catalog-categories',
  );
  const list = useResource(
    (signal) => catalogApi.equipmentList(query, { signal }),
    ['catalog-equipment', params.toString()],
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

  const activeCategory = list.data?.category;
  const items = list.data?.items ?? [];
  const total = list.data?.pagination?.total;
  const filtered = Boolean(query.search || query.category || query.stock);

  return (
    <div className="pt-10 pb-4 sm:pt-14">
      <header className="border-b border-line pb-8">
        <p className="type-overline text-muted">{activeCategory ? 'Category' : 'Catalogue'}</p>
        <h1 className="mt-2 type-headline">
          {activeCategory ? activeCategory.name : 'All equipment'}
        </h1>
        {activeCategory?.description ? (
          <p className="mt-3 max-w-2xl text-ink-soft">{activeCategory.description}</p>
        ) : (
          <p className="mt-3 max-w-2xl text-ink-soft">
            Daily and hourly rates with refundable deposits shown up front. Prefer a ready-made kit?{' '}
            <Link to="/packages" className="font-medium text-ink underline underline-offset-4">
              Browse packages
            </Link>
            .
          </p>
        )}
      </header>

      <div className="grid gap-10 pt-8 lg:grid-cols-[13rem_minmax(0,1fr)] xl:gap-14">
        <aside className="hidden lg:block" aria-label="Filters">
          <FilterPanel
            categories={categories.data}
            query={query}
            hrefFor={hrefFor}
            update={update}
          />
        </aside>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <form
              role="search"
              className="flex min-w-0 flex-[1_1_16rem] gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                update({ search: searchText.trim() });
              }}
            >
              <SearchField
                label="Search equipment"
                placeholder="Search cameras, lenses, lights…"
                className="min-w-0 flex-1"
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
                onClear={() => {
                  setSearchText('');
                  if (query.search) update({ search: '' });
                }}
              />
              <Button type="submit" variant="secondary">
                Search
              </Button>
            </form>
            <Button
              variant="secondary"
              icon={SlidersHorizontal}
              className="lg:hidden"
              aria-haspopup="dialog"
              onClick={() => setFiltersOpen(true)}
            >
              Filters
              {(query.category || query.stock) && (
                <span className="rounded-xs bg-ink px-1.5 text-xs text-canvas">
                  {[query.category, query.stock].filter(Boolean).length}
                </span>
              )}
            </Button>
            <label className="sr-only" htmlFor="catalog-sort">
              Sort
            </label>
            <select
              id="catalog-sort"
              className={filterSelectStyles}
              value={query.sort}
              onChange={(event) => update({ sort: event.target.value })}
            >
              {SORTS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="mt-5 flex min-h-8 flex-wrap items-center justify-between gap-3 text-sm">
            <p aria-live="polite" className="text-ink-soft tabular-nums">
              {total === undefined
                ? ' '
                : `${total} item${total === 1 ? '' : 's'}${query.search ? ` matching “${query.search}”` : ''}`}
            </p>
            {filtered && (
              <button
                type="button"
                className="min-h-8 text-sm font-medium text-ink underline underline-offset-4"
                onClick={() => {
                  setSearchText('');
                  setParams(new URLSearchParams());
                }}
              >
                Clear all filters
              </button>
            )}
          </div>

          <div className="pt-5">
            {list.status === 'error' ? (
              <LoadError
                error={list.error}
                onRetry={list.error?.status === 404 ? undefined : list.reload}
                what="the catalogue"
              />
            ) : !list.data ? (
              <div aria-busy="true">
                <p role="status" className="sr-only">
                  Loading equipment…
                </p>
                <div className="grid grid-cols-1 gap-x-6 gap-y-10 min-[360px]:grid-cols-2 xl:grid-cols-3">
                  {[0, 1, 2, 3, 4, 5].map((n) => (
                    <div key={n} className="space-y-3">
                      <Skeleton className="aspect-[4/3] w-full" />
                      <Skeleton className="h-4 w-2/3" />
                      <Skeleton className="h-4 w-1/3" />
                    </div>
                  ))}
                </div>
              </div>
            ) : items.length === 0 ? (
              <EmptyState
                title="No equipment found"
                action={
                  params.toString() && (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setSearchText('');
                        setParams(new URLSearchParams());
                      }}
                    >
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
                  className={`grid grid-cols-1 gap-x-4 gap-y-10 transition-opacity sm:gap-x-6 sm:gap-y-12 min-[360px]:grid-cols-2 xl:grid-cols-3 ${
                    list.status === 'loading' ? 'opacity-60' : ''
                  }`}
                >
                  {items.map((item, index) => (
                    <EquipmentTile key={item.slug} item={item} priority={index < 3} />
                  ))}
                </ul>
                <div className="mt-10 border-t border-line">
                  <Pagination
                    pagination={list.data.pagination}
                    label="items"
                    onPageChange={(page) => update({ page: String(page) })}
                  />
                </div>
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
            onNavigate={() => setFiltersOpen(false)}
          />
        )}
      </Dialog>
    </div>
  );
}
