import { useId, useRef } from 'react';
import Link from './Link.jsx';
import { linkTo, navLinkProps } from '../../lib/routing.js';

const tabClass = (active) =>
  [
    'inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium whitespace-nowrap',
    'transition-colors duration-(--duration-fast)',
    active
      ? 'border-primary bg-primary text-on-primary'
      : 'border-line-strong text-ink-soft hover:border-ink-soft hover:text-ink',
  ].join(' ');

function Count({ value, active }) {
  if (value === undefined || value === null) return null;
  return (
    <span
      className={`min-w-5 rounded-full px-1.5 text-xs leading-5 tabular-nums ${
        active ? 'bg-white/20' : 'bg-sunken text-ink-soft'
      }`}
    >
      {value}
    </span>
  );
}

/**
 * In-page tabs (WAI-ARIA tabs pattern) for views of the same data.
 * Controlled: `value` + `onChange(id)`. Arrow keys / Home / End move between
 * tabs (automatic activation); only the selected tab is in the tab order.
 * Render the content with <TabPanel> using the same `idBase`. Only the
 * selected tab carries `aria-controls`: inactive panels may be unmounted, and
 * a reference to a missing id is invalid.
 *
 * `items`: [{ id, label, count? }]
 */
export function Tabs({ items, value, onChange, label, idBase, className = '' }) {
  const generated = useId();
  const base = idBase ?? generated;
  const refs = useRef({});

  function onKeyDown(event, index) {
    const last = items.length - 1;
    const next = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = items[next];
    onChange(target.id);
    refs.current[target.id]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      className={`scrollbar-subtle flex gap-2 overflow-x-auto overflow-y-hidden [[data-portal=vendor]_&]:max-md:flex-wrap ${className}`}
    >
      {items.map((item, index) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            ref={(node) => {
              refs.current[item.id] = node;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${item.id}`}
            aria-selected={selected}
            aria-controls={selected ? `${base}-panel-${item.id}` : undefined}
            tabIndex={selected ? 0 : -1}
            className={`${tabClass(selected)} [[data-portal=vendor]_&]:max-md:min-h-11`}
            onClick={() => onChange(item.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {item.label}
            <Count value={item.count} active={selected} />
          </button>
        );
      })}
    </div>
  );
}

/**
 * The panel for one tab of <Tabs> (same `idBase`). `hidden` keeps an inactive
 * panel mounted but out of view, so unsaved form input survives a tab switch.
 */
export function TabPanel({ idBase, id, children, hidden = false, className = '' }) {
  return (
    <div
      role="tabpanel"
      id={`${idBase}-panel-${id}`}
      aria-labelledby={`${idBase}-tab-${id}`}
      hidden={hidden}
      tabIndex={0}
      className={`focus-visible:outline-offset-4 ${className}`}
    >
      {children}
    </div>
  );
}

/**
 * Section navigation that LOOKS like tabs but changes the URL (account area,
 * automation sections). These are links, so they use aria-current="page",
 * not the tabs role. `items`: [{ to, label, end?, count? }]
 */
export function TabLinks({ items, label, className = '' }) {
  return (
    <nav
      aria-label={label}
      className={`scrollbar-subtle flex gap-2 overflow-x-auto overflow-y-hidden ${className}`}
    >
      {items.map((item) => (
        <Link
          key={item.to}
          {...linkTo(item.to)}
          {...navLinkProps(({ isActive }) => tabClass(isActive), { end: item.end })}
        >
          {item.label}
          <Count value={item.count} />
        </Link>
      ))}
    </nav>
  );
}
