/**
 * Event plan logic for Ask RentFlow (Batch D), kept apart from presentation and
 * the API so the mini chat, the full page and (later) other channels share it.
 * Every figure in a plan comes from the server's pricing service; nothing here
 * computes a price — it only reads the plan, tracks unsaved edits and builds
 * the strict revise request the server validates again.
 */

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const PLAN_VERSION = /^[a-f0-9]{64}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const MAX_PLAN_QUANTITY = 20;

const normalizeRow = (r) => ({
  ...r,
  role: r.role === 'optional' ? 'optional' : 'essential',
  components: Array.isArray(r.components) ? r.components.filter(isObject) : [],
  alternatives: Array.isArray(r.alternatives)
    ? r.alternatives.filter((a) => isObject(a) && SLUG.test(a.equipment ?? ''))
    : [],
  availability: isObject(r.availability) ? r.availability : { available: false },
  includedAccessories: Array.isArray(r.includedAccessories) ? r.includedAccessories : [],
});

/**
 * Defensive shape check (stored answers can be old or partial). Returns null
 * when the plan cannot be rendered safely; unknown fields are ignored.
 */
export function normalizeEventPlan(p) {
  if (!isObject(p) || typeof p.id !== 'string' || !PLAN_VERSION.test(p.planVersion ?? '')) {
    return null;
  }
  if (!Array.isArray(p.items) || !isObject(p.totals) || !isNumber(p.totals.totalPayable)) {
    return null;
  }
  const items = p.items
    .filter(
      (r) =>
        isObject(r) &&
        (r.kind === 'equipment' || r.kind === 'package') &&
        SLUG.test(r.slug ?? '') &&
        isNumber(r.quantity) &&
        isNumber(r.rentalCharge) &&
        isNumber(r.depositTotal),
    )
    .map(normalizeRow);
  return {
    ...p,
    items,
    period: isObject(p.period) ? p.period : null,
    summary: isObject(p.summary) ? p.summary : {},
    budget: isObject(p.budget) && isNumber(p.budget.amount) ? p.budget : null,
    availability: isObject(p.availability)
      ? p.availability
      : { allAvailable: items.every((r) => r.availability.available), unavailableCount: 0 },
    packageComparisons: Array.isArray(p.packageComparisons)
      ? p.packageComparisons.filter((c) => isObject(c) && typeof c.summary === 'string')
      : [],
    limitations: strings(p.limitations),
    unresolved: strings(p.unresolved),
    notes: strings(p.notes),
    proposal: isObject(p.proposal) && typeof p.proposal.id === 'string' ? p.proposal : null,
  };
}

function strings(list) {
  return Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim()) : [];
}

export const rowKey = (row) => `${row.kind}:${row.slug}`;

/** Can this plan still be changed or submitted (not superseded, closed or already proposed)? */
export function planEditable(plan) {
  return Boolean(plan) && (plan.status === 'current' || plan.status === 'stale');
}

/**
 * Whether "Prepare rental request" may be offered, and if not, why. The server
 * checks all of this again (and re-prices) — this only avoids a pointless call.
 */
export function proposeBlocker(plan, draft) {
  if (!planEditable(plan)) return 'This plan is no longer current.';
  if (draftChanged(plan, draft)) return 'Update the estimate with your changes first.';
  if (plan.stale) return 'Prices are older than 30 minutes — refresh the estimate first.';
  if ((plan.availability?.unavailableCount ?? 0) > 0) {
    return 'Remove or replace the unavailable items first.';
  }
  return null;
}

// ---- unsaved edits (quantities, removals, essential/optional) ------------------------------

/** A draft holds the customer's pending edits per row: { [rowKey]: { quantity, removed, role } }. */
export function initialDraft(plan) {
  return Object.fromEntries(
    (plan?.items ?? []).map((r) => [
      rowKey(r),
      { quantity: r.quantity, removed: false, role: r.role },
    ]),
  );
}

export function draftRow(draft, row) {
  return draft[rowKey(row)] ?? { quantity: row.quantity, removed: false, role: row.role };
}

