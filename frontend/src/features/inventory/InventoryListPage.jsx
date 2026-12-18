import { ArrowUpDown, Plus, RotateCcw, SearchX } from 'lucide-react';
import { useState } from 'react';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card from '../../components/ui/Card.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formatPKR, RECORD_STATUS_LABELS } from '../../lib/format.js';
import { useUrlSearchParams } from '../../lib/routing.js';
import { useResource } from '../../lib/useResource.js';
import EquipmentCard from './EquipmentCard.jsx';
import InventoryInsights from './InventoryInsights.jsx';
import { inventoryApi } from './inventory.api.js';
import { primaryImage } from './images.js';
import { EquipmentImage, ViewToggle, WorkspaceHeader } from './ui.jsx';

// Filters the API understands. `view` (grid | list) is presentation only: it
// lives in the URL too but is never sent to the server.
const DEFAULTS = { search: '', category: '', status: 'active', stock: '', sort: 'name', page: '1' };

const STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
  { value: 'all', label: 'All statuses' },
];
const STOCK_OPTIONS = [
  { value: '', label: 'Any stock' },
  { value: 'available', label: 'Has units in service' },
  { value: 'unavailable', label: 'No units in service' },
];
const SORT_OPTIONS = [
  { value: 'name', label: 'Name A–Z' },
  { value: 'updated', label: 'Recently updated' },
  { value: 'newest', label: 'Newest' },
  { value: 'price-asc', label: 'Daily rate: low to high' },
  { value: 'price-desc', label: 'Daily rate: high to low' },
];

function readQuery(params) {
  return Object.fromEntries(
    Object.entries(DEFAULTS).map(([key, fallback]) => [key, params.get(key) ?? fallback]),
  );
}

const COLUMNS = [
  {
    key: 'name',
    header: 'Equipment',
    render: (item) => (
      <div className="flex items-center gap-3">
        <EquipmentImage
          image={primaryImage(item.images)}
          className="size-11 shrink-0 rounded-md"
          iconClassName="size-4"
        />
        <div className="min-w-0">
          <Link
            to={`/vendor/inventory/${item.id}`}
            className="font-medium break-words text-ink underline-offset-4 hover:underline"
          >
            {item.name}
          </Link>
          <p className="text-xs text-muted">
            {[item.brand, item.model].filter(Boolean).join(' · ') || '—'}
          </p>
        </div>
      </div>
    ),
  },
  {
    key: 'category',
    header: 'Category',
    render: (item) => (
      <>
        {item.category.name}
        {item.category.status === 'archived' && (
          <span className="mt-1 block">
            <StatusBadge status="archived" tone="warning">
              Category archived
            </StatusBadge>
          </span>
        )}
      </>
    ),
  },
  {
    key: 'rate',
    header: 'Daily rate',
    numeric: true,
    render: (item) => (
      <span className="font-medium whitespace-nowrap text-ink">
        {formatPKR(item.pricing.dailyRate)}
      </span>
    ),
  },
  {
    key: 'units',
    header: 'Operational stock',
    render: (item) => (
      <span className="text-xs leading-5 text-ink-soft">
        <span
          className={`font-medium ${item.unitCounts.available ? 'text-ink' : 'text-danger-ink'}`}
        >
          {item.unitCounts.available} in service
        </span>
        {item.unitCounts.maintenance > 0 && (
          <span className="text-warning-ink"> · {item.unitCounts.maintenance} in maintenance</span>
        )}
        {item.unitCounts.retired > 0 && <span> · {item.unitCounts.retired} retired</span>}
      </span>
    ),
  },
  {
    key: 'status',
    header: 'Status',
    render: (item) => (
      <StatusBadge status={item.status}>{RECORD_STATUS_LABELS[item.status]}</StatusBadge>
    ),
  },
  {
    key: 'actions',
    header: <span className="sr-only">Actions</span>,
    align: 'right',
    render: (item) => (
      <div className="flex justify-end gap-1">
        <Link
          to={`/vendor/inventory/${item.id}/edit`}
          className={buttonClass('ghost', 'sm')}
          aria-label={`Edit ${item.name}`}
        >
          Edit
        </Link>
        <Link
          to={`/vendor/inventory/${item.id}/units/new`}
          className={buttonClass('ghost', 'sm')}
          aria-label={`Add unit to ${item.name}`}
        >
          Add unit
        </Link>
      </div>
    ),
  },
];

function GridSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
      <p role="status" className="sr-only">
        Loading inventory…
      </p>
      {[0, 1, 2, 3].map((n) => (
        <div key={n} className="rounded-xl border border-line bg-surface p-2.5">
          <Skeleton className="aspect-[16/10] w-full rounded-lg" />
          <Skeleton className="mt-3 h-4 w-3/4" />
          <Skeleton className="mt-2 h-3 w-1/2" />
          <Skeleton className="mt-4 h-9 w-full" />
        </div>
      ))}
    </div>
  );
}

/**
 * `/vendor/inventory` (Phase R4): equipment models as a product grid (default)
 * or a compact table. Search, filters, sort, page and view all live in the URL,
 * so both views always show the same server-filtered page.
 */
