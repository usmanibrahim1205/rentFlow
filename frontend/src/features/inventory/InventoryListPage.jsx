import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles, inputStyles } from '../../components/ui/styles.js';
import { assetUrl } from '../../lib/config.js';
import { formatPKR, RECORD_STATUS_LABELS } from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import { inventoryApi } from './inventory.api.js';

const DEFAULTS = { search: '', category: '', status: 'active', stock: '', sort: 'name', page: '1' };

function readQuery(params) {
  return Object.fromEntries(
    Object.entries(DEFAULTS).map(([key, fallback]) => [key, params.get(key) ?? fallback]),
  );
}

function Thumbnail({ image }) {
  return image ? (
    <img
      src={assetUrl(image.url)}
      alt=""
      className="size-10 shrink-0 rounded object-cover"
      loading="lazy"
      aria-hidden="true"
    />
  ) : (
    <span aria-hidden="true" className="size-10 shrink-0 rounded bg-line/60" />
  );
}

export default function InventoryListPage() {
  const [params, setParams] = useSearchParams();
  const query = readQuery(params);
  const [searchText, setSearchText] = useState(query.search);

  const categories = useResource(
    (signal) => inventoryApi.categories('all', { signal }).then((r) => r.items),
    'categories',
  );
  const list = useResource(
    (signal) => inventoryApi.equipmentList(query, { signal }),
    params.toString(),
  );

  /** Updates URL parameters; any filter change returns to page 1. */
  function update(changes) {
    const next = { ...query, page: '1', ...changes };
    const cleaned = Object.entries(next).filter(([key, value]) => value && value !== DEFAULTS[key]);
    setParams(new URLSearchParams(cleaned));
  }

  const hasFilters = query.search || query.category || query.stock || query.status !== 'active';
  const items = list.data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="Inventory"
        meta={<span>Equipment models, pricing, photos and physical units.</span>}
        actions={
          <Link to="/vendor/inventory/new" className={buttonStyles.primary}>
            Add equipment
          </Link>
        }
      />

      <div className="flex flex-wrap items-end gap-3 border-y border-line py-4">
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
            placeholder="Search name, brand or model"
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
            <option key={category.id} value={category.id}>
              {category.name}
              {category.status === 'archived' ? ' (archived)' : ''}
            </option>
          ))}
        </select>
        <select
          aria-label="Status"
          className={filterSelectStyles}
          value={query.status}
          onChange={(event) => update({ status: event.target.value })}
        >
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All statuses</option>
        </select>
        <select
          aria-label="Stock"
          className={filterSelectStyles}
          value={query.stock}
          onChange={(event) => update({ stock: event.target.value })}
        >
          <option value="">Any stock</option>
          <option value="available">Has available units</option>
          <option value="unavailable">No available units</option>
        </select>
        <select
          aria-label="Sort"
          className={filterSelectStyles}
          value={query.sort}
          onChange={(event) => update({ sort: event.target.value })}
        >
          <option value="name">Name A–Z</option>
          <option value="updated">Recently updated</option>
          <option value="newest">Newest</option>
          <option value="price-asc">Daily rate: low to high</option>
          <option value="price-desc">Daily rate: high to low</option>
        </select>
      </div>

      {list.status === 'error' ? (
        <div className="py-6">
          <LoadError error={list.error} onRetry={list.reload} what="the inventory" />
        </div>
      ) : !list.data ? (
        <LoadingState label="Loading inventory" />
      ) : items.length === 0 ? (
        <div className="py-6">
          <EmptyState
            title={hasFilters ? 'No equipment matches these filters' : 'No equipment yet'}
            action={
              hasFilters ? (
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
              ) : (
                <Link to="/vendor/inventory/new" className={buttonStyles.primary}>
                  Add your first equipment
                </Link>
              )
            }
          >
            {hasFilters
              ? 'Try a different search or filter.'
              : 'Add equipment to start building your catalogue.'}
          </EmptyState>
        </div>
      ) : (
        <div
          className={`overflow-x-auto transition-opacity ${list.status === 'loading' ? 'opacity-60' : ''}`}
          aria-busy={list.status === 'loading'}
        >
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th scope="col" className="py-3 pr-4 font-medium">
                  Equipment
                </th>
                <th scope="col" className="py-3 pr-4 font-medium">
                  Category
                </th>
                <th scope="col" className="py-3 pr-4 text-right font-medium">
                  Daily rate
                </th>
                <th scope="col" className="py-3 pr-4 font-medium">
                  Units
                </th>
                <th scope="col" className="py-3 font-medium">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {items.map((item) => (
                <tr key={item.id} className="align-middle">
                  <td className="py-3 pr-4">
                    <div className="flex items-center gap-3">
                      <Thumbnail image={item.images[0]} />
                      <div className="min-w-0">
                        <Link
                          to={`/vendor/inventory/${item.id}`}
                          className="font-medium text-ink underline-offset-4 hover:underline"
                        >
                          {item.name}
                        </Link>
                        <p className="truncate text-xs text-muted">
                          {[item.brand, item.model].filter(Boolean).join(' · ') || '—'}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 pr-4">
                    {item.category.name}
                    {item.category.status === 'archived' && (
                      <span className="ml-2">
                        <StatusBadge status="archived" tone="warning">
                          Category archived
                        </StatusBadge>
                      </span>
                    )}
                  </td>
                  <td className="py-3 pr-4 text-right tabular-nums">
                    {formatPKR(item.pricing.dailyRate)}
                  </td>
                  <td className="py-3 pr-4 text-xs text-ink-soft">
                    <span className={item.unitCounts.available ? 'text-success' : 'text-danger'}>
                      {item.unitCounts.available} available
                    </span>
                    {item.unitCounts.maintenance > 0 && (
                      <span> · {item.unitCounts.maintenance} in maintenance</span>
                    )}
                  </td>
                  <td className="py-3">
                    <StatusBadge status={item.status}>
                      {RECORD_STATUS_LABELS[item.status]}
                    </StatusBadge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {list.data && items.length > 0 && (
        <Pagination
          pagination={list.data.pagination}
          label="items"
          onPageChange={(page) => update({ page: String(page) })}
        />
      )}
    </div>
  );
}
