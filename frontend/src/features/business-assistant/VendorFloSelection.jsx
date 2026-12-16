import { useLocation } from '@tanstack/react-router';
import { useState } from 'react';
import { VendorFloSelection } from './vendorFloSelection.js';

export function VendorFloSelectionProvider({ children }) {
  const { href } = useLocation();
  const [selection, setSelection] = useState(null);
  const [open, setOpen] = useState(false);
  return (
    <VendorFloSelection.Provider
      value={{
        selection: selection?.href === href ? selection : null,
        select: (record) => {
          setSelection({ ...record, href });
          setOpen(true);
        },
        clear: () => setSelection(null),
        open,
        setOpen,
      }}
    >
      {children}
    </VendorFloSelection.Provider>
  );
}
