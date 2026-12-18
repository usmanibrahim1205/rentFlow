import { useEffect, useId, useRef, useState } from 'react';
import Link from './Link.jsx';
import { linkTo } from '../../lib/routing.js';
import { buttonClass } from './styles.js';

/**
 * Menu button (WAI-ARIA menu pattern) for secondary actions: account menu,
 * row overflow actions. Enter/Space/ArrowDown open it and focus the first
 * item; arrows, Home and End move; Escape or Tab closes it and returns focus
 * to the button; a click outside closes it.
 *
 * `trigger`: the button content (text and/or icon); `label` names the menu,
 * and is the button's accessible name when `iconOnly` is set.
 * `triggerClassName`: button look (default: secondary button, small).
 * `items`: [{ label, onSelect?, to?, icon?, badge?, active?, tone?: 'danger', disabled? }]
 */
export default function DropdownMenu({
  label,
  trigger,
  items,
  align = 'end',
  iconOnly = false,
  triggerClassName = buttonClass('secondary', 'sm'),
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const itemRefs = useRef([]);
  const menuId = useId();

  useEffect(() => {
    if (!open) return undefined;
    function onPointer(event) {
      if (!menuRef.current?.contains(event.target) && !buttonRef.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [open]);

  useEffect(() => {
    if (open) itemRefs.current.find((node) => node && !node.disabled)?.focus();
  }, [open]);

  function close(returnFocus = true) {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }

  function onButtonKeyDown(event) {
    if (['ArrowDown', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      setOpen(true);
    }
  }

  function onMenuKeyDown(event) {
    const nodes = itemRefs.current.filter((node) => node && !node.disabled);
    const index = nodes.indexOf(document.activeElement);
    const move = {
      ArrowDown: (index + 1) % nodes.length,
      ArrowUp: (index - 1 + nodes.length) % nodes.length,
      Home: 0,
      End: nodes.length - 1,
    }[event.key];
    if (move !== undefined) {
      event.preventDefault();
      nodes[move]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      close(false);
    }
  }

  const buttonProps = {
    type: 'button',
    'aria-haspopup': 'menu',
    'aria-expanded': open,
    'aria-controls': open ? menuId : undefined,
    onClick: () => setOpen((value) => !value),
    onKeyDown: onButtonKeyDown,
  };

  const itemClass = (item) =>
    `flex min-h-10 w-full items-center gap-2.5 px-3 text-left text-sm outline-none focus:bg-hover disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted [[data-portal=vendor]_&]:max-sm:min-h-11 ${
      item.active
        ? 'bg-sf-sidebar font-semibold text-forest'
        : item.tone === 'danger'
          ? 'text-danger-ink'
          : 'text-ink'
    }`;

  return (
    <div className="relative inline-block">
      <button
        ref={buttonRef}
        {...buttonProps}
        aria-label={iconOnly ? label : undefined}
        title={iconOnly ? label : undefined}
        className={triggerClassName}
      >
        {trigger ?? label}
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={`absolute top-full z-30 mt-1 min-w-48 animate-overlay-in rounded-md bg-surface py-1 shadow-overlay [[data-portal=vendor]_&]:max-sm:max-h-[min(19rem,55dvh)] [[data-portal=vendor]_&]:max-sm:overflow-y-auto ${
            align === 'end' ? 'right-0' : 'left-0'
          }`}
        >
          {items.map((item, index) => {
            const Icon = item.icon;
            const content = (
              <>
                {Icon && <Icon aria-hidden="true" />}
                {item.label}
                {item.badge}
              </>
            );
            const common = {
              ref: (node) => {
                itemRefs.current[index] = node;
              },
              role: 'menuitem',
              tabIndex: -1,
              className: itemClass(item),
            };
            return item.to ? (
              <Link
                key={item.label}
                {...linkTo(item.to)}
                {...common}
                aria-current={item.active ? 'page' : undefined}
                onClick={() => close(false)}
              >
                {content}
              </Link>
            ) : (
              <button
                key={item.label}
                type="button"
                disabled={item.disabled}
                {...common}
                onClick={() => {
                  close();
                  item.onSelect?.();
                }}
              >
                {content}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
