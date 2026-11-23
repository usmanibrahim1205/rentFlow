import { buttonStyles } from './styles.js';

/** Previous/next pagination with a "page X of Y" summary. */
export default function Pagination({ pagination, onPageChange, label = 'items' }) {
  if (!pagination) return null;
  const { page, totalPages, total, limit } = pagination;
  const first = total === 0 ? 0 : (page - 1) * limit + 1;
  const last = Math.min(page * limit, total);

  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm text-ink-soft"
    >
      <p>{total === 0 ? `No ${label}` : `Showing ${first}–${last} of ${total} ${label}`}</p>
      {totalPages > 1 && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={buttonStyles.small}
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            Previous
          </button>
          <span className="px-1 text-xs">
            Page {page} of {totalPages}
          </span>
          <button
            type="button"
            className={buttonStyles.small}
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </nav>
  );
}
