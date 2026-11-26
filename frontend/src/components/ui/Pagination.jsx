import { ChevronLeft, ChevronRight } from 'lucide-react';
import Button from './Button.jsx';

/** Previous/next pagination with a "Showing X–Y of Z" summary. */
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
      <p className="tabular-nums">
        {total === 0 ? `No ${label}` : `Showing ${first}–${last} of ${total} ${label}`}
      </p>
      {totalPages > 1 && (
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={ChevronLeft}
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            Previous
          </Button>
          <span className="px-1 text-xs tabular-nums">
            Page {page} of {totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            iconEnd={ChevronRight}
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </nav>
  );
}
