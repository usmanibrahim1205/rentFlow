import { normalizeEventPlan } from './eventPlan/eventPlanModel.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const arrayOf = (v, ok) => (Array.isArray(v) ? v.filter((x) => isObject(x) && ok(x)) : []);
const hasEquipment = (x) =>
  isObject(x.equipment) && typeof x.equipment.slug === 'string' && isObject(x.equipment.pricing);

/**
 * Defensive shape check of a stored answer before rendering: a malformed or
 * partial structure (old message, unexpected payload) drops the broken parts
 * instead of breaking the conversation. Only known fields are rendered.
 */
export function normalizeStructured(s) {
  if (!isObject(s)) return null;
  return {
    facts: arrayOf(s.facts, (f) => typeof f.text === 'string'),
    verification: isObject(s.verification) ? s.verification : null,
    recommendations: arrayOf(s.recommendations, hasEquipment),
    bundle:
      isObject(s.bundle) && Array.isArray(s.bundle.items)
        ? { ...s.bundle, items: arrayOf(s.bundle.items, hasEquipment) }
        : null,
    comparison:
      isObject(s.comparison) &&
      Array.isArray(s.comparison.items) &&
      Array.isArray(s.comparison.rows)
        ? { notes: [], ...s.comparison }
        : null,
    missingEssentials: arrayOf(s.missingEssentials, (m) => typeof m.need === 'string'),
    alternatives: arrayOf(s.alternatives, hasEquipment),
    extensionQuote: isObject(s.extensionQuote) ? s.extensionQuote : null,
    supportEscalation: isObject(s.supportEscalation) ? s.supportEscalation : null,
    actions: arrayOf(s.actions, (a) => typeof a.type === 'string').map((a) => ({
      ...a,
      params: isObject(a.params) ? a.params : {},
    })),
    followUpQuestions: Array.isArray(s.followUpQuestions)
      ? s.followUpQuestions.filter((q) => typeof q === 'string' && q.trim())
      : [],
    rentalProposal:
      isObject(s.rentalProposal) &&
      typeof s.rentalProposal.id === 'string' &&
      Array.isArray(s.rentalProposal.lines) &&
      isObject(s.rentalProposal.totals)
        ? s.rentalProposal
        : null,
    eventPlan: normalizeEventPlan(s.eventPlan),
    rentals: arrayOf(s.rentals, (r) => typeof r.reference === 'string'),
    account: isObject(s.account) && typeof s.account.name === 'string' ? s.account : null,
    // Batch AI-1: server-built action, rental management and substitution cards.
    actionProposal:
      isObject(s.actionProposal) &&
      typeof s.actionProposal.id === 'string' &&
      typeof s.actionProposal.kind === 'string' &&
      isObject(s.actionProposal.summary)
        ? s.actionProposal
        : null,
    rentalCard:
      isObject(s.rentalCard) &&
      typeof s.rentalCard.reference === 'string' &&
      Array.isArray(s.rentalCard.items)
        ? s.rentalCard
        : null,
    substitution:
      isObject(s.substitution) &&
      isObject(s.substitution.original) &&
      Array.isArray(s.substitution.alternatives)
        ? {
            ...s.substitution,
            alternatives: s.substitution.alternatives.filter(
              (a) =>
                isObject(a) && isObject(a.equipment) && typeof a.equipment.equipment === 'string',
            ),
          }
        : null,
  };
}
