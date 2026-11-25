import { z } from 'zod';
import { Reservation } from '../reservations/reservation.model.js';

/**
 * Validation and grounding of the model's final `respond` call.
 *
 * The model's output is untrusted. It is accepted only when:
 *  - it matches a strict schema (sizes bounded, unknown fields dropped);
 *  - every equipment identifier was returned by a tool IN THIS REQUEST;
 *  - every amount of money in the text appears in a tool result;
 *  - availability is only claimed when availability was actually checked,
 *    and unavailable equipment is never presented as an available alternative;
 *  - reservation references belong to the signed-in customer;
 *  - links are allowlisted internal action TYPES (the server builds routes);
 *    URLs, HTML and markdown links in text are removed.
 *
 * Prices, images, specifications and availability shown in cards are copied
 * from verified tool results — never from model-generated numbers.
 */

const str = (max) => z.string().trim().max(max);
const loose = (schema) => z.preprocess((v) => (v === null ? undefined : v), schema.optional());
const list = (item, max) =>
  z.preprocess((v) => (Array.isArray(v) ? v.slice(0, max) : v), z.array(item).max(max).default([]));

export const ACTION_TYPES = Object.freeze([
  'view_equipment',
  'view_package',
  'view_reservation',
  'request_extension',
  'view_settlement',
  'view_reservations',
  'view_waitlist',
  'join_waitlist',
  'open_cart',
  'browse_catalog',
  'view_packages',
  'view_support_issues',
]);

export const SUPPORT_CATEGORIES = Object.freeze([
  'reservation',
  'pickup',
  'return',
  'extension',
  'payment',
  'deposit',
  'damage',
  'waitlist',
  'account',
  'other',
]);

const respondSchema = z.object({
  message: str(4000).min(1),
  language: loose(z.enum(['en', 'ur', 'roman_ur'])),
  recommendations: list(
    z.object({
      equipment: str(80),
      quantity: loose(z.number().int().min(1).max(20)),
      reason: str(400).default(''),
    }),
    6,
  ),
  bundle: loose(
    z.object({
      title: str(120).min(1),
      useCase: str(200).default(''),
      items: list(
        z.object({
          equipment: str(80),
          quantity: z.number().int().min(1).max(20),
          purpose: str(300).default(''),
        }),
        10,
      ),
    }),
  ),
  comparison: loose(
    z.object({
      equipment: list(str(80), 4),
      notes: list(
        z.object({
          equipment: str(80),
          strengths: list(str(200), 5),
          limitations: list(str(200), 5),
          bestFor: str(200).default(''),
        }),
        4,
      ),
      recommended: loose(str(80)),
      reasoning: str(600).default(''),
    }),
  ),
  missingEssentials: list(
    z.object({
      need: str(80).min(1),
      level: z.enum(['essential', 'recommended', 'optional']),
      reason: str(300).default(''),
      equipment: loose(str(80)),
      compatibility: z.enum(['confirmed_by_catalogue', 'unknown']).default('unknown'),
    }),
    8,
  ),
  alternatives: list(
    z.object({ equipment: str(80), reason: str(400).default(''), tradeoffs: str(400).default('') }),
    5,
  ),
  followUpQuestions: list(str(200).min(1), 4),
  actions: list(
    z.object({
      type: z.enum(ACTION_TYPES),
      equipment: loose(str(80)),
      package: loose(str(80)),
      reference: loose(str(20)),
    }),
    6,
  ),
  supportEscalation: loose(
    z.object({
      category: str(40),
      summary: str(1000).min(1),
      reference: loose(str(20)),
    }),
  ),
});

// ---- text safety ---------------------------------------------------------------------------

// Control characters except tab and newline (stripping them is the point).
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = new RegExp('[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f]', 'g');

/** Plain text only: no HTML, no URLs, no markdown links/images. */
export function sanitizeText(value) {
  return String(value ?? '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1') // markdown links/images → their text
    .replace(/<[^>]*>/g, '') // HTML tags
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link removed]')
    .replace(/\b(?:javascript|data|vbscript):\S*/gi, '[link removed]')
    .replace(CONTROL_CHARS, '')
    .trim();
}

const MONEY = [
  /(?:rs\.?|pkr|₨)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi,
  /([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:rs\b|pkr\b|rupees\b|rupay|rupaye)/gi,
];

/** Amounts of money mentioned in text (as integers). */
export function moneyMentions(value) {
  const found = [];
  for (const pattern of MONEY) {
    for (const match of String(value).matchAll(pattern)) {
      const n = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(n)) found.push(n);
    }
  }
  return found;
}

