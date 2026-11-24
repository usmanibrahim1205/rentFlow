import { toLocalInput } from '../src/lib/time.js';

const HOUR = 60 * 60 * 1000;
const base = Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR;

/** Future pickup/return values for datetime-local inputs (Karachi wall time). */
export const PERIOD = {
  start: toLocalInput(new Date(base)),
  end: toLocalInput(new Date(base + 26 * HOUR)),
};

/** Seeds the persisted rental selection before rendering. */
export function seedCart({ period = PERIOD, items = [], packages = [] } = {}) {
  sessionStorage.setItem('rentflow.rental', JSON.stringify({ period, items, packages }));
}

export const CART_ITEM = { slug: 'sony-a7-iv', name: 'Sony A7 IV', quantity: 2 };

const line = (overrides = {}) => ({
  equipment: { slug: 'sony-a7-iv', name: 'Sony A7 IV', brand: 'Sony', model: 'ILCE-7M4' },
  package: null,
  quantity: 2,
  pricing: {
    dailyRate: 5000,
    hourlyRate: 800,
    securityDeposit: 20000,
    billableHours: 26,
    days: 1,
    hours: 2,
    unitCharge: 6600,
    rentalCharge: 13200,
    deposit: 40000,
  },
  available: true,
  ...overrides,
});

export function makeQuote({
  available = true,
  total = 53200,
  version = 'a'.repeat(64),
  ...rest
} = {}) {
  return {
    startAt: '2099-01-01T05:00:00.000Z',
    endAt: '2099-01-02T07:00:00.000Z',
    billableHours: 26,
    lines: [line({ available })],
    availability: [
      {
        equipment: { slug: 'sony-a7-iv', name: 'Sony A7 IV' },
        requestedQuantity: 2,
        availableQuantity: available ? 3 : 1,
        available,
      },
    ],
    pricing: {
      currency: 'PKR',
      billableHours: 26,
      rentalSubtotal: total - 40000,
      depositTotal: 40000,
      totalPayable: total,
    },
    available,
    quoteVersion: version,
    ...rest,
  };
}

export function customerReservation(overrides = {}) {
  return {
    reference: 'RF-ABC234',
    status: 'pending_confirmation',
    startAt: '2099-01-01T05:00:00.000Z',
    endAt: '2099-01-02T07:00:00.000Z',
    holdExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    items: makeQuote().lines,
    packages: [],
    pricing: makeQuote().pricing,
    customerNotes: '',
    statusReason: '',
    statusHistory: [
      {
        from: null,
        to: 'pending_confirmation',
        at: new Date().toISOString(),
        by: 'customer',
        reason: '',
      },
    ],
    canCancel: true,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}
