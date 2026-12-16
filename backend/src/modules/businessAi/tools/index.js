import { z } from 'zod';
import { Equipment } from '../../inventory/equipment.model.js';
import { Reservation } from '../../reservations/reservation.model.js';
import { link, VENDOR_ROUTES } from '../blocks.js';
import { REFERENCE } from '../common.js';
import { ACTION_READ_TOOLS, ACTION_TOOLS } from '../actions/tools.js';
import { catalogTools } from './catalog.js';
import { customerTools } from './customers.js';
import { feedbackTools } from './feedback.js';
import { financeTools } from './finance.js';
import { intelligenceTools } from './intelligence.js';
import { inventoryTools } from './inventory.js';
import { rentalTools } from './rentals.js';

/**
 * Batch AI-2 — the Flo for Business tool registry.
 *
 * Every tool is READ-ONLY (`readOnly: true`, enforced by a test): it queries through models
 * and read functions only and never calls a lifecycle, ledger, inventory or pricing service.
 * Arguments are validated with strict zod schemas (unknown keys — e.g. a `vendorId`, `role` or
 * `filter` — are rejected); identity and permissions come from the session context, never from
 * arguments. There is no raw-query, aggregation-pipeline or database tool.
 *
 * Batch AI-3: confirmation-based actions are a SEPARATE registry (`ACTION_TOOLS`, flagged
 * `prepares: true`, `readOnly: false`). They only PREPARE a confirmation card through the
 * vendor action service; execution happens solely on the staff member's click
 * (`/vendor/business-ai/actions/:id/confirm`). This registry stays read-only.
 */

const ACTIONS = Object.freeze({
  approve_or_reject_request: {
    label: 'Approve or reject the request',
    page: 'reservation',
    fallback: () => VENDOR_ROUTES.reservations('status=pending_confirmation'),
  },
  prepare_rental: {
    label: 'Prepare units and mark the rental ready',
    page: 'reservation',
    fallback: () => VENDOR_ROUTES.reservations('queue=preparation'),
  },
  checkout_or_return: {
    label: 'Record the checkout or return',
    page: 'reservation',
    fallback: () => VENDOR_ROUTES.reservations('queue=returns'),
  },
  record_payment_or_deposit: {
    label: 'Record a payment, deposit or refund',
    page: 'reservation',
    fallback: () => VENDOR_ROUTES.reservations(),
  },
  decide_extension: {
    label: 'Decide the extension request',
    page: 'reservation',
    fallback: () => VENDOR_ROUTES.reservations(),
  },
  cancel_rental: {
    label: 'Cancel the rental',
    page: 'reservation',
    fallback: () => VENDOR_ROUTES.reservations(),
  },
  change_price: {
    label: 'Edit the equipment price',
    page: 'equipment',
    fallback: () => VENDOR_ROUTES.inventory(),
  },
  change_inventory: {
    label: 'Edit equipment or units',
    page: 'equipment',
    fallback: () => VENDOR_ROUTES.inventory(),
  },
  manage_packages: {
    label: 'Manage packages',
    page: null,
    fallback: () => VENDOR_ROUTES.packages(),
  },
  reply_to_review: {
    label: 'Reply to reviews',
    page: null,
    fallback: () => VENDOR_ROUTES.reviews(),
  },
  maintenance: {
    label: 'Open or update maintenance',
    page: null,
    fallback: () => VENDOR_ROUTES.maintenance(),
  },
  notifications: {
    label: 'Review notifications',
    page: null,
    fallback: () => VENDOR_ROUTES.automation(),
  },
});

