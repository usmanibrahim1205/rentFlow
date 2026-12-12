// Shared class names for interactive elements (Phase 9A design tokens).
// `buttonClass(variant, size)` is the one definition of every button look: <Button>
// and links styled as buttons both use it (the pre-9A `buttonStyles` map was
// removed in Phase 9F).

const base =
  'inline-flex items-center justify-center gap-2 rounded-full font-medium whitespace-nowrap select-none ' +
  'transition-colors duration-(--duration-fast) ease-standard ' +
  'disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-wait ' +
  '[&_svg]:size-4 [&_svg]:shrink-0';

// Heights: md = 40px (default), sm = 32px (dense vendor rows), lg = 48px (customer CTAs).
const SIZES = {
  sm: 'min-h-8 px-2.5 text-xs',
  md: 'min-h-10 px-4 text-sm',
  lg: 'min-h-12 px-6 text-[0.9375rem]',
};

const VARIANTS = {
  // Primary: the default call to action (storefront carbon, vendor Deep Forest).
  primary: 'bg-primary text-on-primary hover:bg-primary-hover',
  // Brand accent — at most one per view (storefront lime/carbon 14:1, vendor forest/ivory 11.5:1).
  accent: 'bg-brand text-on-brand hover:bg-brand-hover',
  secondary: 'border border-line-strong bg-surface text-ink hover:border-ink hover:bg-hover',
  danger: 'border border-danger/60 bg-surface text-danger-ink hover:bg-danger hover:text-white',
  ghost: 'text-ink-soft hover:bg-hover hover:text-ink',
  link: 'px-0! min-h-0! text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink',
};

/** Class string for a button look: `buttonClass('secondary', 'sm')`. */
export function buttonClass(variant = 'primary', size = 'md') {
  return `${base} ${SIZES[size] ?? SIZES.md} ${VARIANTS[variant] ?? VARIANTS.primary}`;
}

/** Circular icon-only button (always paired with an accessible label). */
export const iconButtonClass = (size = 'md') =>
  `${base} ${size === 'sm' ? 'size-8' : 'size-10'} text-ink-soft hover:bg-hover hover:text-ink [&_svg]:size-[1.125rem]`;

const control =
  'rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-ink ' +
  'placeholder:text-muted transition-colors duration-(--duration-fast) ' +
  'hover:border-ink-soft focus:border-ink focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-solid ' +
  'disabled:cursor-not-allowed disabled:bg-sunken disabled:text-muted ' +
  'aria-invalid:border-danger aria-invalid:focus-visible:outline-danger';

/** Base control look (inputs, selects, textareas). */
export const controlStyles = control;

/** Full-width text input. */
export const inputStyles = `block w-full min-h-10 ${control}`;

/** Content-width select for filter bars (grows to full width on phones). */
export const filterSelectStyles = `w-full min-h-10 sm:w-auto ${control}`;
