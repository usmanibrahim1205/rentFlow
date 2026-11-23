// Shared class names for interactive elements, so buttons and links look the
// same everywhere without a component for every variant.

const base =
  'inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap ' +
  'disabled:cursor-not-allowed disabled:opacity-60';

export const buttonStyles = {
  primary: `${base} bg-ink px-4 py-2 text-paper hover:bg-ink-soft`,
  secondary: `${base} border border-line bg-surface px-4 py-2 text-ink hover:border-ink`,
  danger: `${base} border border-danger/40 bg-surface px-4 py-2 text-danger hover:bg-danger hover:text-paper`,
  ghost: `${base} px-2 py-1 text-ink-soft underline-offset-4 hover:text-ink hover:underline`,
  small: `${base} border border-line bg-surface px-2.5 py-1 text-xs text-ink hover:border-ink`,
};

const control =
  'rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink ' +
  'placeholder:text-muted focus:border-ink focus:outline-none';

/** Full-width text input. */
export const inputStyles = `block w-full ${control}`;

/** Content-width select for filter bars (grows to full width on phones). */
export const filterSelectStyles = `w-full sm:w-auto ${control}`;
