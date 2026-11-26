import { useCallback, useEffect, useMemo, useState } from 'react';
import { RentalCartContext } from './RentalCartContext.js';

const STORAGE_KEY = 'rentflow.rental';
const EMPTY = { period: { start: '', end: '' }, items: [], packages: [] };
const MAX_QUANTITY = 50;

// Kept in sessionStorage so the selection survives the sign-in redirect and
// page reloads in this tab. It holds no prices or personal data.
function load() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
    if (saved && Array.isArray(saved.items) && Array.isArray(saved.packages) && saved.period) {
      return saved;
    }
  } catch {
    // Storage unavailable or corrupt: start empty.
  }
  return EMPTY;
}

const clamp = (n) => Math.max(1, Math.min(MAX_QUANTITY, Math.trunc(Number(n)) || 1));

function upsert(list, entry, quantity) {
  const existing = list.find((x) => x.slug === entry.slug);
  if (existing) {
    return list.map((x) =>
      x.slug === entry.slug ? { ...x, quantity: clamp(x.quantity + quantity) } : x,
    );
  }
  // `image` is presentation only (a photo path for the cart row); prices and
  // availability always come from the API.
  return [
    ...list,
    {
      slug: entry.slug,
      name: entry.name,
      ...(entry.image && { image: entry.image }),
      quantity: clamp(quantity),
    },
  ];
}

export default function RentalCartProvider({ children }) {
  const [cart, setCart] = useState(load);

  useEffect(() => {
    try {
      const untouched =
        !cart.items.length && !cart.packages.length && !cart.period.start && !cart.period.end;
      // Store nothing until the visitor actually selects something.
      if (untouched) sessionStorage.removeItem(STORAGE_KEY);
      else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // Ignore: the cart still works for this page view.
    }
  }, [cart]);

  const setPeriod = useCallback(
    (period) => setCart((c) => ({ ...c, period: { ...c.period, ...period } })),
    [],
  );
  const addItem = useCallback(
    (equipment, quantity = 1) =>
      setCart((c) => ({ ...c, items: upsert(c.items, equipment, quantity) })),
    [],
  );
  const addPackage = useCallback(
    (pkg, quantity = 1) => setCart((c) => ({ ...c, packages: upsert(c.packages, pkg, quantity) })),
    [],
  );
  const setQuantity = useCallback(
    (kind, slug, quantity) =>
      setCart((c) => ({
        ...c,
        [kind]: c[kind].map((x) => (x.slug === slug ? { ...x, quantity: clamp(quantity) } : x)),
      })),
    [],
  );
  const remove = useCallback(
    (kind, slug) => setCart((c) => ({ ...c, [kind]: c[kind].filter((x) => x.slug !== slug) })),
    [],
  );
  const clear = useCallback(() => setCart((c) => ({ ...EMPTY, period: c.period })), []);
  // Replaces the whole selection (e.g. restoring a waitlist request).
  const restore = useCallback(
    ({ period, items = [], packages = [] }) =>
      setCart({
        period: { start: period.start, end: period.end },
        items: items.map((x) => ({ slug: x.slug, name: x.name, quantity: clamp(x.quantity) })),
        packages: packages.map((x) => ({
          slug: x.slug,
          name: x.name,
          quantity: clamp(x.quantity),
        })),
      }),
    [],
  );

  const value = useMemo(
    () => ({
      ...cart,
      count:
        cart.items.reduce((sum, x) => sum + x.quantity, 0) +
        cart.packages.reduce((sum, x) => sum + x.quantity, 0),
      isEmpty: cart.items.length + cart.packages.length === 0,
      setPeriod,
      addItem,
      addPackage,
      setQuantity,
      remove,
      clear,
      restore,
    }),
    [cart, setPeriod, addItem, addPackage, setQuantity, remove, clear, restore],
  );

  return <RentalCartContext.Provider value={value}>{children}</RentalCartContext.Provider>;
}
