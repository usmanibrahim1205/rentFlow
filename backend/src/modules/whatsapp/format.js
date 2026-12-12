/**
 * Batch E — renders a grounded Flo answer as ONE concise WhatsApp message.
 *
 * Only the model's short text comes from the model (URLs in it are removed). Every price,
 * plan figure, request term, document number and link is built here from verified data
 * (the grounded response and the tool results), never from model text. Links are plain
 * website paths: they carry no token, authenticate nothing and change nothing — the page
 * asks the customer to sign in and to confirm explicitly.
 */

export const MAX_REPLY_CHARS = 1000;
const MAX_MODEL_TEXT = 450;

const PKR = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 0 });
export const rs = (n) => `Rs ${PKR.format(Math.round(Number(n) || 0))}`;

const PKT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const pkt = (value) => (value ? `${PKT.format(new Date(value))} PKT` : '');

/** Model text for WhatsApp: no URLs, no markdown headings, bounded, tidy whitespace. */
export function cleanModelText(text) {
  return String(text ?? '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_MODEL_TEXT);
}

const clip = (value, max = 80) => String(value ?? '').slice(0, max);

export function linkFor(base, path) {
  const root = String(base ?? '').replace(/\/$/, '');
  return root ? `${root}${path}` : path;
}

const ACTION_PATHS = {
  view_equipment: (p) => (p.equipment ? `/equipment/${encodeURIComponent(p.equipment)}` : null),
  join_waitlist: (p) => (p.equipment ? `/equipment/${encodeURIComponent(p.equipment)}` : null),
  view_package: (p) => (p.package ? `/packages/${encodeURIComponent(p.package)}` : null),
  view_reservation: (p) =>
    p.reference ? `/account/reservations/${encodeURIComponent(p.reference)}` : null,
  request_extension: (p) =>
    p.reference ? `/account/reservations/${encodeURIComponent(p.reference)}` : null,
  view_settlement: (p) =>
    p.reference ? `/account/reservations/${encodeURIComponent(p.reference)}` : null,
  view_reservations: () => '/account/reservations',
  view_waitlist: () => '/account/waitlist',
  open_cart: () => '/rental',
  browse_catalog: () => '/equipment',
  view_packages: () => '/packages',
  view_support_issues: () => '/account/support',
};
const PRIVATE_ACTIONS = new Set([
  'view_reservation',
  'request_extension',
  'view_settlement',
  'view_reservations',
  'view_waitlist',
  'view_support_issues',
]);

function planSection(plan) {
  if (!plan?.items?.length) return [];
  const lines = ['*Event plan — estimate only, not a reservation*'];
  if (plan.period?.text) lines.push(`${plan.period.text} (${plan.period.duration ?? ''})`.trim());
  for (const item of plan.items.slice(0, 8)) {
    const short = item.availability && item.availability.available === false;
    lines.push(
      `• ${item.quantity} × ${clip(item.name)} — ${rs(item.rentalCharge)}${
        item.role === 'optional' ? ' (optional)' : ''
      }${short ? ` — only ${item.availability.availableQuantity ?? 0} available` : ''}`,
    );
  }
  const t = plan.totals ?? {};
  lines.push(
    `Rental ${rs(t.rentalSubtotal)} + refundable deposits ${rs(t.depositTotal)} = ${rs(t.totalPayable)} upfront`,
  );
  if (plan.budget?.explanation) lines.push(`Budget: ${clip(plan.budget.explanation, 200)}`);
  const alternatives = plan.items
    .flatMap((i) => (i.alternatives ?? []).map((a) => clip(a.name, 60)))
    .slice(0, 2);
  if (alternatives.length) lines.push(`Available alternatives: ${alternatives.join(', ')}`);
  for (const note of (plan.limitations ?? []).slice(0, 1)) lines.push(`Note: ${clip(note, 160)}`);
  return lines;
}

function proposalSection(proposal, base) {
  if (!proposal) return [];
  if (!proposal.confirmable) {
    const short = (proposal.availability ?? []).filter((a) => !a.available);
    return [
      '*Not available for those dates* — nothing can be requested.',
      ...short
        .slice(0, 3)
        .map(
          (a) => `• ${clip(a.name)}: ${a.availableQuantity ?? 0} of ${a.requestedQuantity} free`,
        ),
    ];
  }
  const lines = ['*Rental request ready to review — NOT submitted yet*'];
  if (proposal.period) lines.push(`${proposal.period} (${proposal.duration ?? ''})`.trim());
  for (const line of (proposal.lines ?? []).slice(0, 8)) {
    lines.push(
      `• ${line.quantity} × ${clip(line.name)} — ${rs(line.rentalCharge)} (deposit ${rs(line.deposit)})`,
    );
  }
  const t = proposal.totals ?? {};
  lines.push(
    `Rental ${rs(t.rentalSubtotal)} + refundable deposits ${rs(t.depositTotal)} = ${rs(t.totalPayable)} upfront`,
  );
  lines.push(
    `To submit it, sign in and confirm on the website${
      proposal.expiresAt ? ` before ${pkt(proposal.expiresAt)}` : ''
    } (the shop then reviews it):`,
  );
  lines.push(linkFor(base, `/account/requests/${encodeURIComponent(proposal.id)}`));
  return lines;
}

function extensionSection(quotes, base) {
  const q = quotes?.[quotes.length - 1];
  if (!q) return [];
  const lines = [`*Extension estimate for ${q.reference}* — not requested yet`];
  lines.push(`Return: ${q.currentReturnTime ?? ''} → ${q.newReturnTime ?? ''}`);
  if (q.available === false) {
    lines.push('The equipment is not free for that time, so it cannot be extended to it.');
    return lines;
  }
  lines.push(
    `Additional charge: ${rs(q.totalCharge)}. Request it on the website; the shop must approve it:`,
  );
  lines.push(
    linkFor(
      base,
      `/account/reservations/${encodeURIComponent(q.reference)}?extendTo=${encodeURIComponent(
        q.toEndAt,
      )}`,
    ),
  );
  return lines;
}

function documentsSection(documents, base) {
  if (!documents?.length) return [];
  const byRef = new Map();
  for (const d of documents) {
    if (!byRef.has(d.reference)) byRef.set(d.reference, []);
    byRef.get(d.reference).push(d);
  }
  const lines = ['*Your documents* (download on the website after signing in)'];
  for (const [ref, docs] of [...byRef.entries()].slice(0, 3)) {
    for (const d of docs.slice(0, 4)) {
      lines.push(`• ${d.number} — ${clip(d.title, 40)} — ${rs(d.total)} (${ref})`);
    }
    lines.push(linkFor(base, `/account/reservations/${encodeURIComponent(ref)}`));
  }
  return lines;
}

function rentalsSection(rentals, base) {
  if (!rentals?.length) return [];
  const lines = [];
  for (const r of rentals.slice(0, 3)) {
    lines.push(
      `• ${r.reference} — ${clip(r.stage ?? r.status, 40)} — ${clip(r.pickupTime, 40)} to ${clip(r.returnTime, 40)}`,
    );
  }
  lines.push(
    linkFor(
      base,
      rentals.length === 1
        ? `/account/reservations/${encodeURIComponent(rentals[0].reference)}`
        : '/account/reservations',
    ),
  );
  return lines;
}

function recommendationSection(recommendations, base) {
  if (!recommendations?.length) return [];
  const lines = [];
  for (const rec of recommendations.slice(0, 2)) {
    const e = rec.equipment ?? {};
    if (!e.slug) continue;
    const price = e.pricing?.dailyRate != null ? ` — ${rs(e.pricing.dailyRate)}/day` : '';
    const deposit =
      e.pricing?.securityDeposit != null ? ` + ${rs(e.pricing.securityDeposit)} deposit` : '';
    lines.push(
      `• ${clip(e.name, 50)}${price}${deposit}: ${linkFor(base, `/equipment/${encodeURIComponent(e.slug)}`)}`,
    );
  }
  return lines;
}

/**
 * The whole reply. `linked` gates account sections defensively (they only exist when the
 * tools ran for a linked customer anyway).
 */
export function formatWhatsappReply({
  response,
  extras = {},
  appBaseUrl,
  linked,
  intro,
  customerText = '',
}) {
  const base = appBaseUrl;
  const sections = [];
  let message = cleanModelText(response?.message);
  // Greetings are RentFlow's, never the model's: answer the customer's greeting in kind,
  // introduce Flo once (first message only) and drop any greeting/self-intro the model wrote.
  const greeting = greetingReply(customerText);
  const onlyGreeted = Boolean(customerText) && !stripGreeting(customerText);
  message = stripGreeting(message);
  const onlyChat =
    !extras.eventPlan &&
    !response?.eventPlan &&
    !response?.recommendations?.length &&
    !response?.rentalProposal &&
    !extras.proposal;
  if (onlyChat && (onlyGreeted || (intro && (!message || isSmallTalk(message))))) {
    sections.push([
      intro ? introText({ standalone: true, greeting }) : `${greeting} How can I help you today?`,
    ]);
    message = '';
  } else if (intro) {
    message = message ? `${introText({ greeting })} ${message}` : introText({ greeting });
  }
  if (message) sections.push([message]);

  const plan = extras.eventPlan ?? response?.eventPlan ?? null;
  sections.push(planSection(plan));
  if (linked) {
    sections.push(proposalSection(extras.proposal ?? response?.rentalProposal ?? null, base));
    sections.push(extensionSection(extras.extensionQuotes, base));
    sections.push(documentsSection(extras.documents, base));
    sections.push(rentalsSection(response?.rentals, base));
  }
  if (!plan) sections.push(recommendationSection(response?.recommendations, base));

  const links = [];
  for (const action of response?.actions ?? []) {
    if (!linked && PRIVATE_ACTIONS.has(action.type)) continue;
    const path = ACTION_PATHS[action.type]?.(action.params ?? {});
    if (path) links.push(linkFor(base, path));
  }
  if (response?.supportEscalation) {
    links.push(
      `For the shop team, use Messages on the website: ${linkFor(base, '/account/messages')}`,
    );
  }
  const shown = new Set(sections.flat().flatMap((l) => l.match(/https?:\/\/\S+/g) ?? []));
  const escalation = links.find((l) => l.startsWith('For the shop team'));
  const extraLinks = shown.size
    ? escalation
      ? [escalation]
      : []
    : [...new Set(links)].filter((l) => !shown.has(l)).slice(0, 1);
  if (extraLinks.length) sections.push(extraLinks);

  const parts = sections.filter((s) => s.length).map((s) => s.join('\n'));
  let text = parts.join('\n\n');
  if (text.length > MAX_REPLY_CHARS) {
    // Keep the beginning (intro, answer, the main card); never cut inside a link.
    const lines = text.split('\n');
    const kept = [];
    let size = 0;
    for (const line of lines) {
      if (size + line.length + 1 > MAX_REPLY_CHARS - 40) break;
      kept.push(line);
      size += line.length + 1;
    }
    text = `${kept.join('\n')}\n…(more on the website)`;
  }
  return text || 'Sorry, I could not prepare an answer. Please try again.';
}

const SALAAM_RE = /^(?:wa?[\s-]*alaikum|walaikum|as+ala+m|salaa?m|aoa)\b/i;
const GREETING_RE =
  /^(?:(?:hi|hello|hey|hiya|as+ala+m[\s-]*o?[\s-]*alaikum|salaa?m|wa?[\s-]*alaikum[\s-]*(?:us|as)?[\s-]*salaa?m|aoa|good (?:morning|afternoon|evening))(?![\w-])(?: there)?[!,.\s😊👋🙂]*)/iu;
const SELF_INTRO_RE =
  /^(?:i['’]?m|i am|this is|it['’]s|mera naam|main)\s+flo\b[^.!?\n]*[.!?]*\s*(?:(?:i['’]?m|i am)\s+(?:an?\s+)?(?:ai|automated)[^.!?\n]*[.!?]*\s*)?/iu;
const SMALL_TALK_RE =
  /^(?:how (?:can|may) i (?:help|assist)(?: you)?(?: today)?|what can i (?:do|help with)(?: for you)?(?: today)?|(?:main )?(?:aap ki )?kya madad kar (?:sakta|sakti) hoon|bataiye,? kya madad chahiye)[?!.\s😊🙂]*$/iu;

/** Removes a leading "Hi!" / "I'm Flo, …" the model added despite the intro. */
export function stripGreeting(text) {
  let t = String(text ?? '').trim();
  for (let i = 0; i < 2; i += 1) {
    const before = t;
    t = t.replace(GREETING_RE, '').replace(SELF_INTRO_RE, '').trim();
    if (t === before) break;
  }
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

const isSmallTalk = (text) => SMALL_TALK_RE.test(String(text ?? '').trim());

/** Answers the customer's own greeting in kind: "Hi" → "Hi!", salaam/AoA → "Walaikum assalam!". */
export function greetingReply(customerText) {
  const t = String(customerText ?? '').trim();
  if (SALAAM_RE.test(t)) return 'Walaikum assalam!';
  const m = t.match(/^(hi|hello|hey|hiya|good (?:morning|afternoon|evening))(?![\w-])/i);
  if (!m) return 'Hi!';
  const word = m[1].toLowerCase();
  return `${word[0].toUpperCase()}${word.slice(1)}!`;
}

/**
 * The single first-message introduction (AI disclosure): the customer's greeting answered in
 * kind, then who Flo is. Standalone when the customer only greeted.
 */
export function introText({ standalone = false, greeting = 'Hi!' } = {}) {
  return standalone
    ? `${greeting} I am Flo - your RentFlow AI assistant, how can I help you today?`
    : `${greeting} I am Flo - your RentFlow AI assistant.`;
}

export function helpText({ linked, appBaseUrl }) {
  return [
    "*Flo — RentFlow's AI assistant* (automated, not a person)",
    'Ask me about equipment, packages, prices, availability or planning an event, in English or Roman Urdu.',
    linked
      ? 'You can also ask about your rentals, extensions, invoices and receipts. Requests are always confirmed on the website.'
      : `To ask about your own rentals, sign in on the website and connect WhatsApp in your account settings: ${linkFor(appBaseUrl, '/account')}`,
    'Commands: HELP · RESET (start over) · STOP (no more replies) · START' +
      (linked ? ' · DISCONNECT (unlink this WhatsApp)' : ''),
    `For the shop team, use Messages on the website: ${linkFor(appBaseUrl, '/account/messages')}`,
  ].join('\n');
}
