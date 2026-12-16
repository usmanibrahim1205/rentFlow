import { z } from 'zod';
import { PAYMENT_METHODS } from '../../operations/ledger.model.js';
import { reservationLink } from '../blocks.js';
import { REFERENCE, dataText, pkt, toolError } from '../common.js';
import { resolveRental } from './common.js';
import { preparationRows } from './kinds/preparation.js';

/**
 * Batch AI-3 — the model-facing PREPARE tools of Flo for Business.
 *
 * A prepare tool never changes anything. It hands validated arguments to the vendor action
 * service, which builds a confirmation card from the records; the card is attached to the
 * answer by RentFlow (the model never sees or writes an action id, version or payload). Only
 * the staff member's click on that card executes the action.
 */

const NAME = z.string().trim().min(2).max(120);
const TEXT = (max) => z.string().trim().max(max);
const MONEY = z.number().int().min(0).max(10_000_000);
const DAY = z.union([z.enum(['today', 'tomorrow']), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]);
const COMPONENT = z.strictObject({ equipment: NAME, quantity: z.number().int().min(1).max(20) });
const s = (type, description, extra = {}) => ({ type, description, ...extra });
const COMPONENTS_PARAM = s('array', 'Equipment names with quantities', {
  items: {
    type: 'object',
    properties: { equipment: { type: 'string' }, quantity: { type: 'integer' } },
    required: ['equipment', 'quantity'],
  },
});

