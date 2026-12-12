// Customer storefront class helpers (Phase C1, Forest Editorial storefront).
// Kept apart from components/ui/styles.js: vendor buttons stay as they are.

/** Storefront content frame: 80rem with editorial gutters. */
export const CONTAINER = 'mx-auto w-full max-w-storefront sf-gutter';

const base =
  'group inline-flex items-center justify-center gap-2.5 rounded-full font-semibold whitespace-nowrap select-none ' +
  'transition-[background-color,color,border-color,box-shadow] duration-300 sf-ease ' +
  '[&_svg]:size-4 [&_svg]:shrink-0';

const SIZES = {
  md: 'min-h-11 px-5 text-sm',
  lg: 'min-h-12 px-6 text-[0.9375rem]',
};

const VARIANTS = {
  // Deep Forest on light surfaces: the storefront's primary action (11.5:1).
  primary: 'bg-forest text-ivory hover:bg-pine',
  // Ivory on dark surfaces (hero, AI band): 14:1 on Dark Pine.
  light: 'bg-ivory text-pine hover:bg-white',
  // Hairline outline on dark surfaces.
  'outline-light': 'border border-ivory/45 text-ivory hover:border-ivory hover:bg-ivory/[0.07]',
  // Hairline outline on light surfaces.
  outline: 'border border-forest/35 text-forest hover:border-forest hover:bg-forest/[0.04]',
};

/** Class string for a storefront button or button-styled link. */
export function sfButton(variant = 'primary', size = 'md') {
  return `${base} ${SIZES[size] ?? SIZES.md} ${VARIANTS[variant] ?? VARIANTS.primary}`;
}
