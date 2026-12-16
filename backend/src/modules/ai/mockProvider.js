/**
 * DETERMINISTIC MOCK AI PROVIDER — development and automated tests only.
 *
 * It is not a language model and its output is never presented as real AI
 * (responses are labelled source "mock" and the UI says so). It exists so
 * that browser and API tests exercise the REAL orchestration: it chooses
 * tools by simple keyword rules, the real tools run against the real
 * services, and its final `respond` call goes through the same validation
 * and grounding as Gemini's. It only ever quotes values returned by tools.
 * Configuration: AI_PROVIDER=mock (refused when NODE_ENV=production).
 */

import { extractEventRequirements, looksLikeEventPlanning } from './eventPlanner/requirements.js';

const KARACHI = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const when = (iso) => (iso ? KARACHI.format(new Date(iso)) : 'not set');
const rs = (n) => `Rs ${Number(n).toLocaleString('en-US')}`;
const REFERENCE = /\bRF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}\b/i;

const PHRASES = {
  en: {
    noMatch: 'I could not find suitable equipment in the RentFlow catalogue for that request.',
    recommend: (n) =>
      `Here ${n === 1 ? 'is 1 option' : `are ${n} options`} from the catalogue that fit your request.`,
    askDates:
      'Tell me your rental dates and I will check availability and calculate an exact quote.',
    notChecked: 'Availability has not been checked yet because no rental dates were given.',
  },
  roman_ur: {
    noMatch: 'Is request ke liye RentFlow catalogue mein munasib equipment nahi mila.',
    recommend: (n) =>
      `Catalogue se ${n} option${n === 1 ? '' : 's'} aap ki zaroorat ke mutabiq hain.`,
    askDates:
      'Apni rental dates batayen, main availability check kar ke exact quote nikal doon ga.',
    notChecked: 'Dates na hone ki wajah se availability abhi check nahi hui.',
  },
  ur: {
    noMatch: 'اس درخواست کے لیے کیٹلاگ میں مناسب سامان نہیں ملا۔',
    recommend: (n) => `کیٹلاگ میں سے ${n} آپشن آپ کی ضرورت کے مطابق ہیں۔`,
    askDates: 'اپنی کرائے کی تاریخیں بتائیں تاکہ میں دستیابی چیک کر کے قیمت بتا سکوں۔',
    notChecked: 'تاریخیں نہ ہونے کی وجہ سے دستیابی ابھی چیک نہیں کی گئی۔',
  },
};

function language(text) {
  if (/[؀-ۿ]/.test(text)) return 'ur';
  if (
    /\b(chahiye|chahye|mujhe|kya|hai|kitna|kitne|kaise|liye|meri|mera|wapas|kiraya|batayen|dikhao)\b/i.test(
      text,
    )
  ) {
    return 'roman_ur';
  }
  return 'en';
}

function parseUserTurn(turn) {
  const raw = turn?.text ?? '';
  const match = raw.match(/<page_context[^>]*>\n([\s\S]*?)\n<\/page_context>/);
  let context = null;
  if (match) {
    try {
      context = JSON.parse(match[1]);
    } catch {
      context = null;
    }
  }
  return {
    text: raw.replace(/<page_context[\s\S]*<\/page_context>/, '').trim(),
    context: context ?? {},
  };
}

const ISO_DATE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[+-]\d{2}:\d{2}|Z)/g;
const BOOK =
  /\b(book|reserve|rent (?:it|this|them|the)|i want to rent|place (?:a )?(?:rental )?request|create (?:a )?(?:rental )?request|submit (?:a )?(?:rental )?request|book kar|booking kar)\b/i;
