import { z } from 'zod';
import { objectId } from '../inventory/inventory.schemas.js';
import { CONDITION_GRADES } from '../inventory/unit.model.js';
import { MANUAL_ENTRY_TYPES } from './finance.service.js';
import { PAYMENT_METHODS } from './ledger.model.js';

/**
 * Request bodies for the rental lifecycle. Note what is never accepted:
 * timestamps (checkout / return times are the server clock), unit states,
 * reservation status, late fees, totals or balances, and the acting vendor.
 */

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

const required = (label, max, min = 3) =>
  text(label, max).pipe(z.string().min(min, `${label} is required (at least ${min} characters)`));

const accessoryList = z
  .array(text('Accessory', 80).pipe(z.string().min(1)))
  .max(30, 'At most 30 accessories')
  .default([])
  .transform((list) => [...new Set(list)]);

const amount = (label) =>
  z
    .number({ error: `${label} must be a number` })
    .int(`${label} must be whole rupees`)
    .min(1, `${label} must be at least Rs 1`)
    .max(100_000_000, `${label} is too large`);

const timestamp = (label) =>
  z
    .string({ error: `${label} is required` })
    .pipe(z.iso.datetime({ offset: true, error: `${label} must be an ISO date-time with offset` }))
    .transform((value) => new Date(value));

export const unitParams = z.object({ id: objectId('reservation'), unitId: objectId('unit') });
export const inspectionParams = z.object({
  id: objectId('reservation'),
  inspectionId: objectId('inspection'),
});

/** Batch AI-3: bulk preparation ("Mark all as prepared"). */
export const prepareAllSchema = z.strictObject({ notes: text('Notes', 1000).default('') });

export const prepareUnitSchema = z.strictObject({
  notes: text('Notes', 1000).default(''),
  accessoriesVerified: accessoryList,
});

const moneyIn = (label) =>
  z.strictObject({
    amount: amount(label),
    method: z.enum(PAYMENT_METHODS, { error: 'Choose a payment method' }),
    reference: text('Reference', 100).default(''),
  });

/**
 * Batch B: optional proof that the customer is present (QR payload or manual code).
 * Consumed in the same transaction as the checkout / return it confirms.
 */
export const handoverProofSchema = z
  .strictObject({
    token: z.string().trim().max(200).optional(),
    code: z.string().trim().max(20).optional(),
  })
  .refine((v) => Boolean(v.token) !== Boolean(v.code), {
    message: 'Give either the scanned QR code or the manual code',
  });

/**
 * Checkout (Phase 4, streamlined). `units` lists only what differs from the prepared
 * record (condition from the unit, accessories verified at preparation); omitted units
 * are handed over exactly as prepared. Listing every unit (the previous form) still works.
 * The customer's acknowledgement is either their own digital confirmation of the current
 * handover snapshot or `customerAcknowledged: true` recorded in person by staff.
 */
export const checkoutSchema = z.strictObject({
  units: z
    .array(
      z.strictObject({
        unit: objectId('unit'),
        conditionGrade: z.enum(CONDITION_GRADES, { error: 'Choose the condition' }),
        conditionNotes: text('Condition notes', 1000).default(''),
        accessories: accessoryList,
      }),
    )
    .max(100)
    .default([]),
  customerAcknowledged: z.boolean().default(false),
  notes: text('Notes', 1000).default(''),
  payment: moneyIn('Payment').optional(),
  deposit: moneyIn('Deposit').optional(),
  handover: handoverProofSchema.optional(),
  // Authorised, audited exception to a configured handover payment requirement.
  exception: z.strictObject({ reason: required('Exception reason', 500, 10) }).optional(),
});

/**
 * Return (Phase 6, streamlined). Omitting `returnedAccessories` means "everything that was
 * handed over came back" (one confirmation instead of re-typing the list); an explicit
 * list records what actually came back and the server derives what is missing.
 * `allOutstanding: true` returns every unit still out, unchanged.
 */
