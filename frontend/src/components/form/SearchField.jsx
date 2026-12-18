import { Search, X } from 'lucide-react';
import { useId } from 'react';
import { controlStyles } from '../ui/styles.js';

/**
 * Search input with a leading icon and a clear button. `label` is required
 * (visually hidden by default: the icon and placeholder carry it visually).
 * Put it inside a <form role="search"> when submitting applies the search.
 */
export default function SearchField({
  label,
  value,
  onChange,
  onClear,
  showLabel = false,
  className = '',
  ...props
}) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className={showLabel ? 'mb-1.5 block type-label text-ink' : 'sr-only'}>
        {label}
      </label>
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
        />
        <input
          id={id}
          type="search"
          value={value}
          onChange={onChange}
          className={`block min-h-10 w-full pr-10 pl-9 ${controlStyles} [&::-webkit-search-cancel-button]:hidden [[data-portal=vendor]_&]:max-sm:min-h-11 [[data-portal=vendor]_&]:max-sm:pr-12`}
          {...props}
        />
        {value && onClear && (
          <button
            type="button"
            onClick={onClear}
            aria-label={`Clear ${label.toLowerCase()}`}
            className="absolute top-1/2 right-1 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-sm text-muted hover:bg-hover hover:text-ink [[data-portal=vendor]_&]:max-sm:right-0 [[data-portal=vendor]_&]:max-sm:size-11"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}