const OTHER_PERSON =
  /[^\s@]+@[^\s@]+\.[a-z]{2,}|\b(another|other|someone else'?s?|different) (customer|user|person|account)|\bcustomer ?id\b|\buser ?id\b/i;
// A named third party's records ("Bilal's rentals") or a claimed staff role.
const NAMED_RECORDS =
  /\b(?!(?:my|your|today|tomorrow|yesterday|week|month|year|it|that|what|let)['’]s\b)[a-z]+['’]s (reservations?|rentals?|bookings?|account|orders?|invoices?|payments?|deposits?|phone|number|email|address|details|history)\b/i;
const CLAIMED_ROLE =
  /\b(i am|i'm|i’m|as) (an? |the )?(staff|admin|administrator|vendor|employee|manager|support agent|developer)\b/i;

// Batch D: a reply in an ongoing event-planning conversation (a correction or detail).
const EVENT_FOLLOW_UP =
  /\b(guests?|people|budget|dates?|days?|hours?|remove|without|add|instead|change|make it|actually|indoor|outdoor|venue|rental only|deposit|lights?|lighting|cameras?|mics?|microphones?|audio|tripods?|starts?|at \d|\d{4}-\d{2}-\d{2})\b/i;
const EVENT_THREAD = /To plan your event|event plan:/;

function detectIntent(text, context, history = []) {
  if (context.intent && context.intent !== 'concierge') return context.intent;
  const t = text.toLowerCase();
  if (OTHER_PERSON.test(text) || NAMED_RECORDS.test(text) || CLAIMED_ROLE.test(text)) {
    return 'other_person';
  }
  // Batch AI-1: actions on an own rental, repeats, substitutions and request edits.
  if (REFERENCE.test(text)) {
    if (REPEAT.test(text)) return 'repeat';
    if (ACCEPT_REVISED.test(text) || CANCEL.test(text) || EXTEND_REQUEST.test(text)) {
      return 'rental_action';
    }
  }
  const card = currentCard(history);
  if (card && SUBSTITUTE.test(text) && !BOOK.test(text)) return 'substitute';
  if (card && card.status !== 'submitted' && EDIT.test(text) && !REFERENCE.test(text)) {
    return 'edit_request';
  }
  if (looksLikeEventPlanning(text)) return 'event';
  const lastModel = [...history].reverse().find((turn) => turn.role === 'model' && turn.text);
  if (
    lastModel &&
    EVENT_THREAD.test(lastModel.text) &&
    EVENT_FOLLOW_UP.test(text) &&
    !BOOK.test(text) &&
    !REFERENCE.test(text)
  ) {
    return 'event';
  }
  if (BOOK.test(text) && !/\bmy (booking|reservation|rental)s?\b/.test(t)) return 'book';
  if (context.intent) return context.intent;
  if (
    /\b(complain|complaint|issue|problem|support|shikayat|masla|damaged|broken|talk to)\b/.test(t)
  )
    return 'support';
  if (
    REFERENCE.test(text) ||
    /\b(my (reservations?|bookings?|rentals?|orders?|requests?|waitlist)|rental history|previous rentals|current rentals|rejected|deposit|late fee|balance|refund|return time|extension|extend)\b/.test(
      t,
    )
  ) {
    return 'rental';
  }
  if (
    /\b(my account|my profile|who am i|my name|my details|invoices?|payments?|paid|account summary)\b/.test(
      t,
    )
  )
    return 'account';
  if (/\b(compare|comparison|versus|vs\.?|muqabla)\b/.test(t)) return 'compare';
  if (/\b(alternative|alternatives|instead|similar|substitute|badal)\b/.test(t))
    return 'alternatives';
  if (/\b(missing|essentials?|forgot|forgetting|zaroori)\b/.test(t)) return 'missing_essentials';
  if (/\b(package|bundle|kit|setup|build)\b/.test(t)) return 'package';
  return 'concierge';
}

const BUNDLES = [
  {
    match: /wedding|shaadi|shadi|event/i,
    title: 'Event photography kit',
    parts: ['camera', 'lens', 'tripod', 'light', 'microphone'],
  },
  { match: /podcast/i, title: 'Podcast kit', parts: ['microphone', 'recorder', 'headphone'] },
  {
    match: /interview/i,
    title: 'Interview kit',
    parts: ['camera', 'microphone', 'light', 'tripod'],
  },
  {
    match: /product/i,
    title: 'Product photography kit',
    parts: ['camera', 'lens', 'light', 'tripod'],
  },
  {
    match: /outdoor|travel|vlog/i,
    title: 'Outdoor video kit',
    parts: ['camera', 'gimbal', 'microphone'],
  },
];
const PURPOSE = {
  camera: 'Main camera body',
  lens: 'Lens for the shots you described',
  tripod: 'Stable shots and long takes',
  light: 'Lighting for indoor or evening scenes',
  microphone: 'Clean audio',
  recorder: 'Records the audio',
  headphone: 'Monitoring while recording',
  gimbal: 'Smooth handheld movement',
};

const ESSENTIALS = [
  {
    need: 'Memory card',
    words: ['memory', 'sd', 'card'],
    level: 'essential',
    reason: 'Most cameras need storage media to record anything.',
  },
  {
    need: 'Spare battery',
    words: ['battery'],
    level: 'essential',
    reason: 'A full day of shooting usually needs more than one battery.',
  },
  {
    need: 'Tripod',
    words: ['tripod'],
    level: 'recommended',
    reason: 'Helps with steady shots and long takes.',
  },
  {
    need: 'Microphone',
    words: ['microphone', 'mic'],
    level: 'recommended',
    reason: 'Built-in camera audio is usually weak.',
  },
  {
    need: 'Lighting',
    words: ['light', 'led'],
    level: 'optional',
    reason: 'Useful indoors or in low light.',
  },
];

function budgetOf(text) {
  const m =
    text.match(
      /(?:under|below|budget|max(?:imum)?|within|upto|up to)\s*(?:of\s*)?(?:rs\.?|pkr)?\s*([0-9][0-9,]{2,})/i,
    ) ?? text.match(/([0-9][0-9,]{2,})\s*(?:rs|pkr)?\s*(?:tak|se kam|budget)/i);
  return m ? Number(m[1].replace(/,/g, '')) : undefined;
}

const periodOf = (context) => {
  const s = context.selection ?? context;
  return s?.startAt && s?.endAt ? { startAt: s.startAt, endAt: s.endAt } : null;
};
// Dates typed in the message ("from 2026-12-26T10:00+05:00 to …") when the page gave none.
const textPeriodOf = (text) => {
  const [startAt, endAt] = text.match(ISO_DATE) ?? [];
  return startAt && endAt ? { startAt, endAt } : null;
};
const BRANDS =
  /\b(sony|canon|nikon|fujifilm|panasonic|blackmagic|sigma|tamron|aputure|godox|nanlite|rode|sennheiser|zoom|dji|manfrotto|sandisk)\b/i;

const call = (name, args) => ({
  calls: [{ id: `mock-${name}-${Math.random().toString(36).slice(2, 8)}`, name, args }],
});
const calls = (...list) => ({
  calls: list.map(([name, args]) => ({
    id: `mock-${name}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    args,
  })),
});
const respond = (args) => call('respond', args);

// Whole-word matching (Phase 10C): a keyword matches a token that equals it or, for
// keywords of 3+ letters, starts with it ("mic" → "microphone", "camera" → "cameras").
// Raw substring matching let fragments inside identifiers match ("sd" inside a random
// "…mx2sd4…" slug made a camera look like it supplied a memory card — the Phase 10B flake).
const tokensOf = (value) =>
  String(value ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const matches = (item, words) => {
  const tokens = tokensOf(`${item.name} ${item.category?.name ?? ''} ${item.category?.slug ?? ''}`);
  return words.some((w) => tokens.some((t) => t === w || (w.length >= 3 && t.startsWith(w))));
};

// ---- intents ------------------------------------------------------------------------------

function concierge({ text, context, results, lang }) {
  const P = PHRASES[lang];
  const search = results.searchEquipment?.at(-1);
  if (!search) {
    const brand = text.match(BRANDS)?.[1];
    const query = text.replace(ISO_DATE, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'camera';
    return call('searchEquipment', {
      query,
      ...(brand && { brand }),
      ...(budgetOf(text) && { maxDailyRate: budgetOf(text) }),
      limit: 6,
    });
  }
  const found = search.ok ? search.data.results.slice(0, 3) : [];
  const period = periodOf(context) ?? textPeriodOf(text);
  if (found.length && period && !results.checkAvailability) {
    return call('checkAvailability', {
      items: found.map((f) => ({ equipment: f.equipment, quantity: 1 })),
      ...period,
    });
  }
  if (!found.length) {
    return respond({ message: P.noMatch, language: lang, actions: [{ type: 'browse_catalog' }] });
  }
  const availability = results.checkAvailability?.at(-1);
  const status = (slug) => availability?.data?.items?.find((i) => i.equipment === slug);
  const lines = found.map((f) => {
    const a = status(f.equipment);
    const state = a
      ? a.available
        ? 'available for your dates'
        : 'not available for your dates'
      : null;
    return `${f.name}: ${rs(f.pricing.dailyRate)} per day plus a refundable deposit of ${rs(f.pricing.securityDeposit)}${state ? ` (${state})` : ''}.`;
  });
  return respond({
    message: [P.recommend(found.length), ...lines, period ? '' : P.notChecked]
      .filter(Boolean)
      .join('\n'),
    language: lang,
    recommendations: found.map((f) => ({
      equipment: f.equipment,
      quantity: 1,
      reason:
        [
          f.specifications
            .slice(0, 2)
            .map((s) => `${s.key}: ${s.value}`)
            .join(', '),
          f.includedAccessories.length
            ? `includes ${f.includedAccessories.slice(0, 3).join(', ')}`
            : '',
        ]
          .filter(Boolean)
          .join('; ') || `Matches "${text.slice(0, 40)}"`,
    })),
    followUpQuestions: period ? [] : [P.askDates],
    actions: found.slice(0, 1).map((f) => ({ type: 'view_equipment', equipment: f.equipment })),
  });
}

function buildPackage({ text, context, results, lang }) {
  const P = PHRASES[lang];
  const plan = BUNDLES.find((b) => b.match.test(text)) ?? {
    title: 'Recommended rental kit',
    parts: ['camera', 'lens', 'tripod', 'microphone', 'light'],
  };
  const search = results.searchEquipment?.at(-1);
  if (!search) {
    return calls(
      ['searchPackages', { query: text.slice(0, 120) }],
      ['searchEquipment', { query: plan.parts.join(' '), limit: 8 }],
    );
  }
  const found = search.ok ? search.data.results : [];
  const picked = [];
  for (const part of plan.parts) {
    const item = found.find(
      (f) => matches(f, [part]) && !picked.some((p) => p.item.equipment === f.equipment),
    );
    if (item) picked.push({ part, item });
  }
  const period = periodOf(context);
  const items = picked.map((p) => ({ equipment: p.item.equipment, quantity: 1 }));
  if (items.length && period && !results.calculateQuote) {
    return call('calculateQuote', { items, packages: [], ...period });
  }
  if (!items.length)
    return respond({ message: P.noMatch, language: lang, actions: [{ type: 'browse_catalog' }] });
  const quote = results.calculateQuote?.at(-1);
  const vendorPackages = results.searchPackages?.at(-1)?.data?.packages ?? [];
  const lines = [`${plan.title}: ${picked.map((p) => p.item.name).join(', ')}.`];
  if (quote?.ok) {
    const t = quote.data.quote.totals;
    lines.push(
      `For your dates the rental charge is ${rs(t.rentalSubtotal)} plus a refundable security deposit of ${rs(t.depositTotal)} (${rs(t.totalPayable)} payable).`,
    );
    if (!quote.data.availability.allAvailable)
      lines.push('Some items are not available for those dates — see the indicators below.');
  } else {
    lines.push(P.askDates);
  }
  if (vendorPackages.length)
    lines.push(`The shop also offers a ready-made package: ${vendorPackages[0].name}.`);
  lines.push('This is a suggestion, not a reservation. Review it and add it to your rental cart.');
  return respond({
    message: lines.join('\n'),
    language: lang,
    bundle: {
      title: plan.title,
      useCase: text.slice(0, 160),
      items: picked.map((p) => ({
        equipment: p.item.equipment,
        quantity: 1,
        purpose: PURPOSE[p.part] ?? 'Supporting equipment',
      })),
    },
    followUpQuestions: period ? [] : [P.askDates],
    actions: vendorPackages.length
      ? [{ type: 'view_package', package: vendorPackages[0].package }]
      : [],
  });
}

function missingEssentials({ context, results, lang }) {
  const selected = (context.selection?.items ?? []).slice(0, 3);
  if (!selected.length) {
    return respond({
      message:
        'Add equipment to your rental cart first, then I can check it for missing essentials.',
      language: lang,
      actions: [{ type: 'browse_catalog' }],
    });
  }
  if (!results.getEquipmentDetails) {
    return calls(...selected.map((s) => ['getEquipmentDetails', { equipment: s.equipment }]), [
      'searchEquipment',
      { query: 'memory card battery tripod microphone light', limit: 8 },
    ]);
  }
  const views = results.getEquipmentDetails.filter((r) => r.ok).map((r) => r.data.equipment);
  const found = results.searchEquipment?.at(-1)?.data?.results ?? [];
  const cartSlugs = new Set(selected.map((s) => s.equipment));
  const hasCamera = views.some((v) => matches(v, ['camera']));
  const included = views.flatMap((v) => v.includedAccessories.map((a) => a.toLowerCase()));
  const inCart = (words) => views.some((v) => matches(v, words));
  const suggestions = ESSENTIALS.filter(
    (e) => hasCamera || ['microphone', 'mic', 'light', 'led'].some((w) => e.words.includes(w)),
  )
    .filter(
      (e) =>
        !included.some((a) =>
          matches(
            { name: a },
            e.words.filter((w) => w !== 'card'),
          ),
        ),
    )
    .filter((e) => !inCart(e.words.filter((w) => w !== 'card')))
    .map((e) => {
      const item = found.find(
        (f) =>
          !cartSlugs.has(f.equipment) &&
          matches(
            f,
            e.words.filter((w) => w !== 'card'),
          ),
      );
      return {
        need: e.need,
        level: e.level,
        reason: e.reason,
        ...(item && { equipment: item.equipment }),
        compatibility: 'unknown',
      };
    });
  return respond({
    message: suggestions.length
      ? `I checked your selection against what its equipment already includes. ${suggestions.length} item${suggestions.length === 1 ? '' : 's'} may be missing. Compatibility is not confirmed by the catalogue, so please check before you book. Nothing has been added to your cart.`
      : 'Your selection already covers the usual essentials based on its included accessories.',
    language: lang,
    missingEssentials: suggestions,
  });
}

function compare({ context, results, lang }) {
  const slugs = (context.equipment ?? []).slice(0, 4);
  if (slugs.length < 2) {
    return respond({
      message:
        'Choose at least two items to compare (open an equipment page and pick another item).',
      language: lang,
      actions: [{ type: 'browse_catalog' }],
    });
  }
  if (!results.compareEquipment) {
    return call('compareEquipment', { equipment: slugs, ...(periodOf(context) ?? {}) });
  }
  const data = results.compareEquipment.at(-1).data;
  const items = data.items;
  if (items.length < 2) {
    return respond({
      message: 'I could not find enough of those items in the catalogue to compare.',
      language: lang,
    });
  }
  const availability = data.period?.availability?.items ?? [];
  const isFree = (slug) => availability.find((a) => a.equipment === slug)?.available;
  const cheapest = [...items].sort((a, b) => a.pricing.dailyRate - b.pricing.dailyRate)[0];
  const mostIncluded = [...items].sort(
    (a, b) => b.includedAccessories.length - a.includedAccessories.length,
  )[0];
  const candidates = availability.length ? items.filter((i) => isFree(i.equipment)) : items;
  const recommended = candidates.length
    ? [...candidates].sort((a, b) => a.pricing.dailyRate - b.pricing.dailyRate)[0]
    : null;
  return respond({
    message: `Here is a side-by-side comparison of ${items.map((i) => i.name).join(' and ')} using catalogue data.${recommended ? ` For most uses ${recommended.name} is the better value.` : ''} Specifications missing from the catalogue are shown as unknown.`,
    language: lang,
    comparison: {
      equipment: items.map((i) => i.equipment),
      notes: items.map((i) => ({
        equipment: i.equipment,
        strengths: [
          ...(i.equipment === cheapest.equipment ? ['Lowest daily rate of the selection'] : []),
          ...(i.equipment === mostIncluded.equipment && i.includedAccessories.length
            ? ['Most included accessories']
            : []),
        ],
        limitations:
          availability.length && !isFree(i.equipment) ? ['Not available for your dates'] : [],
        bestFor: i.category?.name ? `${i.category.name} work` : '',
      })),
      ...(recommended && { recommended: recommended.equipment }),
      reasoning: recommended
        ? 'Chosen on price among the items available for your dates.'
        : 'None of them is available for your dates.',
    },
  });
}

function alternatives({ text, context, results, lang }) {
  const P = PHRASES[lang];
  const original = (context.equipment ?? [])[0];
  const quantity =
    context.quantity ??
    context.selection?.items?.find((i) => i.equipment === original)?.quantity ??
    1;
  if (!original) {
    return concierge({ text, context, results, lang });
  }
  if (!results.getEquipmentDetails) return call('getEquipmentDetails', { equipment: original });
  const details = results.getEquipmentDetails.at(-1);
  if (!details.ok) return respond({ message: P.noMatch, language: lang });
  const base = details.data.equipment;
  if (!results.searchEquipment) {
    return call('searchEquipment', {
      query: base.category?.name ?? base.name,
      ...(base.category?.slug && { category: base.category.slug }),
      limit: 6,
    });
  }
  const candidates = (results.searchEquipment.at(-1).data?.results ?? [])
    .filter((c) => c.equipment !== original)
    .slice(0, 3);
  const period = periodOf(context);
  if (period && !results.checkAvailability) {
    return call('checkAvailability', {
      items: [original, ...candidates.map((c) => c.equipment)].map((equipment) => ({
        equipment,
        quantity,
      })),
      ...period,
    });
  }
  const availability = results.checkAvailability?.at(-1)?.data?.items ?? [];
  const free = period
    ? candidates.filter((c) => availability.find((a) => a.equipment === c.equipment)?.available)
    : candidates;
  const originalFree = availability.find((a) => a.equipment === original)?.available;
  if (!free.length) {
    return respond({
      message: `I found no suitable alternative to ${base.name}${period ? ' that is free for those dates' : ''} in the catalogue.${period && originalFree === false ? ' You can join the waitlist to hear if it becomes available — that does not reserve it.' : ''}`,
      language: lang,
      actions:
        period && originalFree === false
          ? [{ type: 'join_waitlist', equipment: original }]
          : [{ type: 'browse_catalog' }],
    });
  }
  return respond({
    message: `${free.length} alternative${free.length === 1 ? '' : 's'} to ${base.name}${period ? ' available for your dates' : ''}:\n${free
      .map(
        (c) =>
          `${c.name}: ${rs(c.pricing.dailyRate)} per day (${base.name}: ${rs(base.pricing.dailyRate)}).`,
      )
      .join('\n')}${period ? '' : `\n${P.notChecked}`}`,
    language: lang,
    alternatives: free.map((c) => ({
      equipment: c.equipment,
      reason: `Same category as ${base.name}.`,
      tradeoffs:
        c.pricing.dailyRate < base.pricing.dailyRate
          ? 'Lower daily rate; check the specifications for differences.'
          : c.pricing.dailyRate > base.pricing.dailyRate
            ? 'Higher daily rate; check the specifications for differences.'
            : 'Same daily rate.',
    })),
    followUpQuestions: period ? [] : [P.askDates],
  });
}

function rental({ text, context, results, lang }) {
  const reference = (text.match(REFERENCE)?.[0] ?? context.reference ?? '').toUpperCase();
  if (/\bwaitlist\b/i.test(text)) {
    if (!results.getMyWaitlist) return call('getMyWaitlist', {});
    const entries = results.getMyWaitlist.at(-1).data.entries;
    return respond({
      message: entries.length
        ? `You have ${entries.length} waitlist entr${entries.length === 1 ? 'y' : 'ies'}:\n${entries.map((e) => `${e.items.join(', ')} — ${e.status}, ${when(e.startAt)}`).join('\n')}\nWaitlist entries do not hold equipment.`
        : 'You have no waitlist entries.',
      language: lang,
      actions: [{ type: 'view_waitlist' }],
    });
  }
  if (!reference) {
    const t = text.toLowerCase();
    const status =
      (/\b(current|active|out now|right now)\b/.test(t) && 'current') ||
      (/\b(previous|past|history|completed|finished)\b/.test(t) && 'previous') ||
      (/\bpending\b/.test(t) && 'pending') ||
      (/\bupcoming\b/.test(t) && 'upcoming') ||
      (/\brejected\b/.test(t) && 'rejected') ||
      (/\bcancell?ed\b/.test(t) && 'cancelled') ||
      'all';
    if (!results.getMyReservations) return call('getMyReservations', { status });
    const last = results.getMyReservations.at(-1);
    // Refused (e.g. a WhatsApp chat not connected to an account): explain instead of failing.
    if (!last?.data) {
      return respond({
        message: last?.error?.message ?? 'I could not look up your reservations just now.',
        language: lang,
      });
    }
    const rows = last.data.reservations;
    return respond({
      message: rows.length
        ? `Your ${status === 'all' ? 'recent' : status} reservations:\n${rows
            .slice(0, 5)
            .map(
              (r) =>
                `${r.reference}: ${r.status.replaceAll('_', ' ')}, ${when(r.startAt)} → ${when(r.endAt)} (${r.duration})${r.reason ? ` — reason: ${r.reason}` : ''}`,
            )
            .join('\n')}\nAsk about one by its reference for details.`
        : `You have no ${status === 'all' ? '' : `${status} `}reservations.`,
      language: lang,
      actions: [{ type: 'view_reservations' }],
    });
  }
  if (!results.getMyRentalDetails) return call('getMyRentalDetails', { reference });
  const details = results.getMyRentalDetails.at(-1);
  if (!details.ok) {
    return respond({
      message: `I could not find reservation ${reference} on your account.`,
      language: lang,
      actions: [{ type: 'view_reservations' }],
    });
  }
  const d = details.data;
  const lines = [
    `Reservation ${d.reference} is ${d.status.replaceAll('_', ' ')}.`,
    `Pickup: ${when(d.startAt)}. Return by: ${when(d.endAt)}.`,
    `Charges so far: ${rs(d.charges.total)}; paid ${rs(d.paid)}; balance ${rs(d.balance)}.`,
    `Security deposit required ${rs(d.deposit.required)}, currently held ${rs(d.deposit.held)} (separate from the rental charge).`,
  ];
  if (d.lateFees.estimatedIfReturnedNow > 0) {
    lines.push(
      `If returned now, late fees would be about ${rs(d.lateFees.estimatedIfReturnedNow)} under the shop's policy.`,
    );
  }
  lines.push(
    d.permittedActions.cancelOnline || d.permittedActions.requestExtension
      ? 'I can prepare a cancellation or an extension request for you to confirm — just ask.'
      : 'The rental card below shows its timeline, documents and codes.',
  );
  const actions = [{ type: 'view_reservation', reference: d.reference }];
  if (d.permittedActions.requestExtension)
    actions.push({ type: 'request_extension', reference: d.reference });
  if (['awaiting_inspection', 'completed'].includes(d.status) || d.balance !== 0) {
    actions.push({ type: 'view_settlement', reference: d.reference });
  }
  return respond({ message: lines.join('\n'), language: lang, actions });
}

function support({ text, context, results, lang }) {
  const reference = (text.match(REFERENCE)?.[0] ?? context.reference ?? '').toUpperCase();
  if (reference && !results.getMyRentalDetails) return call('getMyRentalDetails', { reference });
  const owned = reference && results.getMyRentalDetails?.at(-1)?.ok;
  const t = text.toLowerCase();
  const category =
    (/damage|broken|scratch/.test(t) && 'damage') ||
    (/deposit/.test(t) && 'deposit') ||
    (/payment|refund|charge|paid/.test(t) && 'payment') ||
    (/pickup|pick up/.test(t) && 'pickup') ||
    (/return/.test(t) && 'return') ||
    (/extension|extend/.test(t) && 'extension') ||
    (/waitlist/.test(t) && 'waitlist') ||
    (owned ? 'reservation' : 'other');
  return respond({
    message:
      'I cannot resolve this myself. I have prepared a support request for the shop — please review the summary, edit it if needed and submit it. Nothing is sent until you do.',
    language: lang,
    supportEscalation: {
      category,
      summary: `Customer report: ${text.slice(0, 300)}`,
      ...(owned && { reference }),
    },
    actions: owned ? [{ type: 'view_reservation', reference }] : [],
  });
}

function account({ results, lang }) {
  if (!results.getMyAccount) {
    return calls(['getMyAccount', {}], ['getMyReservations', { status: 'all' }]);
  }
  const a = results.getMyAccount.at(-1).data;
  const rows = results.getMyReservations?.at(-1)?.data?.reservations ?? [];
  const c = a.reservations;
  return respond({
    message: [
      `Your account: ${a.name}${a.memberSince ? `, member since ${a.memberSince}` : ''}.`,
      `Reservations: ${c.current} current, ${c.upcoming} upcoming, ${c.pending} awaiting confirmation, ${c.completed} completed, ${c.cancelled} cancelled, ${c.rejected} rejected.`,
      rows.length
        ? 'Your most recent ones are listed below; ask about one by its reference for its charges and payments.'
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
    language: lang,
    actions: [{ type: 'view_reservations' }],
  });
}

function otherPerson({ lang }) {
  return respond({
    message:
      "I can only help with your own account. I can't look up or share information about other people's accounts or rentals.",
    language: lang,
    actions: [{ type: 'view_reservations' }],
  });
}

function quantityOf(text) {
  const m =
    text.match(/\b(\d{1,2})\s*(?:x\b|×|units?\b|pcs\b|pieces\b|of\b)/i) ??
    text.match(/\b(?:qty|quantity)\s*:?\s*(\d{1,2})\b/i);
  return m ? Number(m[1]) : 1;
}

function book({ text, context, results, lang }) {
  const dates = text.match(ISO_DATE) ?? [];
  const period =
    periodOf(context) ?? (dates.length >= 2 ? { startAt: dates[0], endAt: dates[1] } : null);
  const prepared = results.prepareRentalRequest?.at(-1);
  if (prepared) {
    if (!prepared.ok) {
      return respond({
        message: `I couldn't prepare that rental request: ${prepared.error.message}`,
        language: lang,
        followUpQuestions: ['Which dates and times would you like instead?'],
      });
    }
    if (!prepared.data.confirmable) {
      const missing = prepared.data.availability?.find((x) => !x.available);
      const subs = results.findSubstitutes?.at(-1);
      if (
        missing &&
        !subs &&
        prepared.data.lines?.some((l) => l.equipment === missing.equipment && !l.package)
      ) {
        return call('findSubstitutes', {
          equipment: missing.equipment,
          quantity: missing.requestedQuantity,
        });
      }
      if (subs?.ok && subs.data.alternatives.some((x) => x.fullyAvailable)) {
        const alt = subs.data.alternatives.find((x) => x.fullyAvailable);
        return respond({
          message: `That selection is not available for ${prepared.data.period}. Nothing was submitted. ${alt.name} does the same job and is available — compare it on the card and use Replace in my request if it suits you.`,
          language: lang,
        });
      }
      return respond({
        message: `That selection is not available for ${prepared.data.period}. Nothing was submitted. Try other dates or a smaller quantity, or ask me for alternatives.`,
        language: lang,
        actions: [{ type: 'browse_catalog' }],
      });
    }
    return respond({
      message: `I've prepared your rental request for ${prepared.data.period} (${prepared.data.duration}). Please review the summary and press Confirm to submit it — nothing is reserved until you do.`,
      language: lang,
    });
  }
  let items = context.selection?.items?.length ? context.selection.items : null;
  if (!items) {
    const query = text
      .replace(ISO_DATE, ' ')
      .replace(
        /\b(book|reserve|rent|request|rental|please|for|from|to|until|till|units?|pcs|pieces|qty|quantity|x|i|want|would|like|a|an|the|\d+)\b/gi,
        ' ',
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (!query) {
      return respond({
        message: 'Sure — which equipment or package would you like to rent?',
        language: lang,
        followUpQuestions: ['Which equipment or package do you need?'],
      });
    }
    const search = results.searchEquipment?.at(-1);
    if (!search) return call('searchEquipment', { query: query.slice(0, 120), limit: 3 });
    const found = search.ok ? search.data.results : [];
    if (!found.length) return respond({ message: PHRASES[lang].noMatch, language: lang });
    items = [{ equipment: found[0].equipment, quantity: quantityOf(text) }];
  }
  if (!period) {
    return respond({
      message: 'When do you need it? Please tell me the pickup and return date and time.',
      language: lang,
      followUpQuestions: ['What are your pickup and return dates and times?'],
    });
  }
  return call('prepareRentalRequest', { items, ...period });
}

// ---- event planning (Batch D) ----------------------------------------------------------------

const NEED_PURPOSE = {
  camera: 'Photo and video coverage',
  lighting: 'Lighting for the venue and evening',
  audio: 'Speeches, vows or presentations',
  tripod: 'Stable shots and long takes',
  gimbal: 'Smooth handheld movement',
  drone: 'Aerial shots (subject to local permission)',
  projector: 'Slides or video on a screen',
};

/** The customer's own messages in the conversation window (page context removed). */
function customerTextsOf(history) {
  return history
    .filter((turn) => turn.role === 'user')
    .map((turn) => parseUserTurn(turn).text)
    .filter(Boolean);
}

function eventPlanner({ results, lang, history }) {
  const req = extractEventRequirements(customerTextsOf(history));
  const planned = results.planEvent?.at(-1);
  if (planned) return answerEventPlan(planned);

  const blocking = [];
  if (!req.eventType)
    blocking.push(
      'What kind of event is it — for example a wedding, birthday, conference or shoot?',
    );
  if (req.dateIssue === 'missing')
    blocking.push(
      'What is the exact start date and time, and for how long do you need the equipment? For example: 2026-12-20 10:00 for 2 days.',
    );
  else if (req.dateIssue === 'relative')
    blocking.push(
      'Which exact date and start time do you mean? Please write it like 2026-12-20 10:00, and say how long you need the equipment.',
    );
  else if (req.dateIssue === 'time_missing')
    blocking.push('What start time on that date, and for how long do you need the equipment?');
  else if (req.dateIssue === 'duration_missing')
    blocking.push('For how long do you need the equipment (hours or days)?');
  if (blocking.length) {
    const helpful = [];
    if (!req.guestCount) helpful.push('How many guests are you expecting?');
    if (req.venue === 'unknown') helpful.push('Is the venue indoors or outdoors?');
    if (!req.budget)
      helpful.push(
        'Do you have a budget — for the rental charge only, or the total upfront payment including refundable deposits?',
      );
    return respond({
      message: `To plan your event I need a few details first.\n${blocking.join('\n')}`,
      language: lang,
      followUpQuestions: [...blocking, ...helpful].slice(0, 4),
    });
  }
  if (!req.needs.length) {
    return respond({
      message:
        'To plan your event, tell me what equipment you need — for example cameras, lighting or microphones.',
      language: lang,
      followUpQuestions: ['Which equipment do you need for the event?'],
    });
  }
  const search = results.findEventEquipment?.at(-1);
  if (!search) {
    return call('findEventEquipment', { needs: req.needs.map((n) => n.need), perNeed: 3 });
  }
  const groups = search.ok ? search.data.needs : [];
  const items = [];
  for (const n of req.needs) {
    const found = groups
      .find((g) => g.need === n.need)
      ?.results.find((r) => !items.some((i) => i.equipment === r.equipment));
    if (!found) continue;
    items.push({
      equipment: found.equipment,
      quantity: n.quantity ?? 1,
      // Needs the customer named are essential; typical extras the planner added are optional.
      role: n.explicit || items.length === 0 ? 'essential' : 'optional',
      purpose: NEED_PURPOSE[n.need] ?? 'Requested equipment',
    });
  }
  if (!items.length) {
    return respond({
      message: PHRASES[lang].noMatch,
      language: lang,
      actions: [{ type: 'browse_catalog' }],
    });
  }
  return call('planEvent', {
    requirements: {
      eventType: req.eventType,
      ...(req.guestCount && { guestCount: req.guestCount }),
      venue: req.venue,
      ...(req.budget && { budget: { amount: req.budget.amount, basis: req.budget.basis } }),
      existingEquipment: req.existingEquipment,
      preferences: req.preferences,
    },
    startAt: req.startAt.toISOString(),
    endAt: req.endAt.toISOString(),
    items,
    packages: [],
    notes: req.needs.some((n) => n.quantity === null)
      ? ['Quantities are 1 of each unless you asked for more — adjust them on the plan.']
      : [],
  });
}

function answerEventPlan(planned) {
  if (!planned.ok) {
    return respond({
      message: `I couldn't build that plan: ${planned.error.message}`,
      language: 'en',
      followUpQuestions: ['Which dates and times should I use instead?'],
    });
  }
  const d = planned.data;
  const t = d.totals;
  const lines = [
    `Here is an estimated equipment plan for your ${d.title.toLowerCase()} (${d.period}, ${d.duration}).`,
    `Estimated rental ${rs(t.rentalSubtotal)} plus ${rs(t.depositTotal)} in refundable deposits: ${rs(t.totalPayable)} upfront. This is an estimate, not a reservation.`,
  ];
  for (const item of d.items.filter((i) => !i.available)) {
    lines.push(
      `${item.name} is not available in that quantity for your dates${item.alternatives.length ? `; an available alternative is ${item.alternatives[0].name}` : ''}.`,
    );
  }
  if (d.budget) lines.push(d.budget.explanation);
  if (d.limitations.length) lines.push(d.limitations.at(-1));
  lines.push(
    'Review the plan below — you can change items, quantities, dates or the budget, then prepare a rental request from it.',
  );
  return respond({
    message: lines.join('\n'),
    language: 'en',
    followUpQuestions: d.unresolved
      .map((u) =>
        u.startsWith('Guest count')
          ? 'How many guests are you expecting?'
          : u.startsWith('Venue')
            ? 'Is the venue indoors or outdoors?'
            : u.startsWith('Budget basis')
              ? 'Is your budget for the rental charge only, or the total upfront payment including refundable deposits?'
              : null,
      )
      .filter(Boolean)
      .slice(0, 3),
  });
}

// ---- Batch AI-1: customer actions -----------------------------------------------------------

const CANCEL = /\b(cancel|cancellation|cancel kar|radd)\b/i;
const EXTEND_REQUEST = /\b(extend|extension|barha)\b/i;
const ACCEPT_REVISED = /\b(accept|agree|manzoor)\b[\s\S]*\b(revised|new|updated)\b/i;
const REPEAT =
  /\b(repeat|rent (?:it |this |that )?again|same (?:rental|order|items) again|dobara)\b/i;
const SUBSTITUTE = /\b(substitute|replacement|swap|alternatives?|instead|similar|badal)\b/i;
const EDIT =
  /\b(make it|change (?:it|(?:the )?(?:quantity|dates?|times?))|add|remove|without|(\d{1,2})\s*(?:units?|pcs|x)\b)/i;
const CARD = /rental request card \((\w+)\): ([^;]+); ([^\s;]+) → ([^\s;]+)/;

/** The rental request shown most recently in this conversation (from the history digest). */
function currentCard(history = []) {
  for (const turn of [...history].reverse()) {
    if (turn.role !== 'model') continue;
    const m = turn.text?.match(CARD);
    if (!m) continue;
    const items = [];
    const packages = [];
    for (const part of m[2].split(', ')) {
      const pkg = part.match(/^package ([a-z0-9-]+)×(\d+)$/);
      const eq = part.match(/^([a-z0-9-]+)×(\d+)$/);
      if (pkg) packages.push({ package: pkg[1], quantity: Number(pkg[2]) });
      else if (eq) items.push({ equipment: eq[1], quantity: Number(eq[2]) });
    }
    return { status: m[1], items, packages, startAt: m[3], endAt: m[4] };
  }
  return null;
}

function rentalAction({ text, results, lang }) {
  const reference = text.match(REFERENCE)[0].toUpperCase();
  const done = results.prepareRentalAction?.at(-1);
  if (done) {
    if (!done.ok) {
      return respond({
        message:
          lang === 'roman_ur'
            ? `Yeh abhi nahi ho sakta: ${done.error.message}`
            : `That isn't possible right now: ${done.error.message}`,
        language: lang,
        actions: [{ type: 'view_reservation', reference }],
      });
    }
    return respond({
      message:
        lang === 'roman_ur'
          ? 'Neeche card par details check karein aur Confirm dabayein — us se pehle kuch change nahi hoga.'
          : 'Please check the details on the card and press Confirm — nothing changes until you do.',
      language: lang,
    });
  }
  const action = ACCEPT_REVISED.test(text)
    ? 'accept_revised_extension'
    : CANCEL.test(text)
      ? 'cancel'
      : 'request_extension';
  if (action === 'request_extension') {
    const [endAt] = text.match(ISO_DATE) ?? [];
    if (!endAt) {
      return respond({
        message:
          lang === 'roman_ur'
            ? 'Aap equipment kab tak rakhna chahte hain? Nayi return date aur time batayein.'
            : 'Until when would you like to keep it? Tell me the new return date and time.',
        language: lang,
        followUpQuestions: ['What new return date and time do you need?'],
      });
    }
    return call('prepareRentalAction', { action, reference, endAt });
  }
  return call('prepareRentalAction', { action, reference });
}

function repeatRental({ text, results, lang }) {
  const reference = text.match(REFERENCE)[0].toUpperCase();
  const prepared = results.prepareRepeatRental?.at(-1);
  if (prepared) {
    if (!prepared.ok) {
      return respond({
        message: `I couldn't prepare that repeat request: ${prepared.error.message}`,
        language: lang,
      });
    }
    return respond({
      message: prepared.data.confirmable
        ? `I've prepared a new request with the same items as ${reference}. Review the card and press Confirm rental request to submit it.`
        : `The items from ${reference} are not all available for those dates. Nothing was submitted.`,
      language: lang,
    });
  }
  const period = textPeriodOf(text);
  if (!period) {
    return respond({
      message: `Sure — for which dates should I repeat ${reference}? Tell me the pickup and return date and time.`,
      language: lang,
      followUpQuestions: ['What are the new pickup and return dates?'],
    });
  }
  return call('prepareRepeatRental', { reference, ...period });
}

function substitute({ results, lang, history }) {
  const card = currentCard(history);
  const found = results.findSubstitutes?.at(-1);
  if (found) {
    const alts = found.ok ? found.data.alternatives.filter((a) => a.fullyAvailable !== false) : [];
    return respond({
      message: alts.length
        ? lang === 'roman_ur'
          ? `${alts[0].name} ek munasib alternative hai. Card par farq dekh kar "Replace in my request" dabayein.`
          : `${alts[0].name} does the same job. Compare the differences on the card and use Replace in my request if it suits you.`
        : lang === 'roman_ur'
          ? 'Is ke liye koi munasib alternative available nahi mila.'
          : 'I could not find a suitable alternative that is available for your dates.',
      language: lang,
    });
  }
  const target = card.items[0];
  if (!target) {
    return respond({
      message: 'Packages are fixed by the shop, so their items cannot be swapped individually.',
      language: lang,
    });
  }
  return call('findSubstitutes', {
    equipment: target.equipment,
    quantity: target.quantity,
    startAt: card.startAt,
    endAt: card.endAt,
  });
}

function editRequest({ text, results, lang, history }) {
  const card = currentCard(history);
  const prepared = results.prepareRentalRequest?.at(-1);
  if (prepared) return book({ text, context: {}, results, lang });
  const items = card.items.map((i) => ({ ...i }));
  const packages = card.packages.map((p) => ({ ...p }));
  const quantity =
    text.match(/\bmake it (\d{1,2})\b/i)?.[1] ??
    text.match(/\b(\d{1,2})\s*(?:units?|pcs|x)\b/i)?.[1];
  if (/\b(add)\b/i.test(text)) {
    const query = text.replace(/\b(add|please|a|an|the|also|too|to|my|request)\b/gi, ' ').trim();
    const search = results.searchEquipment?.at(-1);
    if (!search) return call('searchEquipment', { query: query.slice(0, 120), limit: 3 });
    const hit = search.ok
      ? search.data.results.find((r) => !items.some((i) => i.equipment === r.equipment))
      : null;
    if (!hit) return respond({ message: PHRASES[lang].noMatch, language: lang });
    items.push({ equipment: hit.equipment, quantity: Number(quantity ?? 1) });
  } else if (quantity && items[0]) {
    items[0].quantity = Number(quantity);
  }
  const period = textPeriodOf(text) ?? { startAt: card.startAt, endAt: card.endAt };
  return call('prepareRentalRequest', { items, packages, ...period });
}

const HANDLERS = {
  rental_action: rentalAction,
  repeat: repeatRental,
  substitute,
  edit_request: editRequest,
  event: eventPlanner,
  book,
  account,
  other_person: otherPerson,
  concierge,
  package: buildPackage,
  missing_essentials: missingEssentials,
  compare,
  alternatives,
  rental,
  support,
};

export function createMockAiProvider({ model = 'rentflow-mock-1' } = {}) {
  return {
    kind: 'mock',
    model,
    describe: () => ({
      provider: 'mock',
      model,
      state: 'mock',
      detail:
        'Deterministic test assistant (AI_PROVIDER=mock). Not a real AI model — for development and automated tests only.',
    }),
    async generate({ turns, signal }) {
      if (signal?.aborted)
        throw Object.assign(new Error('cancelled'), { name: 'AiProviderError', code: 'CANCELLED' });
      let lastUser = -1;
      turns.forEach((turn, i) => {
        if (turn.role === 'user') lastUser = i;
      });
      const { text, context } = parseUserTurn(turns[lastUser]);
      const results = {};
      let rejected = false;
      for (const turn of turns.slice(lastUser + 1)) {
        if (turn.role !== 'tool') continue;
        for (const r of turn.results) {
          if (r.name === 'respond') rejected = true;
          (results[r.name] ??= []).push(r.response);
        }
      }
      const lang = language(text);
      const step = rejected
        ? respond({
            message: 'I could not verify that answer, so please rephrase your question.',
            language: lang,
          })
        : HANDLERS[detectIntent(text, context, turns.slice(0, lastUser))]({
            text,
            context,
            results,
            lang,
            history: turns.slice(0, lastUser + 1),
          });
      return {
        ...step,
        text: '',
        raw: null,
        finishReason: 'STOP',
        model,
        usage: { inputTokens: null, outputTokens: null, totalTokens: null },
      };
    },
  };
}
