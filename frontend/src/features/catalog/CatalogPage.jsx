import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import { buttonStyles, filterSelectStyles, inputStyles } from '../../components/ui/styles.js';
import { assetUrl } from '../../lib/config.js';
import { formatPKR } from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import { catalogApi } from './catalog.api.js';
import StockIndicator from './StockIndicator.jsx';

const DEFAULTS = { search: '', category: '', stock: '', sort: 'name', page: '1' };

function EquipmentCard({ item }) {
  return (
    <li>
      <Link to={`/equipment/${item.slug}`} className="group block">
        <div className="aspect-[4/3] overflow-hidden rounded bg-line/50">
          {item.primaryImage ? (
            <img
              src={assetUrl(item.primaryImage.url)}
              alt={item.name}
              loading="lazy"
              className="size-full object-cover transition-opacity group-hover:opacity-90"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-xs text-muted">
              No photo
            </div>
          )}
        </div>
        <div className="mt-3 space-y-1">
          <p className="text-xs text-muted">{item.category.name}</p>
          <h2 className="font-medium text-ink group-hover:underline group-hover:underline-offset-4">
            {item.name}
          </h2>
          {(item.brand || item.model) && (
            <p className="text-xs text-ink-soft">
              {[item.brand, item.model].filter(Boolean).join(' · ')}
            </p>
          )}
          <p className="pt-1 text-sm">
            <span className="font-semibold tabular-nums">{formatPKR(item.pricing.dailyRate)}</span>
            <span className="text-muted"> / day</span>
          </p>
          <StockIndicator availability={item.availability} />
        </div>
      </Link>
    </li>
  );
}

/** Public equipment catalogue: `/equipment`. Filters live in the URL. */
export default function CatalogPage() {
  const [params, setParams] = useSearchParams();
  const query = Object.fromEntries(
    Object.entries(DEFAULTS).map(([key, fallback]) => [key, params.get(key) ?? fallback]),
  );
  const [searchText, setSearchText] = useState(query.search);

  const categories = useResource(
    (signal) => catalogApi.categories({ signal }).then((r) => r.items),
    'catalog-categories',
  );
  const list = useResource(
    (signal) => catalogApi.equipmentList(query, { signal }),
    params.toString(),
  );

  function update(changes) {
    const next = { ...query, page: '1', ...changes };
    setParams(
      new URLSearchParams(
        Object.entries(next).filter(([key, value]) => value && value !== DEFAULTS[key]),
      ),
    );
  }

  const activeCategory = list.data?.category;
  const items = list.data?.items ?? [];

  return (
    <div className="py-10">
      <header className="max-w-2xl">
        <p className="text-sm font-medium text-accent">Equipment rentals</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">
          {activeCategory ? activeCategory.name : 'All equipment'}
        </h1>
        <p className="mt-2 text-sm">
          <Link to="/packages" className="text-accent underline-offset-4 hover:underline">
            Browse ready-made rental packages →
          </Link>
        </p>
        {activeCategory?.description && (
          <p className="mt-2 text-ink-soft">{activeCategory.description}</p>
        )}
      </header>

      <div className="mt-8 flex flex-wrap items-end gap-3 border-y border-line py-4">
        <form
          role="search"
          className="flex min-w-[14rem] flex-1 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            update({ search: searchText.trim() });
          }}
        >
          <input
            type="search"
            aria-label="Search equipment"
            placeholder="Search cameras, lenses, lights…"
            className={inputStyles}
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
          <button type="submit" className={buttonStyles.secondary}>
            Search
          </button>
        </form>
        <select
          aria-label="Category"
          className={filterSelectStyles}
          value={query.category}
          onChange={(event) => update({ category: event.target.value })}
        >
          <option value="">All categories</option>
          {(categories.data ?? []).map((category) => (
            <option key={category.slug} value={category.slug}>
              {category.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Sort"
          className={filterSelectStyles}
          value={query.sort}
          onChange={(event) => update({ sort: event.target.value })}
        >
          <option value="name">Name A–Z</option>
          <option value="price-asc">Price: low to high</option>
          <option value="price-desc">Price: high to low</option>
          <option value="newest">Newest</option>
        </select>
        <label className="flex items-center gap-2 py-2 text-sm text-ink-soft">
          <input
            type="checkbox"
            checked={query.stock === 'available'}
            onChange={(event) => update({ stock: event.target.checked ? 'available' : '' })}
            className="size-4 accent-ink"
          />
          In stock only
        </label>
      </div>

      <div className="pt-8">
        {list.status === 'error' ? (
          <LoadError
            error={list.error}
            onRetry={list.error?.status === 404 ? undefined : list.reload}
            what="the catalogue"
          />
        ) : !list.data ? (
          <LoadingState label="Loading equipment" />
        ) : items.length === 0 ? (
          <EmptyState
            title="No equipment found"
            action={
              params.toString() && (
                <button
                  type="button"
                  className={buttonStyles.secondary}
                  onClick={() => {
                    setSearchText('');
                    setParams(new URLSearchParams());
                  }}
                >
                  Clear filters
                </button>
              )
            }
          >
            Try another search or category.
          </EmptyState>
        ) : (
          <>
            <ul
              aria-busy={list.status === 'loading'}
              className={`grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3 ${list.status === 'loading' ? 'opacity-60' : ''}`}
            >
              {items.map((item) => (
                <EquipmentCard key={item.slug} item={item} />
              ))}
            </ul>
            <Pagination
              pagination={list.data.pagination}
              label="items"
              onPageChange={(page) => update({ page: String(page) })}
            />
          </>
        )}
      </div>
    </div>
  );
}