export default function InventoryListPage() {
  const [params, setParams] = useUrlSearchParams();
  const query = readQuery(params);
  const view = params.get('view') === 'list' ? 'list' : 'grid';
  const [searchText, setSearchText] = useState(query.search);
  const [seenSearch, setSeenSearch] = useState(query.search);
  if (seenSearch !== query.search) {
    setSeenSearch(query.search);
    setSearchText(query.search);
  }

  const categories = useResource(
    (signal) => inventoryApi.categories('all', { signal }).then((r) => r.items),
    'categories',
  );
  const list = useResource(
    (signal) => inventoryApi.equipmentList(query, { signal }),
    ['inventory-list', new URLSearchParams(cleanEntries(query)).toString()],
  );

  function cleanEntries(values) {
    return Object.entries(values).filter(([key, value]) => value && value !== DEFAULTS[key]);
  }
  function write(next, nextView = view) {
    const entries = cleanEntries(next);
    if (nextView === 'list') entries.push(['view', 'list']);
    setParams(new URLSearchParams(entries));
  }
  /** Any filter change returns to page 1; the view is kept. */
  const update = (changes) => write({ ...query, page: '1', ...changes });

  const filtered = Boolean(
    query.search ||
    query.category ||
    query.stock ||
    query.status !== DEFAULTS.status ||
    query.sort !== DEFAULTS.sort,
  );
  const items = list.data?.items ?? [];
  const pagination = list.data?.pagination;

  function reset() {
    setSearchText('');
    write({});
  }

  const categoryOptions = [
    { value: '', label: 'All categories' },
    ...(categories.data ?? []).map((c) => ({
      value: c.id,
      label: c.status === 'archived' ? `${c.name} (archived)` : c.name,
    })),
  ];

  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Equipment"
        description="Equipment models with their pricing, photos and physical units."
        actions={
          <Link
            to="/vendor/inventory/new"
            className={`${buttonClass('accent')} flex-1 sm:flex-none`}
          >
            <Plus aria-hidden="true" />
            Add equipment
          </Link>
        }
      />

      <InventoryInsights />

      <Card className="p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <form
            role="search"
            className="flex min-w-0 flex-[1_1_20rem] gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              update({ search: searchText.trim() });
            }}
          >
            <SearchField
              label="Search equipment"
              placeholder="Search by name, brand or model"
              className="min-w-0 flex-1"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              onClear={() => {
                setSearchText('');
                if (query.search) update({ search: '' });
              }}
            />
            <Button type="submit" variant="secondary" className="max-sm:min-h-11">
              Search
            </Button>
          </form>
          <Button
            variant="ghost"
            icon={RotateCcw}
            onClick={reset}
            disabled={!filtered}
            className="max-sm:min-h-11"
          >
            Reset filters
          </Button>
        </div>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:flex lg:flex-wrap">
          <InlineSelect
            label="Category"
            prefix="Category"
            value={query.category}
            onChange={(v) => update({ category: v })}
            options={categoryOptions}
            className="lg:w-60"
          />
          <InlineSelect
            label="Status"
            prefix="Status"
            value={query.status}
            onChange={(v) => update({ status: v })}
            options={STATUS_OPTIONS}
            className="lg:w-48"
          />
          <InlineSelect
            label="Stock"
            prefix="Stock"
            value={query.stock}
            onChange={(v) => update({ stock: v })}
            options={STOCK_OPTIONS}
            className="lg:w-64"
          />
          <InlineSelect
            label="Sort"
            prefix="Sort by"
            icon={ArrowUpDown}
            value={query.sort}
            onChange={(v) => update({ sort: v })}
            options={SORT_OPTIONS}
            className="lg:w-72"
          />
        </div>
      </Card>

      <section aria-labelledby="equipment-results" className="space-y-3">
        <h2 id="equipment-results" className="sr-only">
          Equipment
        </h2>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[0.8125rem] text-muted tabular-nums" aria-live="polite">
            {pagination &&
              `${pagination.total} equipment model${pagination.total === 1 ? '' : 's'}`}
          </p>
          <ViewToggle value={view} onChange={(v) => write(query, v)} />
        </div>

        {list.status === 'error' ? (
          <LoadError error={list.error} onRetry={list.reload} what="the inventory" />
        ) : !list.data ? (
          <GridSkeleton />
        ) : items.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title={filtered ? 'No equipment matches these filters' : 'No equipment yet'}
            action={
              filtered ? (
                <Button variant="secondary" icon={RotateCcw} onClick={reset}>
                  Clear filters
                </Button>
              ) : (
                <Link to="/vendor/inventory/new" className={buttonClass('primary')}>
                  Add your first equipment
                </Link>
              )
            }
          >
            {filtered
              ? 'Try a different search or filter.'
              : 'Add equipment to start building your catalogue.'}
          </EmptyState>
        ) : (
          <div
            className={`transition-opacity ${list.status === 'loading' ? 'opacity-60' : ''}`}
            aria-busy={list.status === 'loading'}
          >
            {view === 'grid' ? (
              <ul
                aria-label="Equipment"
                className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4"
              >
                {items.map((item) => (
                  <li key={item.id} className="flex min-w-0 [&>article]:flex-1">
                    <EquipmentCard item={item} />
                  </li>
                ))}
              </ul>
            ) : (
              <Card className="overflow-hidden">
                <DataTable
                  caption="Equipment"
                  minWidth="52rem"
                  stackBelow="lg"
                  rows={items}
                  columns={COLUMNS}
                  variant="card"
                  density="comfortable"
                />
              </Card>
            )}
          </div>
        )}

        {list.data && items.length > 0 && (
          <Pagination
            pagination={pagination}
            label="items"
            onPageChange={(page) => write({ ...query, page: String(page) })}
          />
        )}
      </section>

      <p className="text-xs text-muted">
        Units in service are operational stock today — not availability for particular dates.
        Customers see date-specific availability when they choose a rental period.
      </p>
    </div>
  );
}