export function draftChanged(plan, draft) {
  return (plan?.items ?? []).some((r) => {
    const d = draftRow(draft, r);
    return d.removed || d.quantity !== r.quantity || d.role !== r.role;
  });
}

export function draftLeavesItems(plan, draft) {
  return (plan?.items ?? []).some((r) => !draftRow(draft, r).removed);
}

/** The strict revise body for the pending edits (server: POST /event-plans/:id/revise). */
export function reviseBodyFromDraft(plan, draft) {
  const ref = (r) => ({ kind: r.kind, slug: r.slug });
  const quantities = [];
  const remove = [];
  const roles = [];
  for (const r of plan.items) {
    const d = draftRow(draft, r);
    if (d.removed) {
      remove.push(ref(r));
      continue;
    }
    if (d.quantity !== r.quantity) quantities.push({ ...ref(r), quantity: d.quantity });
    if (d.role !== r.role) roles.push({ ...ref(r), role: d.role });
  }
  return {
    planVersion: plan.planVersion,
    ...(quantities.length && { quantities }),
    ...(remove.length && { remove }),
    ...(roles.length && { roles }),
  };
}

export const replaceBody = (plan, row, alternativeSlug) => ({
  planVersion: plan.planVersion,
  replace: { from: { kind: row.kind, slug: row.slug }, to: alternativeSlug },
});

export const datesBody = (plan, { startAt, endAt }) => ({
  planVersion: plan.planVersion,
  startAt,
  endAt,
});

export const refreshBody = (plan) => ({ planVersion: plan.planVersion, refresh: true });

/** `budget` null removes it; otherwise { amount, basis }. */
export const budgetBody = (plan, budget) => ({ planVersion: plan.planVersion, budget });

// ---- labels --------------------------------------------------------------------------------

export const PLAN_STATUS = {
  current: { label: 'Estimate', tone: 'neutral' },
  stale: { label: 'Prices need refreshing', tone: 'warning' },
  proposed: { label: 'Rental request prepared', tone: 'positive' },
  superseded: { label: 'Replaced by a newer plan', tone: 'neutral' },
  closed: { label: 'Closed', tone: 'neutral' },
};

export const BUDGET_STATUS = {
  within: { label: 'Within budget', tone: 'positive' },
  exceeds: { label: 'Over budget', tone: 'negative' },
  depends_on_basis: { label: 'Depends on deposits', tone: 'warning' },
  insufficient_information: { label: 'Not compared', tone: 'neutral' },
};

export const BUDGET_BASIS = {
  rental: 'Rental charge only',
  upfront: 'Total upfront (incl. refundable deposits)',
  unclear: 'Not sure yet',
};

export const VENUE_LABELS = {
  indoor: 'Indoor',
  outdoor: 'Outdoor',
  both: 'Indoor and outdoor',
  unknown: 'Venue not given',
};

const titleCase = (s) => String(s ?? '').replace(/(^|[\s_-])\w/g, (m) => m.toUpperCase());
export const eventTypeLabel = (type) => (type ? titleCase(type).replace(/_/g, ' ') : 'Event');

// ---- Flo's state ---------------------------------------------------------------------------

/**
 * Flo's pose for a plan, from real state only: a request in flight, the
 * server's availability and budget comparison, or a submitted reservation.
 */
export function planMascotState({ plan, busy = null, error = null, submitted = false }) {
  if (busy === 'revise') return 'searching';
  if (busy === 'propose' || busy === 'confirm') return 'processing';
  if (submitted) return 'success';
  if (error) return 'error';
  if (!plan) return 'idle';
  if ((plan.availability?.unavailableCount ?? 0) > 0) return 'error';
  if (plan.budget?.status === 'within') return 'excited';
  return 'explaining';
}

/** Flo's pose next to a stored assistant message. */
export function messageMascotState(message) {
  if (!message || message.role === 'user') return 'idle';
  if (message.status === 'error' || message.status === 'failed') return 'error';
  const plan = normalizeEventPlan(message.structured?.eventPlan);
  if (plan) return planMascotState({ plan });
  return 'idle';
}
