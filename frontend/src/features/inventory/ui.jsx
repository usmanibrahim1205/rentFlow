import { ImageOff, LayoutGrid, List } from 'lucide-react';
import { assetUrl } from '../../lib/config.js';

// Phase R5: the page header and notice now live in components/ui so every vendor
// module shares them; re-exported here for the inventory pages.
export { default as WorkspaceHeader } from '../../components/ui/WorkspaceHeader.jsx';
export { default as Notice } from '../../components/ui/Notice.jsx';

/**
 * The equipment's own photo in a fixed-ratio frame, or a neutral placeholder.
 * Never a stand-in product image. `alt` is empty when the name is next to it.
 */
export function EquipmentImage({ image, alt = '', className = '', iconClassName = 'size-6' }) {
  return (
    <div className={`relative overflow-hidden bg-sunken ${className}`}>
      {image ? (
        <img
          src={assetUrl(image.url)}
          alt={alt}
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
        />
      ) : (
        <span
          role={alt ? 'img' : undefined}
          aria-label={alt ? `${alt} (no photo yet)` : undefined}
          aria-hidden={alt ? undefined : 'true'}
          className="flex size-full items-center justify-center text-slate"
        >
          <ImageOff aria-hidden="true" strokeWidth={1.5} className={iconClassName} />
        </span>
      )}
    </div>
  );
}

/**
 * Grid / List switch (two toggle buttons, aria-pressed). Both views render the
 * same data, filters, sort and page; only the presentation changes.
 */
export function ViewToggle({ value, onChange }) {
  const options = [
    { value: 'grid', label: 'Grid', icon: LayoutGrid },
    { value: 'list', label: 'List', icon: List },
  ];
  return (
    <div
      role="group"
      aria-label="View"
      className="inline-flex rounded-md border border-line-strong bg-surface p-0.5"
    >
      {options.map(({ value: v, label, icon: Icon }) => {
        const active = v === value;
        return (
          <button
            key={v}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(v)}
            className={`inline-flex min-h-8 items-center gap-1.5 rounded-[6px] px-2.5 text-sm font-medium transition-colors duration-(--duration-fast) [&_svg]:size-4 ${
              active ? 'bg-primary text-on-primary' : 'text-ink-soft hover:bg-hover hover:text-ink'
            }`}
          >
            <Icon aria-hidden="true" strokeWidth={1.75} />
            {label}
          </button>
        );
      })}
    </div>
  );
}

const KV_TONES = {
  info: { row: 'bg-info-soft/50', icon: 'text-info-ink' },
  lime: { row: 'bg-brand-soft/60', icon: 'text-carbon' },
  success: { row: 'bg-success-soft/50', icon: 'text-success-ink' },
  warning: { row: 'bg-warning-soft/55', icon: 'text-warning-ink' },
};

/**
 * Key–value list (specifications, pricing facts, record facts): label left,
 * value right. Per item, `icon` (Lucide, decorative) marks what kind of fact it
 * is, and `tone` tints the row when the fact needs to stand apart (the
 * refundable deposit, a cost); the label always carries the meaning.
 */
export function KeyValueList({ items, className = '' }) {
  return (
    <dl className={`divide-y divide-line text-sm ${className}`}>
      {items.map(({ key, label, value, note, icon: Icon, tone }) => {
        const t = KV_TONES[tone];
        return (
          <div
            key={key ?? label}
            className={`grid gap-1 py-2.5 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)] sm:gap-4 ${
              t ? `my-1 rounded-md border-none px-2.5 ${t.row}` : ''
            }`}
          >
            <dt className={`text-ink-soft ${Icon ? 'flex items-start gap-2' : ''}`}>
              {Icon && (
                <Icon
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className={`mt-0.5 size-4 shrink-0 ${t ? t.icon : 'text-muted'}`}
                />
              )}
              <span className="min-w-0">
                {label}
                {note && <span className="block text-xs text-muted">{note}</span>}
              </span>
            </dt>
            <dd className="min-w-0 font-medium wrap-anywhere text-ink sm:text-right">{value}</dd>
          </div>
        );
      })}
    </dl>
  );
}
