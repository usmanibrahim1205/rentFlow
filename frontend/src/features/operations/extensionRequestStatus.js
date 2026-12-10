/**
 * Batch B extension request states, worded for each side. A request never
 * changes the rental by itself: only an approved request (or accepted revised
 * terms) moves the return time.
 */
export const EXTENSION_REQUEST_STATUS = {
  pending: {
    customer: 'Waiting for the rental team',
    vendor: 'Awaiting decision',
    tone: 'warning',
  },
  awaiting_customer: {
    customer: 'New terms — your answer needed',
    vendor: 'New terms sent to customer',
    tone: 'info',
  },
  approved: { customer: 'Approved', vendor: 'Approved', tone: 'success' },
  rejected: { customer: 'Not approved', vendor: 'Rejected', tone: 'danger' },
  withdrawn: { customer: 'Withdrawn', vendor: 'Withdrawn by customer', tone: 'neutral' },
  expired: { customer: 'Closed', vendor: 'Closed (no longer possible)', tone: 'neutral' },
};

export const OPEN_REQUEST = new Set(['pending', 'awaiting_customer']);

export const requestStatusLabel = (status, audience) =>
  EXTENSION_REQUEST_STATUS[status]?.[audience] ?? status;
export const requestStatusTone = (status) => EXTENSION_REQUEST_STATUS[status]?.tone ?? 'neutral';
