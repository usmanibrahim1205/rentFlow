import { z } from 'zod';
import { objectId } from '../inventory/inventory.schemas.js';
import { RESERVATION_STATUSES } from './reservation.model.js';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const slug = (label) =>
  z
    .string({ error: `${label} is required` })
    .trim()
    .toLowerCase()
    .max(80)
    .regex(SLUG, `Invalid ${label.toLowerCase()}`);

/** ISO 8601 timestamp with an explicit offset (e.g. 2026-12-01T10:00:00+05:00). */
const timestamp = (label) =>
  z
    .string({ error: `${label} is required` })
    .pipe(z.iso.datetime({ offset: true, error: `${label} must be an ISO date-time with offset` }))
    .transform((value) => new Date(value));

// Control characters other than tab / newline are rejected in free text.
const hasControlChars = (value) =>
  [...value].some((char) => {
    const code = char.charCodeAt(0);
    return (code < 32 && !'\t\n\r'.includes(char)) || code === 127;
  });

const text = (label, max) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be at most ${max} characters`)
    .refine((value) => !hasControlChars(value), {
      message: `${label} contains invalid characters`,
    });

export const selectionShape = {
  startAt: timestamp('Start time'),
  endAt: timestamp('End time'),
  items: z
    .array(
      z.strictObject({
        equipment: slug('Equipment'),
        quantity: z.number().int().min(1, 'Quantity must be at least 1').max(50),
      }),
    )
    .max(30, 'At most 30 items')
    .default([]),
  packages: z
    .array(
      z.strictObject({
        package: slug('Package'),
        quantity: z.number().int().min(1, 'Quantity must be at least 1').max(10),
      }),
    )
    .max(10, 'At most 10 packages')
    .default([]),
};

export function selectionRules(value, ctx) {
  if (value.items.length + value.packages.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['items'], message: 'Select at least one item' });
  }
  const seen = new Set();
  value.items.forEach((item, index) => {
    if (seen.has(item.equipment)) {
      ctx.addIssue({
        code: 'custom',
        path: ['items', index, 'equipment'],
        message: 'Listed twice',
      });
    }
    seen.add(item.equipment);
  });
  const seenPackages = new Set();
  value.packages.forEach((item, index) => {
    if (seenPackages.has(item.package)) {
      ctx.addIssue({
        code: 'custom',
        path: ['packages', index, 'package'],
        message: 'Listed twice',
      });
    }
    seenPackages.add(item.package);
  });
}

export const quoteRequestSchema = z.strictObject(selectionShape).superRefine(selectionRules);

/**
 * Note what is NOT accepted: customer, status, units, prices, totals or hold
 * expiry. The server derives all of those.
 */
export const createReservationSchema = z
  .strictObject({
    ...selectionShape,
    quoteVersion: z.string().regex(/^[a-f0-9]{64}$/, 'Request a quotation first'),
    customerNotes: text('Notes', 1000).default(''),
  })
  .superRefine(selectionRules);

export const idempotencyKeySchema = z
  .string({ error: 'Idempotency-Key header is required' })
  .regex(/^[A-Za-z0-9_-]{16,100}$/, 'Idempotency-Key must be 16–100 letters, digits, - or _');

export const availabilityQuery = z.object({
  startAt: timestamp('Start time'),
  endAt: timestamp('End time'),
  quantity: z.coerce.number().int().min(1).max(50).default(1),
});

export const calendarQuery = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM'),
  // Batch A: how many units (equipment) or complete sets (package) the customer wants.
  quantity: z.coerce.number().int().min(1).max(50).default(1),
});

export const referenceParams = z.object({
  reference: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^RF-[A-Z0-9]{6,10}$/, 'Invalid reference'),
});

export const customerCancelSchema = z.strictObject({ reason: text('Reason', 500).default('') });

export const reasonSchema = z.strictObject({
  reason: text('Reason', 500).pipe(z.string().min(3, 'Give a reason (at least 3 characters)')),
});

export const confirmSchema = z.strictObject({
  note: text('Note', 500).default(''),
  // Small-deposit bookings the shop confirms by hand: the advance it actually received.
  advance: z
    .strictObject({
      amount: z.number().int('Whole rupees only').positive().max(10_000_000),
      method: z.enum(['cash', 'bank_transfer', 'card_terminal', 'mobile_wallet', 'other']),
      reference: text('Reference', 120).default(''),
    })
    .optional(),
});

export const vendorNotesSchema = z.strictObject({ vendorNotes: text('Vendor notes', 2000) });

const param = (schema) => z.preprocess((value) => (value === '' ? undefined : value), schema);
const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, 'Not a valid calendar date');

export const customerListQuery = z.object({
  status: param(z.enum([...RESERVATION_STATUSES, 'all']).default('all')),
  page: param(z.coerce.number().int().min(1).max(10_000).default(1)),
  limit: param(z.coerce.number().int().min(1).max(50).default(10)),
});

export const vendorListQuery = z.object({
  status: param(z.enum([...RESERVATION_STATUSES, 'all', 'open']).default('all')),
  // Phase 5 work queues (see operations/queues.js); combined with the other filters.
  queue: param(
    z
      .enum([
        'preparation',
        'pickup',
        'returns',
        'overdue',
        'inspection',
        'attention',
        'settlement',
      ])
      .optional(),
  ),
  // Phase 6: booking payment stage (approval = bookings the shop confirms itself).
  payment: param(
    z
      .enum(['approval', 'manual_advance', 'awaiting_payment', 'verifying', 'needs_review'])
      .optional(),
  ),
  search: param(z.string().trim().max(100).optional()),
  from: param(dateOnly.optional()),
  to: param(dateOnly.optional()),
  sort: param(z.enum(['start', 'newest']).default('start')),
  page: param(z.coerce.number().int().min(1).max(10_000).default(1)),
  limit: param(z.coerce.number().int().min(1).max(100).default(20)),
});

export const vendorCalendarQuery = z.object({
  from: dateOnly,
  days: param(z.coerce.number().int().min(1).max(62).default(14)),
  equipment: objectId('equipment'),
});