const AVAILABILITY_CLAIM =
  /\b(?:is|are|it's|they're)\s+(?:currently\s+)?available\b|\bavailable\s+(?:for|on|during)\s+(?:your|these|those|the)\b|\bavailable\s+(?:hai|hain|he|hy)\b|\bdastiyab\b|دستیاب/i;

/** Every number appearing anywhere in tool results (verified amounts). */
export function collectNumbers(value, into = new Set()) {
  if (typeof value === 'number' && Number.isFinite(value)) into.add(value);
  else if (Array.isArray(value)) value.forEach((v) => collectNumbers(v, into));
  else if (value && typeof value === 'object')
    Object.values(value).forEach((v) => collectNumbers(v, into));
  return into;
}

// ---- cards built from verified data -----------------------------------------------------------

function card(view, quantity) {
  return {
    slug: view.equipment,
    name: view.name,
    brand: view.brand,
    model: view.model,
    category: view.category,
    imageUrl: view.primaryImage,
    pricing: view.pricing,
    includedAccessories: view.includedAccessories,
    ...(quantity && { quantity }),
  };
}

export function availabilityFor(verified, slug) {
  const entries = [...verified.availability.entries()].filter(([key]) =>
    key.startsWith(`${slug}|`),
  );
  if (!entries.length) return { status: 'unchecked' };
  const [key, item] = entries.at(-1);
  const [, startAt, endAt] = key.split('|');
  return {
    status: item.available ? 'available' : 'unavailable',
    availableQuantity: item.availableQuantity,
    requestedQuantity: item.requestedQuantity,
    startAt,
    endAt,
  };
}

const sameItems = (quoteLines, items) => {
  const a = new Map();
  for (const l of quoteLines) a.set(l.equipment, (a.get(l.equipment) ?? 0) + l.quantity);
  const b = new Map();
  for (const i of items) b.set(i.equipment, (b.get(i.equipment) ?? 0) + i.quantity);
  return a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
};

const words = (value) =>
  String(value ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);

/** True when `need` names something already included with any selected equipment. */
export function alreadyIncluded(need, selectedViews) {
  const needWords = words(need).filter(
    (w) => !['spare', 'extra', 'additional', 'card', 'kit'].includes(w),
  );
  if (!needWords.length) return false;
  return selectedViews.some((view) =>
    view.includedAccessories.some((acc) => {
      const accWords = words(acc);
      return needWords.every((w) => accWords.some((a) => a.startsWith(w) || w.startsWith(a)));
    }),
  );
}

/** Compatibility is "confirmed" only when the catalogue text links the two items. */
function catalogueConfirmsCompatibility(suggested, selectedViews) {
  const hay = [suggested.description, ...suggested.specifications.map((s) => `${s.key} ${s.value}`)]
    .join(' ')
    .toLowerCase();
  const mounts = (v) =>
    v.specifications
      .filter((s) => /mount|fit|compatib/i.test(s.key))
      .map((s) => s.value.toLowerCase());
  return selectedViews.some((view) => {
    const named = [view.model, `${view.brand} ${view.model}`.trim()].filter(
      (t) => t && t.length >= 3,
    );
    if (named.some((t) => hay.includes(t.toLowerCase()))) return true;
    const a = mounts(view);
    const b = mounts(suggested);
    return a.some((m) => b.includes(m));
  });
}

const ACTION_LABELS = {
  view_equipment: 'View equipment',
  view_package: 'View package',
  view_reservation: 'View reservation',
  request_extension: 'Request an extension',
  view_settlement: 'View charges and deposit',
  view_reservations: 'My reservations',
  view_waitlist: 'My waitlist',
  join_waitlist: 'Join the waitlist',
  open_cart: 'Open rental cart',
  browse_catalog: 'Browse equipment',
  view_packages: 'Browse packages',
  view_support_issues: 'My support requests',
};

/**
 * Validates and grounds a `respond` call. Returns { response } or
 * { problems: [...] } describing why it was rejected (sent back to the model
 * once so it can correct itself).
 */
