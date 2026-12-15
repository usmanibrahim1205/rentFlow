import { createContext, useContext } from 'react';

export const VendorFloSelection = createContext(null);

export function useVendorFloSelection() {
  return useContext(VendorFloSelection);
}
