import { ChevronDown, Heart, SlidersHorizontal } from 'lucide-react';
import { useEffect, useEffectEvent, useRef } from 'react';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';

const selectClass =
  'min-h-10 w-full rounded-lg border border-linen bg-porcelain px-3 text-sm text-ink';

export function FilterGroup({ label, note, startOpen, children }) {
  return (
    <details open={startOpen} className="group border-t border-linen pt-3 pb-3.5">
      <summary className="flex min-h-7 cursor-pointer list-none items-center justify-between gap-2 rounded-xs text-sm font-extrabold text-forest [&::-webkit-details-marker]:hidden">
        <span>
          {label}
          {note && <span className="ml-1 font-medium text-ink-soft">{note}</span>}
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
      </summary>
      <div className="mt-1.5">{children}</div>
    </details>
  );
}

function Count({ value }) {
  return value === undefined ? null : <span className="text-muted tabular-nums"> ({value})</span>;
}

function FilterCheckbox({ label, count, checked, onChange }) {
  return (
    <label className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-xs text-sm leading-tight text-ink max-lg:min-h-10">
      <input
        type="checkbox"
        className="size-[1.125rem] shrink-0 accent-forest"
        checked={checked}
        onChange={onChange}
      />
      <span>
        {label}
        <Count value={count} />
      </span>
    </label>
  );
}

function PriceInput({ label, value, min, max, onCommit }) {
  return (
    <label className="flex min-w-0 items-center gap-1 rounded-lg border border-linen bg-porcelain px-2.5 text-sm font-medium focus-within:border-forest">
      <span aria-hidden="true">Rs.</span>
      <input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        defaultValue={value}
        className="min-h-10 w-full min-w-0 bg-transparent tabular-nums [appearance:textfield] focus:outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        onBlur={(event) => {
          const input = event.currentTarget;
          const amount = Number.isNaN(input.valueAsNumber) ? value : input.valueAsNumber;
          const next = Math.min(max, Math.max(min, Math.round(amount)));
          input.value = next;
          onCommit(next);
        }}
      />
    </label>
  );
}

export function PriceRange({ facets, query, update }) {
  const sliderRef = useRef(null);
  const { minPrice: floor, maxPrice: ceiling } = facets;
  const min = Math.max(floor, Math.min(ceiling, Number(query.minPrice) || floor));
  const max = Math.max(min, Math.min(ceiling, Number(query.maxPrice) || ceiling));
  const setMin = (value) => {
    if (value !== min) update({ minPrice: value === floor ? '' : String(value) });
  };
  const setMax = (value, options) => {
    if (value !== max) update({ maxPrice: value === ceiling ? '' : String(value) }, options);
  };
  const commitSlider = useEffectEvent((value) => setMax(value, { replace: true }));

  useEffect(() => {
    const slider = sliderRef.current;
    // Native change commits a drag once, when the user releases the thumb.
    const onChange = () => commitSlider(slider.valueAsNumber);
    slider.addEventListener('change', onChange);
    return () => slider.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    sliderRef.current.value = String(max);
  }, [max]);

  return (
    <>
      <input
        ref={sliderRef}
        aria-label="Maximum rental price slider"
        type="range"
        min={min}
        max={ceiling}
        defaultValue={max}
        disabled={min === ceiling}
        className="my-2 block h-7 w-full accent-forest"
      />
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 text-muted">
        <PriceInput
          key={`min-${min}`}
          label="Minimum rental price"
          value={min}
          min={floor}
          max={max}
          onCommit={setMin}
        />
        <span aria-hidden="true">–</span>
        <PriceInput
          key={`max-${max}`}
          label="Maximum rental price"
          value={max}
          min={min}
          max={ceiling}
          onCommit={setMax}
        />
      </div>
    </>
  );
}

export function FilterHeading({ clearAll }) {
  return (
    <div className="mb-3 flex min-h-9 items-center justify-between gap-2">
      <h2 className="flex items-center gap-2.5 font-manrope text-lg font-extrabold text-forest max-lg:sr-only">
        <SlidersHorizontal aria-hidden="true" className="size-5" />
        Filters
      </h2>
      <button
        type="button"
        className="ml-auto rounded-xs py-2 text-sm font-bold text-forest hover:underline"
        onClick={clearAll}
      >
        Clear all
      </button>
    </div>
  );
}

export function StickyFilters({ children }) {
  const panelRef = useRef(null);
  useEffect(() => {
    const panel = panelRef.current;
    function measure() {
      panel.style.setProperty('--filter-panel-height', `${panel.offsetHeight}px`);
    }
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // A tall panel moves with the page until its bottom can stick in view.
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  return (
    <aside
      ref={panelRef}
      aria-label="Filters"
      className="hidden self-start rounded-[1.25rem] border border-linen bg-sf-sidebar p-4 shadow-card lg:sticky lg:top-[min(calc(var(--sf-header-h)+1rem),calc(100dvh-var(--filter-panel-height,0px)-1rem))] lg:block xl:px-6 xl:py-4.5"
    >
      {children}
    </aside>
  );
}

export function FilterPanel({
  categories,
  facets,
  query,
  hrefFor,
  update,
  clearAll,
  savedCount,
  onNavigate,
}) {
  const selection = query.category.split(',').filter(Boolean);
  return (
    <>
      <FilterHeading clearAll={clearAll} />
      {!query.saved && (
        <>
          <FilterGroup label="Category" startOpen>
            {categories.map(({ slug, name, equipmentCount }) => (
              <FilterCheckbox
                key={slug}
                label={name}
                count={equipmentCount}
                checked={selection.includes(slug)}
                onChange={(event) => {
                  const next = event.target.checked
                    ? [...selection, slug]
                    : selection.filter((value) => value !== slug);
                  update({ category: next.join(',') });
                }}
              />
            ))}
          </FilterGroup>
          <FilterGroup label="Rental Price" note="(per day)" startOpen>
            {facets?.minPrice != null && (
              <PriceRange facets={facets} query={query} update={update} />
            )}
          </FilterGroup>
          <FilterGroup label="Availability" startOpen>
            <FilterCheckbox
              label="Available now"
              count={facets?.availableCount}
              checked={query.stock === 'available'}
              onChange={(event) => update({ stock: event.target.checked ? 'available' : '' })}
            />
          </FilterGroup>
          <FilterGroup label="Brand" startOpen={Boolean(query.brand)}>
            <select
              aria-label="Brand"
              className={selectClass}
              value={query.brand}
              onChange={(event) => update({ brand: event.target.value })}
            >
              <option value="">All brands</option>
              {facets?.brands.map(({ name, count }) => (
                <option key={name} value={name}>
                  {name} ({count})
                </option>
              ))}
            </select>
          </FilterGroup>
        </>
      )}
      <div className="border-t border-linen pt-2">
        <Link
          {...linkTo(
            hrefFor({
              saved: '1',
              category: '',
              search: '',
              stock: '',
              brand: '',
              minPrice: '',
              maxPrice: '',
            }),
          )}
          aria-current={query.saved ? 'page' : undefined}
          className="flex min-h-9 items-center gap-2.5 rounded-xs text-sm font-semibold text-forest hover:underline"
          onClick={onNavigate}
        >
          <Heart aria-hidden="true" strokeWidth={1.7} className="size-4" />
          <span>Saved{savedCount > 0 && <Count value={savedCount} />}</span>
        </Link>
      </div>
    </>
  );
}