const workflowTool = {
  name: 'manualWorkflow',
  domain: 'actions',
  description:
    'For a change Flo has NO prepare tool for (checkout or return handover, cancellation, refunds, deposit deductions, adjustments, notification settings, maintenance details). Returns the existing page where staff do it manually.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: Object.keys(ACTIONS) },
      reference: { type: 'string' },
      equipment: { type: 'string' },
    },
    required: ['action'],
  },
  schema: z.strictObject({
    action: z.enum(Object.keys(ACTIONS)),
    reference: REFERENCE.optional(),
    equipment: z.string().trim().min(2).max(80).optional(),
  }),
  async run(args, ctx) {
    const action = ACTIONS[args.action];
    let target = null;
    if (action.page === 'reservation' && args.reference) {
      const r = await Reservation.findOne({ reference: args.reference }, { reference: 1 }).lean();
      if (r) target = link(`Open ${r.reference}`, VENDOR_ROUTES.reservation(String(r._id)));
    }
    if (action.page === 'equipment' && args.equipment) {
      const e = await Equipment.findOne(
        { name: new RegExp(`^${args.equipment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        { name: 1 },
      ).lean();
      if (e) target = link(`Open ${e.name}`, VENDOR_ROUTES.equipment(String(e._id)));
    }
    const destination = target ?? link(action.label, action.fallback());
    ctx.links.push(destination);
    ctx.remember({ topic: 'manual workflow' });
    return {
      ok: true,
      data: {
        executionAvailable: false,
        message:
          'Flo for Business cannot prepare this change. Nothing was changed. Point the user to the page below where staff do it manually.',
        workflow: action.label,
        page: destination.label,
      },
    };
  },
};

export const BUSINESS_TOOLS = Object.freeze(
  [
    ...rentalTools,
    ...financeTools,
    ...inventoryTools,
    ...catalogTools,
    ...customerTools,
    ...feedbackTools,
    workflowTool,
    ...ACTION_READ_TOOLS,
    // Batch AI-4: cached briefing and inventory intelligence (read-only).
    ...intelligenceTools,
  ].map((tool) => Object.freeze({ ...tool, readOnly: true })),
);

export { ACTION_TOOLS };
const BY_NAME = new Map([...BUSINESS_TOOLS, ...ACTION_TOOLS].map((t) => [t.name, t]));
export const isBusinessTool = (name) => BY_NAME.has(name);

export const RESPOND_TOOL = {
  name: 'respond',
  description:
    "Final answer. message: concise answer in the user's language using only figures from tool results, naming the period. show: ids of the cards listed in tool results (cards: b1, b2…) to display, most important first (default: all from this turn). chart: optional presentation per chart block, only from its chartTypes. followUps: up to 3 short, specific next questions in the user's language. limitations: what the records cannot answer.",
  parameters: {
    type: 'object',
    properties: {
      message: { type: 'string' },
      language: { type: 'string', enum: ['en', 'ur', 'roman_ur'] },
      show: { type: 'array', items: { type: 'string' } },
      chart: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            block: { type: 'string' },
            type: { type: 'string', enum: ['line', 'bar', 'hbar', 'donut'] },
          },
          required: ['block', 'type'],
        },
      },
      followUps: { type: 'array', items: { type: 'string' } },
      limitations: { type: 'array', items: { type: 'string' } },
    },
    required: ['message'],
  },
};

/** Provider declarations (name, description, parameters) — the final tool last. */
export const businessToolDeclarations = () => [
  ...[...BUSINESS_TOOLS, ...ACTION_TOOLS].map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  })),
  RESPOND_TOOL,
];

/** Validates and runs one tool call against the request context. Never throws for bad input. */
export async function executeBusinessTool(call, ctx) {
  const tool = BY_NAME.get(call.name);
  if (!tool)
    return { ok: false, error: { code: 'UNKNOWN_TOOL', message: 'That tool does not exist.' } };
  const parsed = tool.schema.safeParse(call.args ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: 'INVALID_ARGUMENTS',
        message: parsed.error.issues
          .slice(0, 4)
          .map((i) => `${i.path.join('.') || 'args'}: ${i.message}`)
          .join('; ')
          .slice(0, 300),
      },
    };
  }
  const result = await tool.run(parsed.data, ctx);
  ctx.used.push(tool.name);
  return result;
}
