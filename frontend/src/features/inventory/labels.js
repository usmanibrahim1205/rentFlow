/** Physical custody (`unit.physicalState`) — separate from operational status and from date-specific availability. */
export const CUSTODY_LABELS = {
  in_stock: 'On the shelf',
  checked_out: 'With a customer',
  awaiting_inspection: 'Returned — awaiting inspection',
};

/**
 * Operational status as the inventory screens word it. The API's `available`
 * means "in service" (rentable in principle) — never free for particular dates,
 * which is decided per booking.
 */
export const UNIT_SERVICE_LABELS = {
  available: 'In service',
  maintenance: 'In maintenance',
  retired: 'Retired',
};
