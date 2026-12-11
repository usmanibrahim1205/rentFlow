import { LoaderCircle } from 'lucide-react';
import { buttonClass } from './styles.js';

/**
 * The one button component. Variants: primary (carbon; vendor Deep Forest), accent
 * (brand: lime; vendor Deep Forest — one per
 * view), secondary, danger, ghost, link. Sizes: sm (32px), md (40px), lg (48px).
 * `loading` keeps the label (so the width does not jump), disables the button
 * and sets aria-busy; `loadingLabel` optionally replaces the text.
 */
export default function Button({
  variant = 'primary',
  size = 'md',
  type = 'button',
  loading = false,
  loadingLabel,
  icon: Icon,
  iconEnd: IconEnd,
  className = '',
  disabled,
  children,
  ...props
}) {
  return (
    <button
      type={type}
      className={`${buttonClass(variant, size)} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? (
        <LoaderCircle aria-hidden="true" className="animate-spin" />
      ) : (
        Icon && <Icon aria-hidden="true" />
      )}
      {loading && loadingLabel ? loadingLabel : children}
      {IconEnd && !loading && <IconEnd aria-hidden="true" />}
    </button>
  );
}
