import { useState } from 'react';
import EquipmentTile from '../catalog/EquipmentTile.jsx';
import PackageTile from '../rental/PackageTile.jsx';
import { useRecentlyViewed } from './useRecentlyViewed.js';

/**
 * Reusable "Recently viewed" strip (Batch A). Shows current catalogue data only and
 * hides itself when there is nothing to show. `exclude` leaves out the listing on the
 * current page. Signed-in customers' history comes from their account; guests' from
 * this browser.
 */
export default function RecentlyViewedSection({
  exclude = null,
  limit = 8,
  title = 'Recently viewed',
  className = '',
}) {
  const { items, status, clear } = useRecentlyViewed({ limit: limit + 1 });
  const [clearing, setClearing] = useState(false);
  const shown = items
    .filter((i) => !(exclude && i.kind === exclude.kind && i.listing.slug === exclude.slug))
    .slice(0, limit);
  if (status !== 'success' || shown.length === 0) return null;

  return (
    <section aria-labelledby="recently-viewed-heading" className={className}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="recently-viewed-heading" className="text-lg font-bold text-ink">
          {title}
        </h2>
        <button
          type="button"
          className="min-h-9 text-sm font-medium text-ink-soft underline underline-offset-4 hover:text-ink disabled:opacity-60"
          disabled={clearing}
          onClick={async () => {
            setClearing(true);
            try {
              await clear();
            } finally {
              setClearing(false);
            }
          }}
        >
          Clear history
        </button>
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {shown.map((item) =>
          item.kind === 'equipment' ? (
            <EquipmentTile key={`e:${item.listing.slug}`} item={item.listing} as="h3" />
          ) : (
            <PackageTile key={`p:${item.listing.slug}`} pkg={item.listing} as="h3" />
          ),
        )}
      </ul>
    </section>
  );
}