export async function groundResponse(args, ctx, { selection = null } = {}) {
  const parsed = respondSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return {
      problems: parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.') || 'respond'}: ${i.message}`),
    };
  }
  const a = parsed.data;
  const { verified } = ctx;
  const problems = [];
  const known = (slug) => verified.equipment.get(String(slug).toLowerCase());
  const requireKnown = (slug, where) => {
    const view = known(slug);
    if (!view)
      problems.push(
        `${where}: "${String(slug).slice(0, 40)}" was not returned by any tool — never invent equipment`,
      );
    return view;
  };

  const message = sanitizeText(a.message);
  // Money in text must be a verified amount.
  const numbers = verified.numbers;
  for (const amount of moneyMentions(message)) {
    if (!numbers.has(amount))
      problems.push(`message: the amount ${amount} does not match any verified price or charge`);
  }
  if (AVAILABILITY_CLAIM.test(message) && verified.periods.size === 0 && !verified.rentals.size) {
    problems.push(
      'message: availability was claimed without checking availability for specific dates',
    );
  }

  const recommendations = a.recommendations
    .map((r) => {
      const view = requireKnown(r.equipment, 'recommendations');
      return (
        view && {
          equipment: card(view, r.quantity),
          reason: sanitizeText(r.reason),
          availability: availabilityFor(verified, view.equipment),
        }
      );
    })
    .filter(Boolean);

  let bundle = null;
  if (a.bundle && a.bundle.items.length) {
    // The same item twice becomes one line with the summed quantity.
    const merged = new Map();
    for (const i of a.bundle.items) {
      const slug = i.equipment.toLowerCase();
      const prev = merged.get(slug);
      merged.set(
        slug,
        prev
          ? {
              ...prev,
              quantity: Math.min(20, prev.quantity + i.quantity),
              purpose: prev.purpose || i.purpose,
            }
          : { ...i, equipment: slug },
      );
    }
    const items = [...merged.values()]
      .map((i) => {
        const view = requireKnown(i.equipment, 'bundle');
        return (
          view && {
            equipment: card(view),
            quantity: i.quantity,
            purpose: sanitizeText(i.purpose),
            availability: availabilityFor(verified, view.equipment),
          }
        );
      })
      .filter(Boolean);
    const plain = items.map((i) => ({ equipment: i.equipment.slug, quantity: i.quantity }));
    const quote = [...verified.quotes].reverse().find((q) => sameItems(q.lines, plain)) ?? null;
    bundle = {
      title: sanitizeText(a.bundle.title),
      useCase: sanitizeText(a.bundle.useCase),
      items,
      // Only a quote for EXACTLY these items and quantities is shown.
      quote,
    };
  }

  let comparison = null;
  if (a.comparison && a.comparison.equipment.length >= 2) {
    const views = a.comparison.equipment.map((s) => requireKnown(s, 'comparison')).filter(Boolean);
    const keys = [];
    for (const v of views)
      for (const s of v.specifications)
        if (!keys.includes(s.key) && keys.length < 14) keys.push(s.key);
    const recommended = a.comparison.recommended ? known(a.comparison.recommended) : null;
    if (a.comparison.recommended && !recommended)
      requireKnown(a.comparison.recommended, 'comparison.recommended');
    const periodQuote = [...verified.quotes]
      .reverse()
      .find((q) => views.every((v) => q.lines.some((l) => l.equipment === v.equipment)));
    comparison = {
      items: views.map((v) => ({
        ...card(v),
        availability: availabilityFor(verified, v.equipment),
        periodPrice:
          periodQuote?.lines.find((l) => l.equipment === v.equipment && !l.package) ?? null,
      })),
      // Facts straight from the catalogue; missing values are shown as unknown (null).
      rows: [
        {
          key: 'Daily rate (PKR)',
          values: views.map((v) => v.pricing.dailyRate),
          source: 'catalogue',
        },
        {
          key: 'Security deposit (PKR)',
          values: views.map((v) => v.pricing.securityDeposit),
          source: 'catalogue',
        },
        ...keys.map((key) => ({
          key,
          values: views.map((v) => v.specifications.find((s) => s.key === key)?.value ?? null),
          source: 'catalogue',
        })),
        {
          key: 'Included accessories',
          values: views.map((v) =>
            v.includedAccessories.length ? v.includedAccessories.join(', ') : null,
          ),
          source: 'catalogue',
        },
      ],
      // AI interpretation, kept apart from the facts above.
      notes: a.comparison.notes
        .filter((n) => views.some((v) => v.equipment === n.equipment.toLowerCase()))
        .map((n) => ({
          equipment: n.equipment.toLowerCase(),
          strengths: n.strengths.map(sanitizeText),
          limitations: n.limitations.map(sanitizeText),
          bestFor: sanitizeText(n.bestFor),
        })),
      recommended: recommended?.equipment ?? null,
      reasoning: sanitizeText(a.comparison.reasoning),
    };
  }

  const selectedViews = (selection?.items ?? []).map((i) => known(i.equipment)).filter(Boolean);
  const selectedSlugs = new Set((selection?.items ?? []).map((i) => i.equipment));
  const missingEssentials = a.missingEssentials
    .filter((m) => !alreadyIncluded(m.need, selectedViews))
    .map((m) => {
      const view = m.equipment ? requireKnown(m.equipment, 'missingEssentials') : null;
      if (view && selectedSlugs.has(view.equipment)) return null; // already in the cart
      return {
        need: sanitizeText(m.need),
        level: m.level,
        reason: sanitizeText(m.reason),
        equipment: view ? card(view) : null,
        compatibility:
          view &&
          m.compatibility === 'confirmed_by_catalogue' &&
          catalogueConfirmsCompatibility(view, selectedViews)
            ? 'confirmed_by_catalogue'
            : 'unknown',
      };
    })
    .filter(Boolean);

  const alternatives = [];
  for (const alt of a.alternatives) {
    const view = requireKnown(alt.equipment, 'alternatives');
    if (!view) continue;
    const availability = availabilityFor(verified, view.equipment);
    if (availability.status === 'unavailable') {
      problems.push(
        `alternatives: ${view.equipment} is unavailable for the checked period — do not offer it as an alternative`,
      );
      continue;
    }
    alternatives.push({
      equipment: card(view),
      reason: sanitizeText(alt.reason),
      tradeoffs: sanitizeText(alt.tradeoffs),
      availability,
    });
  }

  const ownsReference = async (reference) => {
    const ref = String(reference).toUpperCase();
    if (verified.references.has(ref)) return ref;
    const exists = await Reservation.exists({ customer: ctx.user._id, reference: ref });
    return exists ? ref : null;
  };

  const actions = [];
  for (const action of a.actions) {
    const out = { type: action.type, label: ACTION_LABELS[action.type], params: {} };
    if (['view_equipment', 'join_waitlist'].includes(action.type)) {
      const view = action.equipment ? known(action.equipment) : null;
      if (!view) {
        problems.push(`actions: ${action.type} needs an equipment identifier returned by a tool`);
        continue;
      }
      out.params.equipment = view.equipment;
      if (action.type === 'join_waitlist') {
        const availability = availabilityFor(verified, view.equipment);
        if (availability.status !== 'unavailable') continue; // only offered for checked unavailability
        out.params.startAt = availability.startAt;
        out.params.endAt = availability.endAt;
        out.params.quantity = availability.requestedQuantity;
      }
    } else if (action.type === 'view_package') {
      if (!action.package || !verified.packages.has(action.package.toLowerCase())) continue;
      out.params.package = action.package.toLowerCase();
    } else if (['view_reservation', 'request_extension', 'view_settlement'].includes(action.type)) {
      const reference = action.reference ? await ownsReference(action.reference) : null;
      if (!reference) {
        problems.push(
          `actions: ${action.type} needs one of the customer's own reservation references`,
        );
        continue;
      }
      if (
        action.type === 'request_extension' &&
        verified.rentals.get(reference)?.canExtend !== true
      )
        continue;
      out.params.reference = reference;
    }
    if (
      !actions.some(
        (x) => x.type === out.type && JSON.stringify(x.params) === JSON.stringify(out.params),
      )
    ) {
      actions.push(out);
    }
  }

  let supportEscalation = null;
  if (a.supportEscalation) {
    const reference = a.supportEscalation.reference
      ? await ownsReference(a.supportEscalation.reference)
      : null;
    supportEscalation = {
      category: SUPPORT_CATEGORIES.includes(a.supportEscalation.category)
        ? a.supportEscalation.category
        : 'other',
      summary: sanitizeText(a.supportEscalation.summary),
      reference,
    };
  }

  if (problems.length) return { problems: problems.slice(0, 8) };

  return {
    response: {
      message,
      language: a.language ?? null,
      recommendations,
      bundle,
      comparison,
      missingEssentials,
      alternatives,
      followUpQuestions: a.followUpQuestions.map(sanitizeText).filter(Boolean),
      actions,
      supportEscalation,
      quote: verified.quotes.at(-1) ?? null,
      extensionQuote: verified.extensionQuotes.at(-1) ?? null,
    },
  };
}

/** Fallback when the model could not produce a verifiable answer. */
export function unverifiableResponse() {
  return {
    message:
      'I could not verify that answer against RentFlow records, so I have not shown it. Please rephrase your question, or browse the catalogue directly.',
    language: 'en',
    recommendations: [],
    bundle: null,
    comparison: null,
    missingEssentials: [],
    alternatives: [],
    followUpQuestions: [],
    actions: [{ type: 'browse_catalog', label: ACTION_LABELS.browse_catalog, params: {} }],
    supportEscalation: null,
    quote: null,
    extensionQuote: null,
  };
}