export const returnSchema = z
  .strictObject({
    units: z
      .array(
        z.strictObject({
          unit: objectId('unit'),
          returnedAccessories: z
            .array(text('Accessory', 80).pipe(z.string().min(1)))
            .max(30, 'At most 30 accessories')
            .transform((list) => [...new Set(list)])
            .optional(),
          customerReportedIssues: text('Reported issues', 1000).default(''),
          notes: text('Notes', 1000).default(''),
        }),
      )
      .max(100)
      .default([]),
    allOutstanding: z.boolean().default(false),
    handover: handoverProofSchema.optional(),
  })
  .refine((v) => v.allOutstanding || v.units.length > 0, {
    path: ['units'],
    message: 'Select at least one unit',
  });

/** Phase 6: staff confirm several returned units passed, unchanged, in one action. */
export const bulkInspectionSchema = z.strictObject({
  units: z.array(objectId('unit')).max(100).optional(),
  // Staff confirm each point physically; AI never does.
  confirmCondition: z.literal(true, { error: 'Confirm the physical condition was checked' }),
  confirmFunctional: z.literal(true, { error: 'Confirm the equipment was tested and works' }),
  confirmSafe: z.literal(true, { error: 'Confirm the equipment is safe to rent again' }),
  notes: text('Notes', 1000).default(''),
});

/** Phase 1: staff-authorised loss / theft / non-return declaration with evidence. */
export const lossDeclarationSchema = z.strictObject({
  kind: z.enum(['lost', 'stolen', 'not_returned'], { error: 'Choose what happened' }),
  summary: required('What happened', 2000, 20),
  contactAttempts: text('Customer contact attempts', 2000).default(''),
  policeReportReference: text('Police report reference', 120).default(''),
  customerStatement: text('Customer statement', 2000).default(''),
  chargeLateFee: z.boolean().default(true),
  charge: z.strictObject({ amount: amount('Replacement charge'), reason: required('Reason', 1000, 5) }).optional(),
  confirmAuthorization: z.literal(true, {
    error: 'Confirm that you are authorised to declare this loss',
  }),
});

export const lossRecoverySchema = z.strictObject({
  note: text('Note', 1000).default(''),
  returnedAccessories: accessoryList,
});

export const inspectionSchema = z
  .strictObject({
    result: z.enum(['pass', 'fail'], { error: 'Choose pass or fail' }),
    conditionGrade: z.enum(CONDITION_GRADES, { error: 'Choose the condition' }),
    checklist: z
      .array(
        z.strictObject({
          item: text('Checklist item', 120).pipe(z.string().min(1)),
          passed: z.boolean(),
          note: text('Note', 300).default(''),
        }),
      )
      .max(30)
      .default([]),
    damageDescription: text('Damage description', 2000).default(''),
    faultDescription: text('Fault description', 2000).default(''),
    notes: text('Internal notes', 2000).default(''),
    recommendedAction: z
      .enum(['none', 'clean', 'repair', 'replace_part', 'retire'])
      .default('none'),
    // Phase 6: explicit staff confirmations, and the reviewed AI analysis used (if any).
    confirmations: z
      .strictObject({
        condition: z.boolean().default(false),
        functional: z.boolean().default(false),
        safe: z.boolean().default(false),
      })
      .optional(),
    aiAnalysis: objectId('analysis').optional(),
  })
  .superRefine((value, ctx) => {
    if (value.result === 'fail' && value.faultDescription.length < 3) {
      ctx.addIssue({
        code: 'custom',
        path: ['faultDescription'],
        message: 'Describe the fault (a failed unit goes to maintenance)',
      });
    }
  });

export const chargeDecisionSchema = z.strictObject({
  decision: z.enum(['charged', 'waived']),
  damageAmount: amount('Damage charge').optional(),
  missingAccessoryAmount: amount('Missing accessory charge').optional(),
  reason: required('Reason', 500),
});

export const completeSchema = z.strictObject({
  note: text('Note', 1000).default(''),
  acknowledgeOutstanding: z.boolean().default(false),
});

export const reassignSchema = z.strictObject({
  unit: objectId('unit'),
  reason: required('Reason', 500),
});

