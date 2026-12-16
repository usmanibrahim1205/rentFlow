import { PAGE_CONTEXT_MARKER } from './pageContext.js';

/**
 * DETERMINISTIC MOCK for Flo for Business — development and automated tests only
 * (AI_PROVIDER=mock outside production). Never presented as real AI. It routes the vendor's
 * question by keywords (English and Roman Urdu) to the real read-only business tools, then
 * answers ONLY with figures the tools returned, through the same `respond` validation as Gemini.
 */

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const MONTH_RX = new RegExp(
  `\\b(${MONTHS.map((m) => `${m}|${m.slice(0, 3)}`).join('|')})\\b`,
  'gi',
);

let seq = 0;
const call = (name, args = {}) => ({ id: `bm-${name}-${(seq += 1)}`, name, args });
const fmtRs = (n) => `Rs ${Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

export function detectLanguage(text) {
  if (/[؀-ۿ]/.test(text)) return 'ur';
  if (
    /\b(kya|hai|hain|mera|meri|mere|kitna|kitni|kitne|kal|aaj|dikhao|batao|bataen|bataein|kaun|kon|sabse|zyada|pichle|pichla|is mahine|kaisa|kaisi|chal raha|karo|kar do|wala|wali)\b/i.test(
      text,
    )
  )
    return 'roman_ur';
  return 'en';
}

/** The analytical context of the latest earlier answer ([context …] digest). */
function previousContext(history) {
  const last = [...history]
    .reverse()
    .find((t) => t.role === 'model' && t.text?.includes('[context of this answer'));
  if (!last) return null;
  const preset = last.text.match(/preset (\w+)/)?.[1] ?? null;
  const range = last.text.match(/period: [^(]*\((\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/);
  const topic = last.text.match(/topic: ([^;\]]+)/)?.[1]?.trim() ?? null;
  return { preset, from: range?.[1] ?? null, to: range?.[2] ?? null, topic };
}

export function parsePeriod(text, now = new Date()) {
  const t = text.toLowerCase();
  if (/\b(today|aaj)\b/.test(t)) return { preset: 'today' };
  if (/\byesterday\b/.test(t)) return { preset: 'yesterday' };
  if (/\b(this week|is hafte)\b/.test(t)) return { preset: 'this_week' };
  if (/\b(last week|pichle hafte)\b/.test(t)) return { preset: 'last_week' };
  if (/\blast 30 days\b/.test(t)) return { preset: 'last_30_days' };
  if (/\blast 7 days\b/.test(t)) return { preset: 'last_7_days' };
  if (/\blast 90 days\b/.test(t)) return { preset: 'last_90_days' };
  if (/\b(this year|is saal)\b/.test(t)) return { preset: 'this_year' };
  if (/\b(last year|pichle saal)\b/.test(t)) return { preset: 'last_year' };
  const months = [...t.matchAll(MONTH_RX)].map((m) =>
    MONTHS.findIndex((n) => n.startsWith(m[1].slice(0, 3))),
  );
  if (months.length) {
    const year = Number(
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric' }).format(now),
    );
    const current =
      Number(
        new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', month: 'numeric' }).format(
          now,
        ),
      ) - 1;
    const y = months[0] > current ? year - 1 : year;
    return { preset: 'month', month: `${y}-${String(months[0] + 1).padStart(2, '0')}` };
  }
  if (/\b(last month|pichle mahine|pichla mahina|previous month)\b/.test(t))
    return { preset: 'last_month' };
  if (/\b(this month|is mahine|is mahina|month)\b/.test(t)) return { preset: 'this_month' };
  return null;
}

const MANUAL = [
  [/\bcancel\b/i, 'cancel_rental'],
  [/\brefund\b/i, 'record_payment_or_deposit'],
  [/\b(check ?out|hand ?over)\b/i, 'checkout_or_return'],
];

const singular = (w) =>
  w
    .trim()
    .replace(/ies$/i, 'y')
    .replace(/(?<!s)s$/i, '');
const amountIn = (t) => {
  const m = t.match(/\brs\.?\s*([\d,]+)|\b([\d,]{3,})\s*(?:rs|rupees)\b/i);
  return m ? Number((m[1] ?? m[2]).replace(/,/g, '')) : undefined;
};

/** Batch AI-3: the action requests the deterministic mock understands (prepare tools only). */
/** Batch AI-4: package-builder phrasings (checked before the AI-3 action phrasings). */
function planPackageBuild(text) {
  // Batch AI-4: package builder (event requirements, no explicit equipment list).
  const build = text.match(
    /\b(?:create|build|prepare|make|suggest)\s+(?:an?\s+)?(.{2,60}?)\s+package\b(?!\s+(?:called|named))(.*)$/i,
  );
  if (build && !/\bpackage\s+(?:called|named)\b/i.test(text)) {
    const rest = build[2] ?? '';
    const guests = rest.match(/(\d[\d,]*)\s*(?:guests|people|persons|attendees|students)/i);
    const budget = rest.match(/(?:rs\.?|pkr)\s*([\d,]+)/i);
    const requirements = [
      ...(/\b(affordable|cheap|budget)\b/i.test(text) ? ['affordable'] : []),
      ...(/\bprofessional\b/i.test(text) ? ['professional'] : []),
      ...[
        ...rest.matchAll(
          /\b(?:with|including|plus)\s+(?:an?\s+)?([a-z ]{3,30}?)(?=,|\.|\s+and\s|\s+within|$)/gi,
        ),
      ].map((m) => m[1].trim()),
      ...[...rest.matchAll(/\b(?:no|without)\s+([a-z ]{3,30}?)(?=,|\.|\s+and\s|$)/gi)].map(
        (m) => `no ${m[1].trim()}`,
      ),
    ];
    return [
      call('buildPackageDraft', {
        eventType:
          build[1].replace(/\b(affordable|professional|cheap|an?|the)\b/gi, '').trim() || build[1],
        ...(guests && { guestCount: Number(guests[1].replace(/,/g, '')) }),
        ...(budget && { budget: Number(budget[1].replace(/,/g, '')) }),
        ...(requirements.length && { requirements }),
      }),
    ];
  }
  const refineBudget = text.match(
    /\b(?:reduce|lower|change|set)\s+(?:the\s+)?budget\s+to\s+(?:rs\.?|pkr)?\s*([\d,]+)/i,
  );
  if (refineBudget)
    return [
      call('buildPackageDraft', {
        refine: true,
        budget: Number(refineBudget[1].replace(/,/g, '')),
      }),
    ];
  const refineAdd = text.match(
    /^\s*(?:also\s+)?add\s+(\d+)\s+(.+?)\s+to\s+the\s+(?:package\s+)?draft\s*\.?$/i,
  );
  if (refineAdd)
    return [
      call('buildPackageDraft', {
        refine: true,
        add: [{ equipment: refineAdd[2].trim(), quantity: Number(refineAdd[1]) }],
      }),
    ];
  const refineRemove = text.match(
    /^\s*remove\s+(?:the\s+)?(.+?)\s+from\s+the\s+(?:package\s+)?draft\s*\.?$/i,
  );
  if (refineRemove)
    return [call('buildPackageDraft', { refine: true, remove: [refineRemove[1].trim()] })];
  const refineQty = text.match(
    /^\s*(?:make|set)\s+(?:the\s+)?(.+?)\s+(?:quantity\s+)?(?:to\s+)?(\d+)\s+in\s+the\s+(?:package\s+)?draft\s*\.?$/i,
  );
  if (refineQty)
    return [
      call('buildPackageDraft', {
        refine: true,
        setQuantities: [{ equipment: refineQty[1].trim(), quantity: Number(refineQty[2]) }],
      }),
    ];
  const rename = text.match(
    /^\s*rename\s+the\s+(?:package\s+)?draft\s+(?:to\s+)?"?([^"]{2,120}?)"?\s*\.?$/i,
  );
  if (rename) return [call('buildPackageDraft', { refine: true, name: rename[1].trim() })];
  return null;
}

export function planActionCalls(text, currentReference) {
  const built = planPackageBuild(text);
  if (built) return built;
  const t = text.toLowerCase();
  const ref = text.match(/\bRF-[A-Z0-9]{6}\b/i)?.[0]?.toUpperCase() ?? currentReference;
  const reason = text.match(/\b(?:because|reason:?)\s+(.{3,200})$/i)?.[1]?.trim();
  if (/\bunprepared\b|\bstill (?:to|not) (?:be )?prepared\b|\bnot prepared yet\b/.test(t))
    return [call('preparationStatus', ref ? { reference: ref } : { day: 'tomorrow' })];
  if (/\bprepar/.test(t) && /\b(mark|set|prepare)\b/.test(t)) {
    const units = [...text.matchAll(/\b(?:unit|units)\s+([A-Z0-9-]{2,20})\b/gi)].map((m) => m[1]);
    const day = /\btomorrow|kal\b/.test(t)
      ? 'tomorrow'
      : /\btoday|aaj\b/.test(t)
        ? 'today'
        : undefined;
    const search = !ref
      ? text.match(
          /\b(?:assigned to|for)\s+(?:tomorrow's|today's|the)?\s*([a-z ]{3,40}?)(?:\s+(?:as|rental|event))?\s*(?:prepared)?\s*$/i,
        )?.[1]
      : undefined;
    return [
      call('preparePreparation', {
        ...(ref ? { reference: ref } : { ...(search && { search }), ...(day && { day }) }),
        ...(units.length && !/\ball\b/.test(t) ? { units } : { all: true }),
      }),
    ];
  }
  if (/\bextension\b/.test(t) && ref && /\b(approve|accept|reject|decline)\b/.test(t))
    return [
      call('prepareExtensionDecision', {
        reference: ref,
        decision: /\b(reject|decline)\b/.test(t) ? 'reject' : 'approve',
        ...(reason && { reason }),
      }),
    ];
  if (ref && /\b(approve|accept|manzoor)\b/.test(t))
    return [call('prepareRentalDecision', { reference: ref, decision: 'approve' })];
  if (ref && /\b(reject|decline|radd)\b/.test(t))
    return [
      call('prepareRentalDecision', {
        reference: ref,
        decision: 'reject',
        ...(reason && { reason }),
      }),
    ];
  const price = text.match(
    /\b(daily (?:rental )?price|price|deposit)\s+of\s+(.+?)\s+to\s+(?:rs\.?\s*)?([\d,]+)/i,
  );
  if (price) {
    const n = Number(price[3].replace(/,/g, ''));
    return [
      call('preparePriceChange', {
        equipment: price[2].trim(),
        ...(/deposit/i.test(price[1]) ? { securityDeposit: n } : { dailyRate: n }),
      }),
    ];
  }
  if (/\b(record|received?|got)\b/.test(t) && /\b(payment|paid|deposit)\b/.test(t) && ref) {
    const method = /\bbank\b/.test(t)
      ? 'bank_transfer'
      : /\bcard\b/.test(t)
        ? 'card_terminal'
        : /\b(easypaisa|jazzcash|wallet)\b/.test(t)
          ? 'mobile_wallet'
          : /\bcash\b/.test(t)
            ? 'cash'
            : undefined;
    const amount = amountIn(text);
    return [
      call('preparePaymentRecord', {
        reference: ref,
        ...(amount && { amount }),
        ...(method && { method }),
        ...(/\bdeposit\b/.test(t) && { type: 'deposit_collected' }),
      }),
    ];
  }
  const reminder = t.match(/\b(pickup|return|payment|overdue)\s+reminder\b/)?.[1];
  if (reminder && ref) return [call('prepareReminder', { reference: ref, reminder })];
  const maint = text.match(
    /\b(?:move|send|put)\s+(?:unit\s+)?([A-Z0-9-]{2,20})\s+(?:to|into|in)\s+maintenance(?:\s+(?:because|reason:?)\s+(.+))?/i,
  );
  if (maint)
    return [
      call('prepareInventoryChange', {
        action: 'to_maintenance',
        unit: maint[1],
        ...(maint[2] && { fault: maint[2].trim() }),
      }),
    ];
  const pkg = text.match(
    /\bcreate (?:a )?package\s+(?:called|named)\s+"?([^"]+?)"?\s+with\s+(.+)$/i,
  );
  if (pkg) {
    const components = [...pkg[2].matchAll(/(\d+)\s+([a-z][a-z0-9 -]*?)(?=,|\s+and\s|\.|$)/gi)].map(
      (m) => ({
        equipment: m[2].trim().split(/\s+/).map(singular).join(' '),
        quantity: Number(m[1]),
      }),
    );
    return [call('preparePackage', { mode: 'create', name: pkg[1].trim(), components })];
  }
  return null;
}

const PAGE_PERIODS = {
  '7d': 'last_7_days',
  '30d': 'last_30_days',
  '90d': 'last_90_days',
  month: 'this_month',
};

function pagePeriod(text, now, filters = {}) {
  const explicit = parsePeriod(text, now);
  if (explicit) return explicit;
  if (!/\b(this period|this date range)\b/i.test(text)) return undefined;
  const preset = filters.period ?? filters.preset;
  if (preset === 'custom' && filters.from && filters.to)
    return { preset, from: filters.from, to: filters.to };
  return Object.hasOwn(PAGE_PERIODS, preset) ? { preset: PAGE_PERIODS[preset] } : undefined;
}

function planContextCalls(text, now, page) {
  const selectors = page?.selectors ?? {};
  const t = text.toLowerCase();
  const explicitRental = /\bRF-[A-Z0-9]{6}\b/i.test(text);
  const currentRental =
    !explicitRental &&
    /\b(this (rental|reservation|customer|booking)|all remaining eligible units)\b/i.test(text);
  const reference = currentRental ? selectors.reference : undefined;
  const period = pagePeriod(text, now, page?.filters);
  if (reference) {
    if (/\bthis customer\b/i.test(text)) {
      return selectors.customerRentalReference
        ? [call('customerLookup', { query: selectors.customerRentalReference })]
        : [call('respond', { message: 'Which customer do you mean?' })];
    }
    const action = planActionCalls(text, reference);
    if (action) return action;
    if (/\b(payment|outstanding|balance|deposit)\b/i.test(text))
      return [call('rentalFinancials', { reference })];
    if (/\b(prepar\w*|pickup)\b/i.test(text)) return [call('preparationStatus', { reference })];
    return [call('rentalDetails', { reference })];
  }
  if (/\bthis equipment\b/.test(t) && selectors.equipment) {
    const args = { equipment: selectors.equipment, ...(period && { period }) };
    return [
      call(/utili[sz]|idle|used/.test(t) ? 'equipmentUtilization' : 'equipmentDetails', args),
    ];
  }
  if (/\bthis unit\b/.test(t) && selectors.assetCode)
    return [call('unitDetails', { assetCode: selectors.assetCode })];
  if (/\bthis package\b/.test(t) && selectors.package)
    return [call('packageDetails', { package: selectors.package })];
  if (
    /\bthis review\b/.test(t) &&
    selectors.selectedReview &&
    /\b(reply|respond|response)\b/.test(t)
  )
    return [call('prepareReviewReply', { selectedReview: true })];
  if (currentRental || /\bthis (equipment|unit|package|review)\b/.test(t)) {
    return [
      call('respond', {
        message: 'Which record do you mean? Open the record or give me its name or reference.',
      }),
    ];
  }
  return null;
}

/** First round: which read-only tools answer the question. */
export function planCalls(text, history = [], now = new Date(), page = null) {
  const contextual = planContextCalls(text, now, page);
  if (contextual) return contextual;
  const t = text.toLowerCase();
  const ref = text.match(/\bRF-[A-Z0-9]{6}\b/i)?.[0]?.toUpperCase();
  const period = pagePeriod(text, now, page?.filters);
  const prev = previousContext(history);
  const withPeriod = (args, p = period) => (p ? { ...args, period: p } : args);
  const actions = planActionCalls(text);
  if (actions?.length) return actions;
  // Batch AI-4: briefing and inventory intelligence.
  if (/\b(brief(?:ing)? me|daily briefing|morning briefing|focus on today)\b/.test(t))
    return [call('dailyBriefing', {})];
  if (/\binventory (?:insights?|intelligence)\b|\bidle (?:equipment|inventory)\b/.test(t))
    return [
      call('inventoryInsights', { period: /90 days/.test(t) ? 'last_90_days' : 'last_30_days' }),
    ];
  const manual = MANUAL.find(([rx]) => rx.test(text));
  if (manual && !/\b(how many|kitne|kitni|show|list|which)\b/i.test(text)) {
    return [call('manualWorkflow', { action: manual[1], ...(ref && { reference: ref }) })];
  }
  if (ref)
    return [
      call('rentalDetails', { reference: ref }),
      call('rentalFinancials', { reference: ref }),
    ];
  if (/\b(compare|comparison|muqabla|vs\.?|versus)\b/.test(t)) {
    const base =
      prev?.preset && prev.preset !== 'month' && prev.preset !== 'custom'
        ? { preset: prev.preset }
        : prev?.from
          ? { preset: 'custom', from: prev.from, to: prev.to }
          : { preset: 'this_month' };
    const target = period ?? { preset: 'last_month' };
    const current = period && /\bwith\b/.test(t) ? base : (period ?? base);
    return [
      call('revenueSummary', {
        period: current,
        compareWith: target === current ? { preset: 'last_month' } : target,
      }),
    ];
  }
  if (
    /\b(attention|urgent|needs?|zaroori|dhyan)\b/.test(t) ||
    (/\b(today|aaj)\b/.test(t) && !/revenue|kamai|earn/.test(t))
  )
    return [call('needsAttention')];
  if (/\b(pickups?|collect(ion)?s?)\b/.test(t))
    return [
      call('rentalSchedule', {
        kind: 'pickups',
        day: /\b(tomorrow|kal)\b/.test(t) ? 'tomorrow' : 'today',
      }),
    ];
  if (/\breturns?\b|\bwapsi\b/.test(t))
    return [
      call('rentalSchedule', {
        kind: 'returns',
        day: /\b(tomorrow|kal)\b/.test(t) ? 'tomorrow' : 'today',
      }),
    ];
  if (/\bprepar/.test(t))
    return [
      call('rentalSchedule', {
        kind: 'preparation',
        day: /\b(tomorrow|kal)\b/.test(t) ? 'tomorrow' : 'today',
      }),
    ];
  if (/\b(scheduled|schedule)\b/.test(t) && /\b(tomorrow|kal)\b/.test(t))
    return [
      call('rentalSchedule', { kind: 'pickups', day: 'tomorrow' }),
      call('rentalSchedule', { kind: 'returns', day: 'tomorrow' }),
    ];
  if (/\boverdue\b|\blate\b/.test(t)) return [call('listRentals', { status: 'overdue' })];
  if (/\bextension/.test(t)) return [call('extensionRequests', {})];
  if (/\bpending\b|\brequests?\b/.test(t)) return [call('listRentals', { status: 'pending' })];
  if (/\b(outstanding|unpaid|udhaar|udhar|baqaya|baaki|dues?)\b/.test(t))
    return [call('payments', { view: 'outstanding_rentals' })];
  if (/\bdeposits?\b|zamanat/.test(t)) return [call('payments', withPeriod({ view: 'deposits' }))];
  if (/\bpayments?\b|\breceived\b/.test(t))
    return [call('payments', withPeriod({ view: 'received' }))];
  if (/\b(break (it|that|this) down|breakdown|by category|categories|category)\b/.test(t)) {
    const p =
      period ??
      (prev?.preset && prev.preset !== 'month' && prev.preset !== 'custom'
        ? { preset: prev.preset }
        : prev?.from
          ? { preset: 'custom', from: prev.from, to: prev.to }
          : null);
    return [call('revenueBreakdown', withPeriod({ by: 'category' }, p))];
  }
  if (/\b(underutili[sz]ed|idle|least used|unused)\b/.test(t))
    return [call('equipmentUtilization', withPeriod({ view: 'underutilized' }))];
  if (/\butili[sz]ation\b/.test(t))
    return [call('equipmentUtilization', withPeriod({ view: 'top' }))];
  if (
    /\b(most|top|best|highest|sabse)\b/.test(t) &&
    /\b(equipment|item|camera|gear|revenue|earn|zyada|kamai)\b/.test(t)
  )
    return [call('revenueBreakdown', withPeriod({ by: 'equipment', order: 'top' }))];
  if (/\bnever rented\b|\bpackages?\b/.test(t)) return [call('packagePerformance', withPeriod({}))];
  if (/\bcustomers?\b|\bclients?\b/.test(t)) {
    const name = text.match(/\bcustomer (?:named |called )?([A-Z][a-z]+(?: [A-Z][a-z]+)?)/)?.[1];
    if (name) return [call('customerLookup', { query: name })];
    return [call('customerStats', withPeriod({}))];
  }
  if (/\breviews?\b|\bratings?\b|\bfeedback\b/.test(t))
    return [call('reviewSummary', withPeriod({}))];
  if (/\b(notifications?|whatsapp|emails?|messages?|support|chatwoot)\b/.test(t))
    return [call('communicationStatus', withPeriod({}))];
  if (/\b(inventory|stock|units?|available|availability)\b/.test(t))
    return [call('inventoryStatus', {})];
  if (/\btrend\b|\bover time\b/.test(t)) return [call('revenueTrend', withPeriod({}))];
  return [call('revenueSummary', withPeriod({}))];
}

const L = {
  en: {
    figures: (label) => `Here are the figures from your records for ${label}.`,
    records: 'Here is what your records show.',
    revenue: (label, v) => `Rental revenue for ${label} is ${fmtRs(v)}.`,
    previous: (label, v) => `For ${label} it was ${fmtRs(v)}.`,
    cash: (v) => `Cash collected: ${fmtRs(v)}.`,
    deposits: (v) => `Refundable deposits held are ${fmtRs(v)} and are not counted as revenue.`,
    manual:
      'Flo for Business cannot prepare that change, so nothing was changed. You can do it yourself on the page linked below.',
    card: (title, button) =>
      `${title}: review the card below and press "${button}" if it is right. Nothing has changed yet.`,
    missing: (what) => `I need a few more details before I can prepare this: ${what}.`,
    clarify: (names) => `Several records match: ${names}. Which one did you mean?`,
    notFound: 'I could not find a matching record. Check the name or reference and try again.',
    failed: 'I could not get that from your records. Please try again.',
    followUps: [
      'Compare with last month',
      'Which equipment earned the most?',
      'What needs my attention today?',
    ],
  },
  roman_ur: {
    figures: (label) => `${label} ke records ke mutabiq figures yeh hain.`,
    records: 'Aap ke records yeh batate hain.',
    revenue: (label, v) => `${label} ki rental revenue ${fmtRs(v)} hai.`,
    previous: (label, v) => `${label} mein yeh ${fmtRs(v)} thi.`,
    cash: (v) => `Cash collect hua: ${fmtRs(v)}.`,
    deposits: (v) => `Refundable deposits ${fmtRs(v)} hain, yeh revenue mein shamil nahi.`,
    manual:
      'Flo for Business yeh change tayyar nahi kar sakta, is liye kuch change nahi hua. Neeche diye gaye page par aap khud kar sakte hain.',
    card: (title, button) =>
      `${title}: neeche card check karein aur theek ho to "${button}" dabayen. Abhi kuch change nahi hua.`,
    missing: (what) => `Yeh tayyar karne se pehle mujhe yeh maloomat chahiye: ${what}.`,
    clarify: (names) => `Kai records milte hain: ${names}. Aap kaun sa poochna chahte hain?`,
    notFound: 'Koi matching record nahi mila. Naam ya reference check kar ke dobara try karein.',
    failed: 'Records se yeh maloom nahi ho saka. Dobara try karein.',
    followUps: [
      'Pichle mahine se compare karo',
      'Sabse zyada kamai kis equipment se hui?',
      'Aaj kya zaroori hai?',
    ],
  },
};
L.ur = { ...L.roman_ur };

/** Second round: a grounded answer from the tool results only. */
export function composeAnswer(results, lang) {
  const s = L[lang] ?? L.en;
  const lines = [];
  for (const { name, response } of results) {
    if (!response?.ok) {
      lines.push(response?.error?.code === 'NOT_FOUND' ? s.notFound : s.failed);
      continue;
    }
    const d = response.data ?? {};
    if (name === 'manualWorkflow') lines.push(s.manual);
    else if (d.prepared) lines.push(s.card(d.card.title, d.button));
    else if (
      name === 'prepareReviewReply' &&
      d.review &&
      results.some((r) => r.response?.data?.prepared)
    )
      continue;
    else if (d.missingInformation)
      lines.push(s.missing([].concat(d.missingInformation).join(', ')));
    else if (d.notPossible) lines.push(d.message);
    else if (d.needsClarification)
      lines.push(
        s.clarify(
          (d.matches ?? [])
            .map((m) => m.name ?? m.reference)
            .slice(0, 4)
            .join(', '),
        ),
      );
    else if (d.notFound) lines.push(s.notFound);
    else if (name === 'revenueSummary' && d.current) {
      lines.push(s.revenue(d.period.label, d.current.rentalRevenue));
      if (d.period.comparedWith && d.previous)
        lines.push(s.previous(d.period.comparedWith.label, d.previous.rentalRevenue));
      lines.push(s.cash(d.current.cashCollected));
      if (d.current.depositsHeldAtEnd) lines.push(s.deposits(d.current.depositsHeldAtEnd));
    } else if (name === 'preparationStatus' && typeof d.readyForPickup === 'boolean') {
      lines.push(
        d.readyForPickup
          ? 'This rental is ready for pickup.'
          : 'This rental is still being prepared.',
      );
    } else if (name === 'equipmentUtilization' && d.equipment && d.period?.label) {
      lines.push(
        d.underutilized === null
          ? `No in-service hours were recorded for ${d.period.label}.`
          : `Utilization for ${d.period.label} was ${d.item.utilizationPercent}%. ${d.underutilized ? 'This equipment is underutilized.' : 'This equipment is above the underutilization threshold.'}`,
      );
    } else if (d.period?.label) lines.push(s.figures(d.period.label));
    else lines.push(s.records);
  }
  return {
    message: [...new Set(lines)].join(' '),
    language: lang === 'ur' ? 'ur' : lang,
    // Analytics suggestions make no sense under a confirmation card or an action question.
    followUps: results.some(({ name }) => /^prepare[A-Z]/.test(name))
      ? []
      : s.followUps.slice(0, 2),
  };
}

export function createBusinessMockProvider({
  model = 'rentflow-business-mock-1',
  now = () => new Date(),
} = {}) {
  return {
    kind: 'mock',
    model,
    describe: () => ({
      provider: 'mock',
      model,
      state: 'mock',
      detail:
        'Deterministic Flo for Business test assistant (AI_PROVIDER=mock). Not a real AI model.',
    }),
    async generate({ system, turns, signal }) {
      if (signal?.aborted)
        throw Object.assign(new Error('cancelled'), { name: 'AiProviderError', code: 'CANCELLED' });
      let lastUser = -1;
      turns.forEach((turn, i) => {
        if (turn.role === 'user') lastUser = i;
      });
      const text = turns[lastUser]?.text ?? '';
      const pageLine = system?.split(PAGE_CONTEXT_MARKER).slice(1).at(-1)?.split('\n')[0];
      let page;
      if (pageLine) {
        try {
          page = JSON.parse(pageLine);
        } catch {
          // An earlier conversation summary can mention the marker as ordinary text.
        }
      }
      const lang = detectLanguage(text);
      const results = [];
      let rejected = false;
      for (const turn of turns.slice(lastUser + 1)) {
        if (turn.role !== 'tool') continue;
        for (const r of turn.results) {
          if (r.name === 'respond') rejected = true;
          else results.push(r);
        }
      }
      let calls;
      if (rejected)
        calls = [call('respond', { message: L[lang]?.failed ?? L.en.failed, language: lang })];
      else if (
        results.length === 1 &&
        page?.selectors?.selectedReview &&
        results[0].name === 'prepareReviewReply' &&
        results[0].response?.data?.review
      ) {
        const positive = results[0].response.data.review.rating >= 4;
        const reply = positive
          ? 'Thank you for taking the time to share your experience. We appreciate your feedback.'
          : 'Thank you for letting us know about your experience. We appreciate the feedback and would welcome a chance to discuss it with you.';
        calls = [call('prepareReviewReply', { selectedReview: true, reply })];
      } else if (results.length) calls = [call('respond', composeAnswer(results, lang))];
      else calls = planCalls(text, turns.slice(0, lastUser), now(), page);
      return {
        calls,
        text: '',
        raw: null,
        finishReason: 'STOP',
        model,
        attempts: 1,
        usage: { inputTokens: null, outputTokens: null, totalTokens: null },
      };
    },
  };
}
