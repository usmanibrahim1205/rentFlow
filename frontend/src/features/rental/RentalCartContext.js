import { createContext, useContext } from 'react';

export const RentalCartContext = createContext(null);

/**
 * The customer's rental selection: one common period plus equipment and
 * package quantities. It only holds choices — prices and availability always
 * come from the API.
 */
export function useRentalCart() {
  const value = useContext(RentalCartContext);
  if (!value) throw new Error('useRentalCart must be used inside <RentalCartProvider>');
  return value;
}

/** API selection payload for a cart and ISO period. */
export function toSelection(cart, { startAt, endAt }) {
  return {
    startAt,
    endAt,
    items: cart.items.map(({ slug, quantity }) => ({ equipment: slug, quantity })),
    packages: cart.packages.map(({ slug, quantity }) => ({ package: slug, quantity })),
  };
}