export const extensionSchema = z.strictObject({ endAt: timestamp('New end time') });
export const extendSchema = z.strictObject({
  endAt: timestamp('New end time'),
  quoteVersion: z.string().regex(/^[a-f0-9]{64}$/, 'Request an extension quotation first'),
});

export const ledgerEntrySchema = z.strictObject({
  type: z.enum(MANUAL_ENTRY_TYPES),
  amount: amount('Amount'),
  method: z.enum(PAYMENT_METHODS).optional(),
  reference: text('Reference', 100).default(''),
  reason: text('Reason', 500).default(''),
  relatedEntry: objectId('entry').optional(),
});

export const evidenceQuery = z.object({
  stage: z.enum(['checkout', 'return', 'inspection', 'loss']),
});
export const evidenceParams = z.object({
  key: z.string().regex(/^[0-9a-f-]{36}\.(jpg|png|webp)$/, 'Invalid evidence key'),
});

export const maintenanceOpenSchema = z.strictObject({
  unit: objectId('unit'),
  fault: required('Fault', 2000),
  faultHold: z.boolean().default(false),
  estimatedCost: z.number().int().min(0).max(100_000_000).optional(),
});
export const maintenanceNoteSchema = z.strictObject({
  text: required('Note', 1000, 1),
  estimatedCost: z.number().int().min(0).max(100_000_000).optional(),
});
export const maintenanceCompleteSchema = z.strictObject({
  conditionVerified: z.boolean(),
  conditionGrade: z.enum(CONDITION_GRADES, { error: 'Choose the verified condition' }),
  notes: text('Notes', 1000).default(''),
  outcome: z.enum(['restore', 'keep_out_of_service']),
  actualCost: z.number().int().min(0).max(100_000_000).optional(),
});
const param = (schema) => z.preprocess((value) => (value === '' ? undefined : value), schema);
export const maintenanceListQuery = z.object({
  status: param(z.enum(['active', 'open', 'in_progress', 'completed', 'all']).default('active')),
  page: param(z.coerce.number().int().min(1).max(10_000).default(1)),
  limit: param(z.coerce.number().int().min(1).max(100).default(20)),
});

export const settingsSchema = z.strictObject({
  version: z.number().int().min(1),
  turnaroundMinutes: z.number().int().min(0).max(1440),
  lateFee: z.strictObject({
    graceMinutes: z.number().int().min(0).max(720),
    hourlyFeePerUnit: z.number().int().min(0).max(1_000_000),
  }),
});

export const QUEUES = Object.freeze([
  'preparation',
  'pickup',
  'returns',
  'overdue',
  'inspection',
  'attention',
  'settlement',
]);

// ---- Batch B: extension requests --------------------------------------------------

const referenceShape = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^RF-[A-Z0-9]{6,10}$/, 'Invalid reference');

export const extensionRequestParams = z.object({
  reference: referenceShape,
  requestId: objectId('request id'),
});

export const extensionRequestSchema = z.strictObject({
  endAt: timestamp('New end time'),
  quoteVersion: z.string().regex(/^[a-f0-9]{64}$/, 'Check the extension price first'),
  note: text('Note', 500).default(''),
});

export const acceptRevisedSchema = z.strictObject({
  quoteVersion: z.string().regex(/^[a-f0-9]{64}$/, 'Review the revised terms first'),
});

export const rejectRequestSchema = z.strictObject({
  reason: required('Reason', 500),
});

export const extensionRequestListQuery = z.object({
  status: z
    .enum([
      'open',
      'all',
      'pending',
      'awaiting_customer',
      'approved',
      'rejected',
      'withdrawn',
      'expired',
    ])
    .default('open'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const handoverVerifySchema = z
  .strictObject({
    token: z.string().trim().max(200).optional(),
    reference: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^RF-[A-Z0-9]{6,10}$/, 'Invalid reference')
      .optional(),
    code: z.string().trim().max(20).optional(),
  })
  .refine((v) => (v.token ? !v.code && !v.reference : Boolean(v.code && v.reference)), {
    message: 'Scan the QR code, or enter the rental reference and the code',
  });
