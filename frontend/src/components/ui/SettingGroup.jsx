import IconTile from './IconTile.jsx';

/**
 * One group of settings (Phase R5): what it controls on the left — icon, title
 * and a one-line explanation in the fieldset's legend — and its fields on the
 * right. Stacks below `md`. Use inside a Card; consecutive groups are separated
 * by hairlines. The legend is floated so it takes part in the grid while still
 * naming the fieldset for assistive technology.
 */
export default function SettingGroup({ icon, legend, description, children, className = '' }) {
  return (
    <fieldset
      className={`grid gap-4 border-t border-line px-4 py-5 first-of-type:border-t-0 sm:px-5 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] md:gap-8 ${className}`}
    >
      <legend className="float-left flex w-full items-start gap-3 md:w-auto">
        {icon && <IconTile icon={icon} size="sm" />}
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-ink">{legend}</span>
          {description && (
            <span className="mt-0.5 block text-[0.8125rem] leading-5 font-normal text-muted">
              {description}
            </span>
          )}
        </span>
      </legend>
      <div className="min-w-0 space-y-4 md:max-w-md">{children}</div>
    </fieldset>
  );
}