const TOOLS = [
  {
    name: 'prepareRentalDecision',
    kinds: { approve: 'approve_rental', reject: 'reject_rental' },
    description:
      'Prepare a confirmation card to APPROVE or REJECT a pending rental request. Rejection needs the reason the customer will see (ask for it). Nothing changes until staff press the card button.',
    parameters: {
      type: 'object',
      properties: {
        reference: s('string', 'Rental reference RF-XXXXXX'),
        decision: s('string', 'approve or reject', { enum: ['approve', 'reject'] }),
        reason: s('string', 'Rejection reason shown to the customer'),
        note: s('string', 'Optional internal approval note'),
      },
      required: ['reference', 'decision'],
    },
    schema: z.strictObject({
      reference: REFERENCE,
      decision: z.enum(['approve', 'reject']),
      reason: TEXT(500).optional(),
      note: TEXT(500).optional(),
    }),
    kind: (a) => (a.decision === 'approve' ? 'approve_rental' : 'reject_rental'),
    args: ({ decision: _d, ...rest }) => rest,
    guard: (a, ctx) => (a.decision === 'reject' ? reasonFromStaff(a.reason, ctx) : null),
  },
  {
    name: 'preparePreparation',
    description:
      'Prepare a card to MARK ASSIGNED UNITS AS PREPARED for one rental: all units (all: true) or specific asset codes (units). Identify the rental by reference, or by search words (customer/note/equipment) plus pickup day. Never marks the rental ready or handed over.',
    parameters: {
      type: 'object',
      properties: {
        reference: s('string', 'Rental reference RF-XXXXXX'),
        search: s('string', 'Words identifying the rental (customer name, note, equipment)'),
        day: s('string', 'Pickup day: today, tomorrow or YYYY-MM-DD'),
        all: s('boolean', 'Prepare every assigned unit'),
        units: s('array', 'Asset codes (or their number part) of specific units', {
          items: { type: 'string' },
        }),
      },
    },
    schema: z.strictObject({
      reference: REFERENCE.optional(),
      search: TEXT(80).optional(),
      day: DAY.optional(),
      all: z.boolean().optional(),
      units: z.array(TEXT(40)).max(40).optional(),
    }),
    kind: () => 'prepare_units',
    args: (a) => a,
  },
  {
    name: 'prepareExtensionDecision',
    description:
      "Prepare a card to APPROVE or REJECT a rental's pending extension request. Rejection needs a reason. If prices changed, approval sends revised terms the customer must accept. Custom extension prices are not supported.",
    parameters: {
      type: 'object',
      properties: {
        reference: s('string', 'Rental reference RF-XXXXXX'),
        decision: s('string', 'approve or reject', { enum: ['approve', 'reject'] }),
        reason: s('string', 'Rejection reason shown to the customer'),
      },
      required: ['reference', 'decision'],
    },
    schema: z.strictObject({
      reference: REFERENCE,
      decision: z.enum(['approve', 'reject']),
      reason: TEXT(500).optional(),
    }),
    kind: (a) => (a.decision === 'approve' ? 'approve_extension' : 'reject_extension'),
    args: ({ decision: _d, ...rest }) => rest,
    guard: (a, ctx) => (a.decision === 'reject' ? reasonFromStaff(a.reason, ctx) : null),
  },
  {
    name: 'prepareEquipmentListing',
    description:
      'Prepare a card to CREATE an equipment listing (mode create: name, category, daily price, refundable deposit are mandatory; brand, model, description, specifications, accessories optional), EDIT listing details (mode update: equipment + changes) or change its listing STATUS (mode status: active/archived). Never invent specifications, condition or quantities.',
    parameters: {
      type: 'object',
      properties: {
        mode: s('string', 'create, update or status', { enum: ['create', 'update', 'status'] }),
        equipment: s('string', 'Existing listing name (update/status)'),
        name: s('string', 'Name (create)'),
        category: s('string', 'Category name'),
        brand: s('string', 'Brand'),
        model: s('string', 'Model'),
        description: s('string', 'Description written from the vendor’s facts'),
        specifications: s('array', 'Specifications the vendor stated', {
          items: {
            type: 'object',
            properties: { key: { type: 'string' }, value: { type: 'string' } },
            required: ['key', 'value'],
          },
        }),
        includedAccessories: s('array', 'Included accessories', { items: { type: 'string' } }),
        dailyRate: s('integer', 'Daily rental price in rupees (create)'),
        hourlyRate: s('integer', 'Hourly rental price in rupees (create, optional)'),
        securityDeposit: s('integer', 'Refundable deposit in rupees (create)'),
        status: s('string', 'active or archived (mode status)', { enum: ['active', 'archived'] }),
      },
      required: ['mode'],
    },
    schema: z.strictObject({
      mode: z.enum(['create', 'update', 'status']),
      equipment: NAME.optional(),
      name: NAME.optional(),
      category: NAME.optional(),
      brand: TEXT(60).optional(),
      model: TEXT(80).optional(),
      description: TEXT(5000).optional(),
      specifications: z
        .array(z.strictObject({ key: TEXT(60), value: TEXT(200) }))
        .max(40)
        .optional(),
      includedAccessories: z.array(TEXT(120)).max(30).optional(),
      dailyRate: MONEY.optional(),
      hourlyRate: MONEY.optional(),
      securityDeposit: MONEY.optional(),
      status: z.enum(['active', 'archived']).optional(),
    }),
    kind: (a) =>
      a.mode === 'create'
        ? 'create_equipment'
        : a.mode === 'status'
          ? 'set_equipment_status'
          : 'update_equipment',
    args: ({ mode, equipment, status, dailyRate, hourlyRate, securityDeposit, ...fields }) => {
      if (mode === 'create') return { ...fields, dailyRate, hourlyRate, securityDeposit };
      if (mode === 'status') return { equipment, status };
      const { name, ...rest } = fields;
      return { equipment, changes: { ...(name && { name }), ...rest } };
    },
  },
  {
    name: 'preparePriceChange',
    description:
      'Prepare a card to change the daily price, hourly price and/or refundable deposit of an equipment listing. Package prices are the sum of their items and cannot be set (pass package to get the explanation).',
    parameters: {
      type: 'object',
      properties: {
        equipment: s('string', 'Equipment listing name'),
        package: s('string', 'Package name (explains package pricing)'),
        dailyRate: s('integer', 'New daily price in rupees'),
        hourlyRate: s('integer', 'New hourly price in rupees'),
        securityDeposit: s('integer', 'New refundable deposit in rupees'),
      },
    },
    schema: z.strictObject({
      equipment: NAME.optional(),
      package: NAME.optional(),
      dailyRate: MONEY.optional(),
      hourlyRate: MONEY.optional(),
      securityDeposit: MONEY.optional(),
    }),
    kind: () => 'change_price',
    args: (a) => a,
  },
  {
    name: 'prepareInventoryChange',
    description:
      'Prepare a card for physical units: add_units (equipment + the asset codes the vendor gives; quantity alone returns suggested codes to ASK about), update_unit (unit + changes), to_maintenance (unit + fault), return_to_service (unit; conditionGrade when it has an open maintenance record). Units held by upcoming rentals are never taken out of service.',
    parameters: {
      type: 'object',
      properties: {
        action: s('string', 'add_units, update_unit, to_maintenance, return_to_service', {
          enum: ['add_units', 'update_unit', 'to_maintenance', 'return_to_service'],
        }),
        equipment: s('string', 'Equipment name'),
        unit: s('string', 'Unit asset code'),
        assetCodes: s('array', 'Asset codes of new units', { items: { type: 'string' } }),
        quantity: s('integer', 'Number of new units'),
        serialNumbers: s('array', 'Serial numbers in the same order', {
          items: { type: 'string' },
        }),
        conditionGrade: s('string', 'new, excellent, good, fair or poor', {
          enum: ['new', 'excellent', 'good', 'fair', 'poor'],
        }),
        fault: s('string', 'Maintenance reason'),
        notes: s('string', 'Notes'),
        changes: {
          type: 'object',
          description: 'Unit details to change',
          properties: {
            serialNumber: { type: 'string' },
            conditionGrade: { type: 'string', enum: ['new', 'excellent', 'good', 'fair', 'poor'] },
            conditionNotes: { type: 'string' },
            internalNotes: { type: 'string' },
          },
        },
      },
      required: ['action'],
    },
    schema: z.strictObject({
      action: z.enum(['add_units', 'update_unit', 'to_maintenance', 'return_to_service']),
      equipment: NAME.optional(),
      unit: TEXT(40).optional(),
      assetCodes: z.array(TEXT(40)).max(20).optional(),
      quantity: z.number().int().min(1).max(20).optional(),
      serialNumbers: z.array(TEXT(80)).max(20).optional(),
      conditionGrade: z.enum(['new', 'excellent', 'good', 'fair', 'poor']).optional(),
      fault: TEXT(2000).optional(),
      notes: TEXT(1000).optional(),
      changes: z
        .strictObject({
          serialNumber: TEXT(80).optional(),
          conditionGrade: z.enum(['new', 'excellent', 'good', 'fair', 'poor']).optional(),
          conditionNotes: TEXT(1000).optional(),
          internalNotes: TEXT(2000).optional(),
        })
        .optional(),
    }),
    kind: (a) =>
      ({
        add_units: 'add_units',
        update_unit: 'update_unit',
        to_maintenance: 'unit_to_maintenance',
        return_to_service: 'unit_return_to_service',
      })[a.action],
    args: ({ action: _a, ...rest }) => rest,
  },
  {
    name: 'preparePackage',
    description:
      'Prepare a card to CREATE a package (name + equipment with quantities, optional description) or EDIT one (package + name/description/add/remove/setQuantities, or status active/archived). A package is priced as the sum of its items; pass price only to have that explained.',
    parameters: {
      type: 'object',
      properties: {
        mode: s('string', 'create or update', { enum: ['create', 'update'] }),
        package: s('string', 'Existing package name (update)'),
        name: s('string', 'Package name (create) or new name (update)'),
        description: s('string', 'Description'),
        components: COMPONENTS_PARAM,
        add: COMPONENTS_PARAM,
        remove: s('array', 'Equipment names to remove', { items: { type: 'string' } }),
        setQuantities: COMPONENTS_PARAM,
        status: s('string', 'active or archived', { enum: ['active', 'archived'] }),
        price: s('integer', 'A price the vendor asked for (explained, not applied)'),
      },
      required: ['mode'],
    },
    schema: z.strictObject({
      mode: z.enum(['create', 'update']),
      package: NAME.optional(),
      name: NAME.optional(),
      description: TEXT(2000).optional(),
      components: z.array(COMPONENT).max(20).optional(),
      add: z.array(COMPONENT).max(20).optional(),
      remove: z.array(NAME).max(20).optional(),
      setQuantities: z.array(COMPONENT).max(20).optional(),
      status: z.enum(['active', 'archived']).optional(),
      price: MONEY.optional(),
    }),
    kind: (a) => (a.mode === 'create' ? 'create_package' : 'update_package'),
    args: ({ mode, components, ...rest }) => (mode === 'create' ? { ...rest, components } : rest),
  },
  {
    name: 'buildPackageDraft',
    description:
      'Batch AI-4: RECOMMEND a new package from event requirements. RentFlow picks actual catalogue equipment and quantities, prices them (sum of items), checks stock and optional dates, fits a budget and shows a draft card; staff confirm to create and publish. First call: eventType (+ guestCount for guest events, budget, requirements, startAt/endAt only if availability for dates was asked). To REFINE the latest draft set refine: true with add/remove/replace/setQuantities/budget/name/description. Never pass equipment the vendor did not name in refinements.',
    parameters: {
      type: 'object',
      properties: {
        eventType: s('string', 'e.g. wedding, university seminar, birthday, photography'),
        guestCount: s('integer', 'Guests or attendees'),
        budget: s('integer', 'Budget in rupees for the rental charges'),
        requirements: s(
          'array',
          'Requirements in the vendor\'s words (e.g. "projector", "no lighting", "affordable", "professional")',
          { items: { type: 'string' } },
        ),
        startAt: s('string', 'ISO date-time with offset, only for date availability'),
        endAt: s('string', 'ISO date-time with offset'),
        name: s('string', 'Package name'),
        description: s('string', 'Package description'),
        refine: s('boolean', 'Change the latest draft in this conversation'),
        add: COMPONENTS_PARAM,
        remove: s('array', 'Equipment names to remove', { items: { type: 'string' } }),
        replace: s('array', 'Swap equipment', {
          items: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              quantity: { type: 'integer' },
            },
            required: ['from', 'to'],
          },
        }),
        setQuantities: COMPONENTS_PARAM,
      },
    },
    schema: z
      .strictObject({
        eventType: TEXT(80).min(2).optional(),
        guestCount: z.number().int().min(1).max(100_000).optional(),
        budget: z.number().int().min(100).max(100_000_000).optional(),
        requirements: z.array(TEXT(120).min(2)).max(8).optional(),
        startAt: z.iso.datetime({ offset: true }).optional(),
        endAt: z.iso.datetime({ offset: true }).optional(),
        name: NAME.optional(),
        description: TEXT(2000).optional(),
        refine: z.boolean().optional(),
        add: z.array(COMPONENT).max(10).optional(),
        remove: z.array(NAME).max(10).optional(),
        replace: z
          .array(
            z.strictObject({
              from: NAME,
              to: NAME,
              quantity: z.number().int().min(1).max(20).optional(),
            }),
          )
          .max(5)
          .optional(),
        setQuantities: z.array(COMPONENT).max(10).optional(),
      })
      .refine((a) => a.refine || a.eventType, 'eventType is required for a new draft')
      .refine(
        (a) => a.refine || !(a.add || a.remove || a.replace || a.setQuantities),
        'Use refine: true to change a draft',
      ),
    kind: () => 'build_package',
    args: (a) => a,
  },
  {
    name: 'preparePaymentRecord',
    description:
      'Prepare a card to RECORD money the customer ALREADY paid at the shop: a rental payment or the refundable deposit. Amount, method and rental are mandatory (ask; never assume a payment was received). No refunds, reversals or adjustments.',
    parameters: {
      type: 'object',
      properties: {
        reference: s('string', 'Rental reference RF-XXXXXX'),
        amount: s('integer', 'Amount received in rupees'),
        method: s('string', 'Payment method', { enum: [...PAYMENT_METHODS] }),
        type: s('string', 'rental_payment or deposit_collected', {
          enum: ['rental_payment', 'deposit_collected'],
        }),
        receiptReference: s('string', 'Receipt or transaction number (never card numbers)'),
      },
      required: ['reference'],
    },
    schema: z.strictObject({
      reference: REFERENCE,
      amount: z.number().int().min(1).max(10_000_000).optional(),
      method: z.enum(PAYMENT_METHODS).optional(),
      type: z.enum(['rental_payment', 'deposit_collected']).optional(),
      receiptReference: TEXT(100).optional(),
    }),
    kind: () => 'record_payment',
    args: (a) => a,
  },
  {
    name: 'prepareReminder',
    description:
      "Prepare a card to queue one of RentFlow's standard customer reminders for a rental: pickup, return, overdue or payment (outstanding balance after return). Delivery goes through the normal notification pipeline; no free-text or mass messages.",
    parameters: {
      type: 'object',
      properties: {
        reference: s('string', 'Rental reference RF-XXXXXX'),
        reminder: s('string', 'pickup, return, overdue or payment', {
          enum: ['pickup', 'return', 'overdue', 'payment'],
        }),
      },
      required: ['reference', 'reminder'],
    },
    schema: z.strictObject({
      reference: REFERENCE,
      reminder: z.enum(['pickup', 'return', 'overdue', 'payment']),
    }),
    kind: () => 'send_reminder',
    args: (a) => a,
  },
  {
    name: 'prepareReviewReply',
    description:
      'Prepare a card to PUBLISH a reply to an existing customer review. Identify the review (customer, equipment, rating, a phrase, rental reference, or selectedReview for the verified current review). Without reply it returns the review text so you can draft a professional reply from it.',
    parameters: {
      type: 'object',
      properties: {
        customer: s('string', 'Reviewer display name'),
        equipment: s('string', 'Reviewed equipment or package'),
        rating: s('integer', 'Star rating 1-5'),
        contains: s('string', 'A phrase from the review'),
        reference: s('string', 'Rental reference of the review'),
        selectedReview: s(
          'boolean',
          'Use the verified current review when there is no other selector',
        ),
        reply: s('string', 'The reply to publish'),
      },
    },
    schema: z.strictObject({
      customer: TEXT(60).optional(),
      equipment: TEXT(80).optional(),
      rating: z.number().int().min(1).max(5).optional(),
      contains: TEXT(60).optional(),
      reference: REFERENCE.optional(),
      selectedReview: z.boolean().optional(),
      reply: TEXT(1500).optional(),
    }),
    kind: () => 'reply_review',
    args: ({ reply, selectedReview, ...review }, ctx) => ({
      review:
        selectedReview && Object.keys(review).length === 0 && ctx.selectedReviewId
          ? { id: ctx.selectedReviewId }
          : review,
      reply,
    }),
  },
];

