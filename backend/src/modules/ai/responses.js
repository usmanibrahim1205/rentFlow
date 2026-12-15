import { z } from 'zod';
import { Reservation } from '../reservations/reservation.model.js';
import { budgetFact, evaluateBudget, WITHIN_BUDGET_CLAIM } from './budget.js';
import { planFigures } from './eventPlanner/eventPlans.js';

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
  budget: loose(
    z.object({
      amount: z.number().int().min(1).max(100_000_000),
      per: z.enum(['day', 'total']).default('total'),
      basis: z.enum(['rental', 'upfront', 'unclear']).default('unclear'),
    }),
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

// Phase 10C: Urdu-script currency words (روپے) and ، / ٬ separators are money too.
const MONEY = [
  /(?:rs\.?|pkr|₨|روپے)\s*([0-9][0-9,،٬]*(?:\.[0-9]+)?)/gi,
  /([0-9][0-9,،٬]*(?:\.[0-9]+)?)\s*(?:rs\b|pkr\b|rupees\b|rupay|rupaye|روپے|روپیہ|روپئے)/gi,
];

/**
 * Eastern Arabic-Indic / Arabic-Indic digits → ASCII, one character for one, so
 * positions are preserved ("۶۵۰۰ روپے" is checked like "6500 روپے").
 */
export function asciiDigits(value) {
  return String(value ?? '').replace(/[\u06F0-\u06F9\u0660-\u0669]/g, (d) =>
    String((d.charCodeAt(0) - (d.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)) % 10),
  );
}

/**
 * Phase 10D: reservation references (RF-XXXXXX) are identifiers, not money. Without this,
 * a reference such as RF-DRS8FV or RF-PKR5AB was read as "Rs 8" / "PKR 5" and a correct
 * answer was rejected (about 0.13 % of random references; found by an intermittent
 * DET-SUP-01 failure). Replaced by spaces of the same length so positions are preserved.
 */
const REFERENCE_TOKEN = /\bRF-[23456789A-HJKMNP-Z]{6}\b/gi;
const withoutReferences = (value) =>
  asciiDigits(value).replace(REFERENCE_TOKEN, (ref) => ' '.repeat(ref.length));

/** Amounts of money mentioned in text (as integers). */
export function moneyMentions(value) {
  const found = [];
  for (const pattern of MONEY) {
    for (const match of withoutReferences(value).matchAll(pattern)) {
      const n = Number(match[1].replace(/[,،٬]/g, ''));
      if (Number.isFinite(n)) found.push(n);
    }
  }
  return found;
}

/** Amounts of money with their position in the text. */
function moneyMentionsAt(value) {
  const found = [];
  for (const pattern of MONEY) {
    for (const match of withoutReferences(value).matchAll(pattern)) {
      const n = Number(match[1].replace(/[,،٬]/g, ''));
      if (Number.isFinite(n))
        found.push({ amount: n, index: match.index, end: match.index + match[0].length });
    }
  }
  return found;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasTerm = (text, term) =>
  new RegExp(`(^|[^a-z0-9])${escapeRe(term)}($|[^a-z0-9])`, 'i').test(text);

/** Distinctive names of a catalogue item (full name; model with letters and digits). */
export function namesOf(view) {
  const out = [];
  const name = String(view.name ?? '')
    .toLowerCase()
    .trim();
  if (name.length >= 4) out.push(name);
  const model = String(view.model ?? '')
    .toLowerCase()
    .trim();
  if (model.length >= 3 && /[a-z]/.test(model) && /\d/.test(model)) out.push(model);
  return out;
}
/** True when every mention of the item is as the thing being replaced ("alternatives to X"). */
const REPLACED_BEFORE =
  /(?:alternatives?|replacements?|substitutes?)\s+(?:to|for)\s+(?:the\s+)?$|instead\s+of\s+(?:the\s+)?$|in\s+place\s+of\s+(?:the\s+)?$/i;
function onlyAsReplaced(text, view) {
  const hits = namesOf(view).flatMap((n) =>
    [...text.matchAll(new RegExp(`(^|[^a-z0-9])(${escapeRe(n)})(?=$|[^a-z0-9])`, 'gi'))].map(
      (m) => m.index + m[1].length,
    ),
  );
  return (
    hits.length > 0 &&
    hits.every(
      (i) =>
        REPLACED_BEFORE.test(text.slice(Math.max(0, i - 30), i)) ||
        /(?:ki jagah|کی جگہ|بجائے)/.test(text.slice(i, i + 60)),
    )
  );
}
const precisely = (text, view) => namesOf(view).some((n) => hasTerm(text, n));
const loosely = (text, view) =>
  precisely(text, view) ||
  (String(view.brand ?? '').length >= 3 && hasTerm(text, view.brand.toLowerCase()));

const HOURLY_AFTER =
  /^\s*(?:pkr|rs\.?|rupees?)?\s*(?:\/\s*h(?:ou)?r\b|per\s+hour|an\s+hour|a\s+hour|hourly|ghant[ae]|فی گھنٹہ|گھنٹ)/i;
const DAILY_AFTER =
  /^\s*(?:pkr|rs\.?|rupees?)?\s*(?:\/\s*day\b|per\s+day|a\s+day|daily|each\s+day|per\s+din|roz(?:ana)?|ek din|فی دن|یومیہ|روزانہ)/i;
const HOURLY_BEFORE =
  /(?:hourly|per[- ]hour)(?: rental)?(?: rate| price| charge)?(?: (?:of|is|at))?[^a-z0-9]{0,12}$/i;
const DAILY_BEFORE =
  /(?:daily|per[- ]day)(?: rental)?(?: rate| price| charge)?(?: (?:of|is|at))?[^a-z0-9]{0,12}$/i;
const DEPOSIT_WORDS = /deposit|security|zamanat|ضمانت|امانت|ڈپازٹ/gi;
const RENT_WORDS = /\brent(?:al)?\b(?! (?:period|dates?))|rental charge|kiraya|کرایہ/gi;
const CLAUSE = /[.!?;\n۔؟]/;

function lastIndexOfPattern(text, pattern) {
  let last = -1;
  for (const m of text.matchAll(pattern)) last = m.index + m[0].length;
  return last;
}

/**
 * Phase 10C entity-, unit- and meaning-bound checks for amounts in the message.
 * A value that appears in the verified data is still rejected when the text attaches
 * it to the wrong ITEM (Equipment A's price stated for Equipment B), the wrong UNIT
 * (a daily rate "per hour") or the wrong MEANING (a deposit called rent, rent called a
 * deposit). Conservative: an amount is rejected only when it is a verified figure of
 * the wrong kind/item AND not a figure of the stated kind/item. Arbitrary natural
 * language cannot be validated perfectly; this closes the documented common cases.
 */
export function bindingProblems(
  message,
  { citedViews, packages = [], quotes, rentals, extensionQuote, policy, budget, budgetCheck },
) {
  const problems = [];
  const kinds = { daily: new Set(), hourly: new Set(), deposit: new Set(), rent: new Set() };
  const neutral = new Set(); // figures whose meaning we do not classify (never trigger rejection)
  const owners = new Map(); // amount → views it is an attribute of
  const own = (amount, view) => {
    if (amount === null || amount === undefined) return;
    if (!owners.has(amount)) owners.set(amount, new Set());
    owners.get(amount).add(view.equipment);
  };
  const views = new Map();
  for (const { view, quantity } of citedViews) {
    views.set(view.equipment, view);
    const p = view.pricing;
    for (const q of new Set([1, quantity])) {
      if (p.dailyRate !== null) {
        kinds.daily.add(p.dailyRate * q);
        kinds.rent.add(p.dailyRate * q);
        own(p.dailyRate * q, view);
      }
      if (p.hourlyRate !== null && p.hourlyRate !== undefined) {
        kinds.hourly.add(p.hourlyRate * q);
        kinds.rent.add(p.hourlyRate * q);
        own(p.hourlyRate * q, view);
      }
      if (p.securityDeposit !== null) {
        kinds.deposit.add(p.securityDeposit * q);
        own(p.securityDeposit * q, view);
      }
    }
  }
  for (const p of packages) {
    kinds.daily.add(p.indicativeDailyRateTotal);
    kinds.rent.add(p.indicativeDailyRateTotal);
    kinds.deposit.add(p.securityDepositTotal);
  }
  const quoteValues = new Set();
  for (const q of quotes) {
    kinds.rent.add(q.totals.rentalSubtotal);
    kinds.deposit.add(q.totals.depositTotal);
    const days = Math.max(1, (q.billableHours ?? 24) / 24);
    if (Number.isInteger(q.totals.rentalSubtotal / days))
      kinds.daily.add(q.totals.rentalSubtotal / days);
    for (const l of q.lines) {
      kinds.rent.add(l.rentalCharge);
      kinds.deposit.add(l.deposit);
    }
    collectNumbers({ totals: q.totals, lines: q.lines }, quoteValues);
  }
  for (const r of rentals) {
    collectNumbers(r, neutral);
    if (r.deposit)
      for (const v of Object.values(r.deposit)) if (typeof v === 'number') kinds.deposit.add(v);
  }
  if (extensionQuote) collectNumbers(extensionQuote, neutral);
  if (policy) {
    collectNumbers(policy, neutral);
    if (policy.lateFee?.hourlyFeePerUnit) kinds.hourly.add(policy.lateFee.hourlyFeePerUnit);
  }
  if (budget) neutral.add(budget.amount);
  const c = budgetCheck?.compared;
  if (c) {
    if (c.rentalCharge !== undefined) kinds.rent.add(c.rentalCharge);
    if (c.rentalPerDay !== undefined) {
      kinds.daily.add(c.rentalPerDay);
      kinds.rent.add(c.rentalPerDay);
    }
    if (c.deposit !== undefined) kinds.deposit.add(c.deposit);
    if (c.totalUpfront !== undefined) quoteValues.add(c.totalUpfront);
  }
  const isKind = (amount, kind) => kinds[kind].has(amount);
  const anyOther = (amount, except) =>
    Object.keys(kinds).some((k) => !except.includes(k) && kinds[k].has(amount));

  const text = String(message);
  const mentions = moneyMentionsAt(text).sort((x, y) => x.index - y.index);
  for (const [i, m] of mentions.entries()) {
    const clauseStart = Math.max(
      0,
      ...[...text.slice(0, m.index).matchAll(new RegExp(CLAUSE, 'g'))].map((x) => x.index + 1),
    );
    const nextStop = text.slice(m.end).search(CLAUSE);
    const clauseEnd = nextStop === -1 ? text.length : m.end + nextStop;
    // Live finding (Phase 10C): a label next to one amount can belong to its neighbour
    // ("3,000 PKR per day, with a deposit of 20,000 PKR"), so each window stops at the
    // previous / next amount.
    const prevEnd = i > 0 ? mentions[i - 1].end : 0;
    const nextStart = i + 1 < mentions.length ? mentions[i + 1].index : text.length;
    const before = text.slice(Math.max(clauseStart, prevEnd, m.index - 45), m.index);
    const after = text.slice(m.end, Math.min(clauseEnd, nextStart, m.end + 30));
    const a = m.amount;
    if (neutral.has(a)) continue;
    const label = `Rs ${a.toLocaleString('en-US')}`;

    // Unit binding.
    if (HOURLY_AFTER.test(after) || HOURLY_BEFORE.test(before)) {
      if (!isKind(a, 'hourly') && (isKind(a, 'daily') || isKind(a, 'deposit')))
        problems.push(
          `message: ${label} is not an hourly rate of the cited items — do not present it per hour`,
        );
      continue;
    }
    if (DAILY_AFTER.test(after) || DAILY_BEFORE.test(before)) {
      if (!isKind(a, 'daily') && !quoteValues.has(a) && anyOther(a, ['daily', 'rent']))
        problems.push(
          `message: ${label} is not a daily rate of the cited items — do not present it per day`,
        );
      continue;
    }
    // Meaning binding: the nearest label before the amount, else the first after it.
    const dep = lastIndexOfPattern(before, DEPOSIT_WORDS);
    const rent = lastIndexOfPattern(before, RENT_WORDS);
    let meaning = dep > rent ? 'deposit' : rent > dep ? 'rent' : null;
    if (!meaning) {
      const d2 = after.search(DEPOSIT_WORDS);
      const r2 = after.search(RENT_WORDS);
      if (d2 !== -1 && (r2 === -1 || d2 < r2)) meaning = 'deposit';
      else if (r2 !== -1) meaning = 'rent';
    }
    if (
      meaning === 'deposit' &&
      !isKind(a, 'deposit') &&
      !quoteValues.has(a) &&
      anyOther(a, ['deposit'])
    )
      problems.push(
        `message: ${label} is not a security deposit of the cited items — do not call it a deposit`,
      );
    if (
      meaning === 'rent' &&
      isKind(a, 'deposit') &&
      !isKind(a, 'rent') &&
      !isKind(a, 'daily') &&
      !isKind(a, 'hourly')
    )
      problems.push(`message: ${label} is a refundable deposit, not a rental charge`);
  }

  // Entity binding: in a sentence that precisely names exactly one cited item, an item
  // attribute (rate or deposit) must be that item's — not another cited item's.
  for (const sentence of text.split(/(?<=[.!?\n۔؟])/)) {
    const lower = sentence.toLowerCase();
    const named = [...views.values()].filter((v) => precisely(lower, v));
    if (named.length !== 1) continue;
    const [subject] = named;
    for (const { amount } of moneyMentionsAt(sentence)) {
      const who = owners.get(amount);
      if (!who || who.has(subject.equipment) || quoteValues.has(amount) || neutral.has(amount))
        continue;
      const others = [...who].map((slug) => views.get(slug));
      const otherMentioned = others.some(
        (o) => precisely(lower, o) || (loosely(lower, o) && o.brand !== subject.brand),
      );
      if (!otherMentioned)
        problems.push(
          `message: Rs ${amount.toLocaleString('en-US')} belongs to ${others.map((o) => o.name).join(', ')}, not ${subject.name} — keep each figure with its own item`,
        );
    }
  }
  return [...new Set(problems)];
}

// Negation within a sentence: English, Roman Urdu and Urdu script (نہیں / نہ).
const NEGATED = /\b(?:not|isn't|aren't|nahi|nahin)\b|نہیں|(?:^|\s)نہ(?=\s|$)/i;

const AVAILABILITY_CLAIM =
  /\b(?:is|are|it's|they're)\s+(?:currently\s+)?available\b|\bavailable\s+(?:for|on|during)\s+(?:your|these|those|the)\b|\bavailable\s+(?:hai|hain|he|hy)\b|\bdastiyab\b|دستیاب/i;

/**
 * Phase 10D — narrow factual grounding for two physical properties the Phase 10C
 * live run stated from general knowledge (L-CMP-01 "heavier", L-ESS-01 "no
 * built-in storage"). A claim about weight, or about built-in/internal storage,
 * is accepted only when a cited item's recorded specifications support it.
 * Sentences that say the fact is not recorded / cannot be confirmed are honest
 * and pass. This does not (and cannot) validate arbitrary statements.
 */
const PHYSICAL_CLAIMS = [
  {
    label: 'weight',
    claim: /\b(?:heavier|lighter|heaviest|lightest|weighs|weighing|weight of)\b/i,
    // Only a recorded weight counts (not e.g. a tripod's "Max load 8 kg").
    supported: (view) => view.specifications.some((s) => /weight|mass/i.test(s.key)),
  },
  {
    label: 'built-in storage',
    claim: /\b(?:built[- ]in|in[- ]built|internal|onboard)\s+(?:storage|memory)\b/i,
    supported: (view) =>
      [view.description ?? '', ...view.specifications.map((s) => `${s.key} ${s.value}`)].some(
        (text) =>
          /\b(?:built[- ]in|in[- ]built|internal|onboard)\s+(?:storage|memory)\b/i.test(text),
      ),
  },
];
const UNCERTAIN =
  /\b(?:not (?:recorded|listed|stated|specified|in the catalogue)|(?:can(?:no|')t|unable to) (?:confirm|verify|say)|unknown|no (?:weight|storage) (?:is |was )?(?:recorded|listed))\b/i;

export function unsupportedPhysicalClaims(message, views) {
  const problems = [];
  for (const sentence of String(message).split(/(?<=[.!?\n۔؟])/)) {
    if (UNCERTAIN.test(sentence)) continue;
    for (const rule of PHYSICAL_CLAIMS) {
      if (rule.claim.test(sentence) && !views.some(rule.supported)) {
        problems.push(
          `message: the catalogue records no ${rule.label} for the cited items — do not state it (say it is not recorded instead)`,
        );
      }
    }
  }
  return [...new Set(problems)];
}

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
export async function groundResponse(
  args,
  ctx,
  { selection = null, budget: parsedBudget = null, subjects = [], userText = '' } = {},
) {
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

  // Live finding (catalogue launch): a package returned by searchPackages is as verified as
  // equipment. Models put its slug in `recommendations`; it becomes a view_package action
  // and its totals may be quoted, instead of the whole answer being withheld.
  const knownPackage = (slug) => verified.packages.get(String(slug).toLowerCase());
  const recommendedPackages = new Set();

  const recommendations = a.recommendations
    .map((r) => {
      const pkg = !known(r.equipment) && knownPackage(r.equipment);
      if (pkg) {
        recommendedPackages.add(pkg.package);
        return null;
      }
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

  // Budget from the customer's message (authoritative); the model's only if none was parsed.
  // Batch D: an event plan carries its own backend budget comparison (shown on its card).
  const plan = verified.eventPlan ?? null;
  const budget = plan
    ? null
    : (parsedBudget ?? (a.budget ? { ...a.budget, source: 'model' } : null));
  const budgetCheck = budget
    ? evaluateBudget(budget, {
        quote: bundle?.quote ?? null,
        items: bundle
          ? bundle.items.map((i) => ({ pricing: i.equipment.pricing, quantity: i.quantity }))
          : [],
      })
    : null;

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
    // Batch E: a public WhatsApp sender owns no reservations.
    if (!ctx.user?._id) return null;
    const exists = await Reservation.exists({ customer: ctx.user._id, reference: ref });
    return exists ? ref : null;
  };

  const actions = [];
  const requestedActions = [
    ...a.actions,
    ...[...recommendedPackages].map((slug) => ({ type: 'view_package', package: slug })),
  ];
  for (const action of requestedActions) {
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

  // ---- entity-bound factual validation ---------------------------------------------
  // Facts in the text must belong to what THIS answer cites: its equipment
  // (with quantities), its bundle quote, the cited customer's reservations,
  // the extension quote or the policies it looked up. A number that merely
  // appeared somewhere in a tool result is not enough. (This narrows, but
  // cannot eliminate, natural-language hallucination — see AI-CUSTOMER.md.)
  // The equipment the customer is asking about (page context) is also cited.
  const subjectViews = [...new Set(subjects.map((x) => String(x).toLowerCase()))]
    .map((slug) => ({ view: known(slug), quantity: 1 }))
    .filter((c) => c.view);
  // Phase 10C (live finding): models often name a recommended item only in the text.
  // An item returned by a tool in this request and NAMED in the message is cited too —
  // so its figures are allowed, and bound to it (see bindingProblems below).
  const namedViews = [...verified.equipment.values()]
    .filter((view) => namesOf(view).some((n) => message.toLowerCase().includes(n)))
    .map((view) => ({ view, quantity: 1 }));
  const citedViews = [
    ...subjectViews,
    ...namedViews,
    ...recommendations.map((r) => ({
      view: known(r.equipment.slug),
      quantity: r.equipment.quantity ?? 1,
    })),
    ...(bundle?.items ?? []).map((i) => ({ view: known(i.equipment.slug), quantity: i.quantity })),
    ...(comparison?.items ?? []).map((i) => ({ view: known(i.slug), quantity: 1 })),
    ...alternatives.map((x) => ({ view: known(x.equipment.slug), quantity: 1 })),
    ...missingEssentials
      .filter((m) => m.equipment)
      .map((m) => ({ view: known(m.equipment.slug), quantity: 1 })),
  ].filter((c) => c.view);
  // Batch D: the event plan's listings (rows, package components, alternatives) are cited.
  if (plan) {
    for (const row of plan.items) {
      const add = (slug, quantity) => {
        const view = known(slug);
        if (view) citedViews.push({ view, quantity });
      };
      if (row.kind === 'equipment') add(row.slug, row.quantity);
      for (const c of row.components) add(c.equipment, c.quantity);
      for (const alt of row.alternatives) add(alt.equipment, alt.quantity);
    }
  }
  const planQuotes = plan ? planQuoteFigures(plan) : [];
  const textRefs = [...message.matchAll(/\bRF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}\b/gi)].map((m) =>
    m[0].toUpperCase(),
  );
  for (const ref of textRefs) {
    // A reference the customer typed may be echoed (e.g. "I could not find RF-…");
    // any other reference must be one of their own.
    const typedByCustomer = String(userText).toUpperCase().includes(ref);
    if (!typedByCustomer && !verified.rentals.has(ref) && !(await ownsReference(ref))) {
      problems.push(
        `message: ${ref} is not one of the customer's reservations — do not mention it`,
      );
    }
  }
  const citedRefs = new Set([
    ...actions.map((x) => x.params.reference).filter(Boolean),
    ...(supportEscalation?.reference ? [supportEscalation.reference] : []),
    ...textRefs.filter((ref) => verified.rentals.has(ref)),
  ]);

  const allowed = new Set();
  for (const { view, quantity } of citedViews) {
    const p = view.pricing;
    for (const v of [p.dailyRate, p.hourlyRate, p.securityDeposit]) if (v !== null) allowed.add(v);
    if (quantity > 1) {
      allowed.add(p.dailyRate * quantity);
      allowed.add(p.securityDeposit * quantity);
    }
  }
  const citedSlugs = new Set(citedViews.map((c) => c.view.equipment));
  // Packages this answer cites: recommended, linked, or named in the message. Their
  // sums (as returned by searchPackages) are verified figures of the answer.
  const lowerMessage = message.toLowerCase();
  const citedPackages = [...verified.packages.values()].filter(
    (p) =>
      recommendedPackages.has(p.package) ||
      actions.some((x) => x.params.package === p.package) ||
      (p.name.length >= 4 && lowerMessage.includes(p.name.toLowerCase())),
  );
  const citedPackageSlugs = new Set(citedPackages.map((p) => p.package));
  const citedQuotes = [
    ...(bundle?.quote ? [bundle.quote] : []),
    ...verified.quotes.filter(
      (q) =>
        q.lines.length > 0 &&
        q.lines.every(
          (l) => citedSlugs.has(l.equipment) || (l.package && citedPackageSlugs.has(l.package)),
        ),
    ),
  ];
  for (const p of citedPackages) {
    allowed.add(p.indicativeDailyRateTotal);
    allowed.add(p.securityDepositTotal);
  }
  for (const q of citedQuotes) collectNumbers({ totals: q.totals, lines: q.lines }, allowed);
  for (const ref of citedRefs) {
    const rental = verified.rentals.get(ref);
    if (rental?.data) collectNumbers(rental.data, allowed);
  }
  const extensionQuote =
    [...verified.extensionQuotes].reverse().find((e) => citedRefs.has(e.reference)) ?? null;
  if (extensionQuote) collectNumbers(extensionQuote, allowed);
  if (verified.policy) collectNumbers(verified.policy, allowed);
  if (budget) allowed.add(budget.amount);
  if (budgetCheck?.compared) collectNumbers(budgetCheck.compared, allowed);
  if (plan) collectNumbers(planFigures(plan), allowed);
  for (const amount of moneyMentions(message)) {
    if (!allowed.has(amount)) {
      problems.push(
        `message: the amount ${amount} is not a verified figure of the items, quote or reservation this answer cites`,
      );
    }
  }
  problems.push(
    ...bindingProblems(message, {
      citedViews,
      packages: citedPackages,
      quotes: [...citedQuotes, ...planQuotes],
      rentals: [...citedRefs].map((ref) => verified.rentals.get(ref)?.data).filter(Boolean),
      extensionQuote,
      policy: verified.policy,
      budget: budget ?? (plan?.budget ? { amount: plan.budget.amount } : null),
      budgetCheck,
    }),
  );

  problems.push(
    ...unsupportedPhysicalClaims(
      message,
      citedViews.map((c) => c.view),
    ),
  );

  // Availability claims must be backed by checks of the cited items (or a cited own rental).
  // Phase 10C: a sentence that claims availability AND names items binds the claim to
  // those items — each must have been checked and found available for the period.
  // Negated sentences ("availability has not been checked", "دستیابی چیک نہیں کی گئی")
  // are not claims (Phase 10C: the Urdu form used to reject every honest undated answer).
  const claims = message
    .split(/(?<=[.!?\n۔؟])/)
    .filter((sentence) => AVAILABILITY_CLAIM.test(sentence) && !NEGATED.test(sentence));
  for (const sentence of claims) {
    const lower = sentence.toLowerCase();
    for (const view of new Map(citedViews.map((c) => [c.view.equipment, c.view])).values()) {
      if (!precisely(lower, view) || onlyAsReplaced(lower, view)) continue;
      const status = availabilityFor(verified, view.equipment).status;
      if (status !== 'available')
        problems.push(
          `message: ${view.name} is claimed available but its availability ${status === 'unchecked' ? 'was not checked for specific dates' : 'check says unavailable'}`,
        );
    }
  }
  const structuredViews = citedViews.filter((c) => !namedViews.includes(c));
  if (claims.length) {
    const statuses = (structuredViews.length ? structuredViews : citedViews).map(
      (c) => availabilityFor(verified, c.view.equipment).status,
    );
    const backed =
      (statuses.length > 0 &&
        (structuredViews.length ? statuses.every((s) => s !== 'unchecked') : true) &&
        statuses.some((s) => s === 'available')) ||
      citedRefs.size > 0;
    if (!backed) {
      problems.push(
        'message: availability was claimed for items whose availability was not checked for specific dates',
      );
    }
  }

  // Budget: never "within budget" unless the verified (or labelled preliminary) figure is.
  if (WITHIN_BUDGET_CLAIM.test(message)) {
    const perItemOk =
      !bundle &&
      budget?.per === 'day' &&
      recommendations.length > 0 &&
      recommendations.every(
        (r) => r.equipment.pricing.dailyRate * (r.equipment.quantity ?? 1) <= budget.amount,
      );
    // A plan answer may call the plan within budget only when the backend comparison
    // says so (or its essentials-only variant, when the text is about dropping extras).
    const planOk =
      plan?.budget &&
      (plan.budget.status === 'within' ||
        (plan.budget.essentialsOnly?.status === 'within' && ESSENTIALS_ONLY.test(message)));
    const ok = plan
      ? Boolean(planOk)
      : budgetCheck?.status === 'within' || (!budgetCheck?.compared && perItemOk);
    if (!ok) {
      problems.push(
        budgetCheck?.status === 'exceeds' || (plan?.budget && !planOk)
          ? 'message: the verified combined total exceeds the budget — do not call it within budget'
          : 'message: "within budget" was claimed without a verified comparison of the combined total',
      );
    }
  }

  if (problems.length) return { problems: problems.slice(0, 8) };

  const followUps = a.followUpQuestions.map(sanitizeText).filter(Boolean);
  if (budgetCheck?.needsBasis) {
    followUps.unshift(
      'Is your budget for the rental charge only, or for the total upfront payment including the refundable deposit?',
    );
  }
  if (budgetCheck?.status === 'insufficient_information' && followUps.length === 0) {
    followUps.push(
      'What are your rental dates? Then I can check the exact total against your budget.',
    );
  }

  return {
    response: {
      message,
      language: a.language ?? null,
      recommendations,
      bundle,
      comparison,
      missingEssentials,
      alternatives,
      followUpQuestions: followUps.slice(0, 4),
      actions,
      supportEscalation,
      budget: budgetCheck,
      // Backend-written facts: the authoritative statements shown with the answer.
      facts: buildFacts({ bundle, budgetCheck, citedRefs, verified, extensionQuote }),
      quote: bundle?.quote ?? citedQuotes.at(-1) ?? null,
      extensionQuote,
    },
  };
}

const ESSENTIALS_ONLY = /\b(?:without|remov\w*|drop\w*|skip\w*|optional|essentials? only)\b/i;

/** Quote-like figure sets of an event plan, for the unit/meaning binding checks. */
function planQuoteFigures(plan) {
  const set = (t, lines = []) => ({
    billableHours: plan.period.billableHours,
    totals: {
      rentalSubtotal: t.rentalSubtotal,
      depositTotal: t.depositTotal,
      totalPayable: t.totalPayable,
    },
    lines,
  });
  const out = [
    set(
      plan.totals,
      plan.items.map((r) => ({ rentalCharge: r.rentalCharge, deposit: r.depositTotal })),
    ),
    set(plan.totals.essential),
    set(plan.totals.optional),
  ];
  const e = plan.budget?.essentialsOnly?.compared;
  if (e)
    out.push(
      set({
        rentalSubtotal: e.rentalCharge,
        depositTotal: e.deposit,
        totalPayable: e.totalUpfront,
      }),
    );
  for (const row of plan.items)
    for (const alt of row.alternatives)
      out.push(
        set({
          rentalSubtotal: alt.rentalCharge,
          depositTotal: alt.depositTotal,
          totalPayable: alt.rentalCharge + alt.depositTotal,
        }),
      );
  return out;
}

const rsFmt = (n) => `Rs ${Number(n).toLocaleString('en-US')}`;

/** Customer-facing statements generated from verified data only. */
function buildFacts({ bundle, budgetCheck, citedRefs, verified, extensionQuote }) {
  const facts = [];
  if (bundle?.quote) {
    const t = bundle.quote.totals;
    facts.push({
      kind: 'quote',
      text: `Quote for ${bundle.quote.period ?? 'the selected period'}: rental ${rsFmt(t.rentalSubtotal)}, refundable deposit ${rsFmt(t.depositTotal)}, total upfront ${rsFmt(t.totalPayable)}.`,
    });
  } else if (bundle) {
    facts.push({
      kind: 'quote',
      text: 'No rental dates yet — this bundle has not been quoted; prices shown are daily rates.',
    });
  }
  const budgetText = budgetFact(budgetCheck);
  if (budgetText) facts.push({ kind: 'budget', text: budgetText });
  for (const ref of citedRefs) {
    const d = verified.rentals.get(ref)?.data;
    if (!d) continue;
    facts.push({
      kind: 'reservation',
      reference: ref,
      text: `${ref}: ${d.status.replaceAll('_', ' ')}; pickup ${d.pickupTime}; return by ${d.returnTime}; balance ${rsFmt(d.balance)}; deposit held ${rsFmt(d.deposit.held)} of ${rsFmt(d.deposit.required)} required.`,
    });
  }
  if (extensionQuote) {
    facts.push({
      kind: 'extension',
      text: `Extension quote for ${extensionQuote.reference} to ${extensionQuote.newReturnTime}: ${rsFmt(extensionQuote.totalCharge)} extra${extensionQuote.available ? '' : ' — not available for that time'}. Not requested yet.`,
    });
  }
  return facts;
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
