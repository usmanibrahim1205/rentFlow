import { iconButtonClass } from './styles.js';

/**
 * Icon-only button. `label` is required: it becomes the accessible name and
 * the native tooltip, because an icon alone is never a sufficient label.
 * 40px square by default (32px with size="sm" for dense tables).
 */
export default function IconButton({
  icon: Icon,
  label,
  size = 'md',
  type = 'button',
  className = '',
  ...props
}) {
  if (!label && import.meta.env.DEV) console.error('IconButton requires a label');
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`${iconButtonClass(size)} ${className}`}
      {...props}
    >
      <Icon aria-hidden="true" strokeWidth={1.75} />
    </button>
  );
}