const STOP = new Set(
  'that this with from have been will would there their they them were what when which because about into than then also just only very please reason customer rental request'.split(
    ' ',
  ),
);
const words = (t) =>
  (
    String(t ?? '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]{4,}/gu) ?? []
  ).filter((w) => !STOP.has(w));

/**
 * A reason the customer will read must be the staff member's own: most of its words must
 * appear in what they wrote in this conversation. The model may tidy wording, not invent it.
 */
export function reasonFromStaff(reason, ctx) {
  if (!reason || !Array.isArray(ctx?.staffTexts)) return null;
  const said = new Set(words(ctx.staffTexts.join(' ')));
  const mine = words(reason);
  const found = mine.filter((w) => said.has(w)).length;
  if (mine.length && found / mine.length >= 0.5) return null;
  return {
    needs: {
      missing: ['reason'],
      message:
        'Ask the staff member for the reason in their own words (the customer will see it). Never write a reason yourself.',
    },
  };
}

/** What the model learns from a prepare call (no ids, versions or executable payloads). */
function modelView(outcome) {
  if (outcome.ready) {
    const p = outcome.ready.preview;
    return {
      prepared: true,
      card: {
        action: outcome.ready.label,
        title: p.title,
        facts: (p.facts ?? []).slice(0, 10),
        changes: p.changes ?? [],
        items: (p.items?.rows ?? [])
          .slice(0, 15)
          .map((r) => ({ label: r.label, ...(r.proposed && { proposed: r.proposed }) })),
        money: p.money ?? [],
        progress: p.progress ?? null,
        warnings: p.warnings ?? [],
      },
      button: outcome.ready.confirmLabel,
      message: `A confirmation card is shown under your reply. NOTHING has changed yet: summarise it briefly and tell the vendor to review the card and press "${outcome.ready.confirmLabel}". Never say it is done.`,
    };
  }
  if (outcome.clarify)
    return {
      prepared: false,
      needsClarification: true,
      matches: outcome.clarify.matches,
      message: outcome.clarify.message,
    };
  if (outcome.needs)
    return {
      prepared: false,
      missingInformation: outcome.needs.missing,
      message: outcome.needs.message,
      ...(outcome.needs.suggestedCodes && { suggestedCodes: outcome.needs.suggestedCodes }),
      ...(outcome.needs.review && { review: outcome.needs.review }),
    };
  return {
    prepared: false,
    notPossible: true,
    code: outcome.blocked.code,
    message: `${outcome.blocked.message} Nothing was changed.`,
    ...(outcome.blocked.conflicts?.length && { conflicts: outcome.blocked.conflicts }),
  };
}

const prepareTools = TOOLS.map((t) => ({
  name: t.name,
  domain: 'actions',
  prepares: true,
  description: t.description,
  parameters: t.parameters,
  schema: t.schema,
  async run(args, ctx) {
    if (!ctx.actions)
      return toolError('ACTIONS_UNAVAILABLE', 'Actions are not available in this context.');
    const refused = t.guard?.(args, ctx);
    if (refused) return { ok: true, data: modelView(refused) };
    const outcome = await ctx.actions.prepare(t.kind(args), t.args(args, ctx));
    ctx.remember({ topic: 'action' });
    return { ok: true, data: modelView(outcome) };
  },
}));

/** Read-only: which units of a rental are still unprepared. */
const preparationStatusTool = {
  name: 'preparationStatus',
  domain: 'operations',
  description:
    'Read-only: the assigned units of one rental and whether each is prepared, with problems (maintenance, still out). Identify the rental by reference or search words plus pickup day.',
  parameters: {
    type: 'object',
    properties: {
      reference: s('string', 'Rental reference RF-XXXXXX'),
      search: s('string', 'Customer name, note or equipment words'),
      day: s('string', 'Pickup day: today, tomorrow or YYYY-MM-DD'),
    },
  },
  schema: z.strictObject({
    reference: REFERENCE.optional(),
    search: TEXT(80).optional(),
    day: DAY.optional(),
  }),
  async run(args, ctx) {
    const resolved = await resolveRental(
      {
        ...args,
        statuses: args.reference ? undefined : ['confirmed', 'preparing', 'ready_for_pickup'],
      },
      ctx.now,
    );
    if (resolved.clarify)
      return {
        ok: true,
        data: {
          needsClarification: true,
          matches: resolved.clarify.matches,
          message: resolved.clarify.message,
        },
      };
    if (!resolved.doc) return toolError('NOT_FOUND', resolved.needs.message);
    const doc = resolved.doc;
    const rows = await preparationRows(doc);
    const label = {
      allocated: 'Not prepared',
      prepared: 'Prepared',
      checked_out: 'With customer',
      returned: 'Returned',
      inspected: 'Inspected',
    };
    ctx.remember({ topic: 'preparation', references: [doc.reference] });
    ctx.blocks.add({
      type: 'table',
      title: `${doc.reference} — preparation`,
      columns: [
        { key: 'unit', label: 'Unit' },
        { key: 'equipment', label: 'Equipment' },
        { key: 'state', label: 'State' },
        { key: 'problem', label: 'Problem' },
      ],
      rows: rows.map((r) => ({
        cells: {
          unit: r.assetCode || '—',
          equipment: r.equipment,
          state: label[r.state] ?? r.state,
          problem: r.problem ?? '—',
        },
      })),
      links: [reservationLink(doc)].filter(Boolean),
    });
    const prepared = rows.filter((r) => r.state === 'prepared').length;
    return {
      ok: true,
      data: {
        reference: doc.reference,
        customer: dataText(doc.customerSnapshot?.fullName, 60),
        pickup: pkt(doc.startAt),
        readyForPickup: doc.status === 'ready_for_pickup',
        preparedUnits: prepared,
        totalUnits: rows.length,
        unprepared: rows
          .filter((r) => r.state === 'allocated')
          .map((r) => ({ unit: r.assetCode, equipment: r.equipment, problem: r.problem })),
      },
    };
  },
};

export const ACTION_TOOLS = Object.freeze(
  prepareTools.map((t) => Object.freeze({ ...t, readOnly: false })),
);
export const ACTION_READ_TOOLS = Object.freeze([
  Object.freeze({ ...preparationStatusTool, readOnly: true }),
]);
