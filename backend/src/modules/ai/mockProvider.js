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

function detectIntent(text, context) {
  if (context.intent) return context.intent;
  const t = text.toLowerCase();
  if (
    /\b(complain|complaint|issue|problem|support|shikayat|masla|damaged|broken|talk to)\b/.test(t)
  )
    return 'support';
  if (
    REFERENCE.test(text) ||
    /\b(my (reservation|booking|rental|order|waitlist)|deposit|late fee|balance|refund|return time|extension|extend)\b/.test(
      t,
    )
  ) {
    return 'rental';
  }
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
    const query = text.slice(0, 120) || 'camera';
    return call('searchEquipment', {
      query,
      ...(budgetOf(text) && { maxDailyRate: budgetOf(text) }),
      limit: 6,
    });
  }
  const found = search.ok ? search.data.results.slice(0, 3) : [];
  const period = periodOf(context);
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
    if (!results.getMyReservations) return call('getMyReservations', { status: 'all' });
    const rows = results.getMyReservations.at(-1).data.reservations;
    return respond({
      message: rows.length
        ? `Your recent reservations:\n${rows
            .slice(0, 5)
            .map(
              (r) =>
                `${r.reference}: ${r.status.replaceAll('_', ' ')}, ${when(r.startAt)} → ${when(r.endAt)}`,
            )
            .join('\n')}\nAsk about one by its reference for details.`
        : 'You have no reservations yet.',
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
    'I can explain your rental but I cannot change it — use the reservation page for any action.',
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

const HANDLERS = {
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
        : HANDLERS[detectIntent(text, context)]({ text, context, results, lang });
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
