import { LayoutGrid, LayoutList } from 'lucide-react';

export default function ViewToggle({ view, onChange }) {
  const button = (active) =>
    `inline-flex h-9 w-8 items-center justify-center sm:w-10 transition-colors [&_svg]:size-4 ${
      active ? 'bg-forest text-ivory' : 'text-muted hover:bg-sf-hover hover:text-ink'
    }`;
  return (
    <div
      role="group"
      aria-label="Layout"
      className="inline-flex shrink-0 items-center overflow-hidden rounded-xl border border-linen bg-sf-canvas"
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
