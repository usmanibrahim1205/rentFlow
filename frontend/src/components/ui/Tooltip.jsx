import { cloneElement, useId, useState } from 'react';

/**
 * Short supplementary hint shown on hover AND keyboard focus, dismissed with
 * Escape; linked to its trigger with aria-describedby. Never put essential
 * information or interactive content in a tooltip — phones have no hover.
 * `children` must be a single focusable element.
 */
export default function Tooltip({ content, children, side = 'top' }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const show = () => setOpen(true);
  const hide = () => setOpen(false);

  const trigger = cloneElement(children, {
    'aria-describedby': [children.props['aria-describedby'], id].filter(Boolean).join(' '),
    onMouseEnter: show,
    onMouseLeave: hide,
    onFocus: show,
    onBlur: hide,
    onKeyDown: (event) => {
      if (event.key === 'Escape') hide();
      children.props.onKeyDown?.(event);
    },
  });

  return (
    <span className="relative inline-flex">
      {trigger}
      <span
        id={id}
        role="tooltip"
        hidden={!open}
        className={`pointer-events-none absolute left-1/2 z-40 w-max max-w-64 -translate-x-1/2 rounded-sm bg-carbon px-2 py-1 text-xs text-on-inverse ${
          side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
        }`}
      >
        {content}
      </span>
    </span>
  );
}
