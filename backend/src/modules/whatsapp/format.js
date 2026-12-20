/**
 * Renders one grounded Flo answer as a WhatsApp message.
 *
 * The reply can include model prose, with URLs removed. Structured prices, plan figures,
 * request terms, document numbers and links are built from verified data. Links are plain
 * website paths: they carry no token, authenticate nothing and change nothing — the page
 * asks the customer to sign in and to confirm explicitly.
 */

// Match the flo_reply pass-through template's transport limit.
export const MAX_REPLY_CHARS = 1600;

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

/** Model text for WhatsApp: no URLs or Markdown headings, tidy whitespace. */
export function cleanModelText(text) {
  return String(text ?? '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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

const translate = (language) => (en, romanUrdu, urdu) =>
  language === 'ur' ? urdu : language === 'roman_ur' ? romanUrdu : en;

function totalsLine(t, say) {
  const rent = rs(t.rentalSubtotal);
  const deposit = rs(t.depositTotal);
  const upfront = rs(t.totalPayable);
  return say(
    `Rental ${rent} + refundable deposits ${deposit} = ${upfront} upfront`,
    `Rent ${rent} + refundable deposit ${deposit} = pehle ${upfront} dene hain`,
    `کرایہ ${rent} + قابلِ واپسی ضمانت ${deposit} = شروع میں کل ${upfront}`,
  );
}

function planSection(plan, say) {
  if (!plan?.items?.length) return [];
  const lines = [
    say(
      '*Event plan — estimate only, not a reservation*',
      '*Event plan — sirf andaaza hai, booking nahi hui*',
      '*ایونٹ پلان۔ یہ صرف تخمینہ ہے، بکنگ نہیں ہوئی۔*',
    ),
  ];
  if (plan.period?.text) lines.push(`${plan.period.text} (${plan.period.duration ?? ''})`.trim());
  for (const item of plan.items.slice(0, 8)) {
    const short = item.availability && item.availability.available === false;
    lines.push(
      `• ${item.quantity} × ${clip(item.name)} — ${rs(item.rentalCharge)}${
        item.role === 'optional' ? say(' (optional)', ' (optional)', ' (اختیاری)') : ''
      }${
        short
          ? say(
              ` — only ${item.availability.availableQuantity ?? 0} available`,
              ` — sirf ${item.availability.availableQuantity ?? 0} available`,
              ` — صرف ${item.availability.availableQuantity ?? 0} دستیاب`,
            )
          : ''
      }`,
    );
  }
  lines.push(totalsLine(plan.totals ?? {}, say));
  if (plan.budget?.explanation)
    lines.push(`${say('Budget', 'Budget', 'بجٹ')}: ${clip(plan.budget.explanation, 200)}`);
  const alternatives = plan.items
    .flatMap((i) => (i.alternatives ?? []).map((a) => clip(a.name, 60)))
    .slice(0, 2);
  if (alternatives.length)
    lines.push(
      `${say('Available alternatives', 'Doosre available options', 'دیگر دستیاب آپشنز')}: ${alternatives.join(', ')}`,
    );
  for (const note of (plan.limitations ?? []).slice(0, 1))
    lines.push(`${say('Note', 'Note', 'نوٹ')}: ${clip(note, 160)}`);
  return lines;
}

function proposalSection(proposal, base, say) {
  if (!proposal) return [];
  if (!proposal.confirmable) {
    const short = (proposal.availability ?? []).filter((a) => !a.available);
    return [
      say(
        '*Not available for those dates* — nothing can be requested.',
        '*Un dates par available nahi hai*, is liye request nahi bhej sakte.',
        '*ان تاریخوں پر دستیاب نہیں*، اس لیے درخواست نہیں بھیج سکتے۔',
      ),
      ...short.slice(0, 3).map((a) => {
        const count = a.availableQuantity ?? 0;
        const total = a.requestedQuantity;
        return `• ${clip(a.name)}: ${say(`${count} of ${total} free`, `${total} mein se ${count} available`, `${total} میں سے ${count} دستیاب`)}`;
      }),
    ];
  }
  const lines = [
    say(
      '*Rental request ready to review — NOT submitted yet*',
      '*Rental request review ke liye tayyar hai. Abhi bheji nahi gayi.*',
      '*کرائے کی درخواست دیکھنے کے لیے تیار ہے۔ ابھی بھیجی نہیں گئی۔*',
    ),
  ];
  if (proposal.period) lines.push(`${proposal.period} (${proposal.duration ?? ''})`.trim());
  for (const line of (proposal.lines ?? []).slice(0, 8)) {
    lines.push(
      `• ${line.quantity} × ${clip(line.name)} — ${rs(line.rentalCharge)} (${say('deposit', 'deposit', 'ضمانت')} ${rs(line.deposit)})`,
    );
  }
  lines.push(totalsLine(proposal.totals ?? {}, say));
  const deadline = pkt(proposal.expiresAt);
  lines.push(
    say(
      `To submit it, sign in and confirm on the website${deadline ? ` before ${deadline}` : ''} (it is confirmed once the shop approves it or your advance payment is verified, as shown on the website):`,
      `Website par sign in karke ${deadline ? `${deadline} se pehle ` : ''}request confirm karein. Shop ki approval ya advance payment verify hone par booking confirm hogi.`,
      `درخواست بھیجنے کے لیے ویب سائٹ پر سائن ان کریں اور ${deadline ? `${deadline} سے پہلے ` : ''}تصدیق کریں۔ دکان کی منظوری یا ایڈوانس ادائیگی کی تصدیق کے بعد بکنگ کنفرم ہوگی۔`,
    ),
  );
  lines.push(linkFor(base, `/account/requests/${encodeURIComponent(proposal.id)}`));
  return lines;
}

function extensionSection(quotes, base, say) {
  const q = quotes?.[quotes.length - 1];
  if (!q) return [];
  const lines = [
    say(
      `*Extension estimate for ${q.reference}* — not requested yet`,
      `*${q.reference} ki extension ka andaaza* — request abhi nahi bheji gayi`,
      `*${q.reference} کی توسیع کا تخمینہ*۔ ابھی درخواست نہیں بھیجی گئی۔`,
    ),
  ];
  lines.push(
    `${say('Return', 'Wapsi', 'واپسی')}: ${q.currentReturnTime ?? ''} → ${q.newReturnTime ?? ''}`,
  );
  if (q.available === false) {
    lines.push(
      say(
        'The equipment is not free for that time, so it cannot be extended to it.',
        'Us waqt equipment available nahi hai, is liye extension nahi ho sakti.',
        'اس وقت سامان دستیاب نہیں، اس لیے توسیع نہیں ہو سکتی۔',
      ),
    );
    return lines;
  }
  lines.push(
    say(
      `Additional charge: ${rs(q.totalCharge)}. Request it on the website — it is approved automatically when the time is free and the price unchanged (once paid, if anything is due); otherwise the shop decides:`,
      `Extra charge ${rs(q.totalCharge)} hai. Website par request bhejein. Shop ki approval chahiye hogi.`,
      `اضافی چارج ${rs(q.totalCharge)} ہے۔ ویب سائٹ پر درخواست دیں۔ دکان کی منظوری ضروری ہے۔`,
    ),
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

function documentsSection(documents, base, say) {
  if (!documents?.length) return [];
  const byRef = new Map();
  for (const d of documents) {
    if (!byRef.has(d.reference)) byRef.set(d.reference, []);
    byRef.get(d.reference).push(d);
  }
  const lines = [
    say(
      '*Your documents* (download on the website after signing in)',
      '*Aap ke documents* (website par sign in karke download karein)',
      '*آپ کی دستاویزات* (ویب سائٹ پر سائن ان کر کے ڈاؤن لوڈ کریں)',
    ),
  ];
  for (const [ref, docs] of [...byRef.entries()].slice(0, 3)) {
    for (const d of docs.slice(0, 4)) {
      lines.push(`• ${d.number} — ${clip(d.title, 40)} — ${rs(d.total)} (${ref})`);
    }
    lines.push(linkFor(base, `/account/reservations/${encodeURIComponent(ref)}`));
  }
  return lines;
}

function rentalsSection(rentals, base, say) {
  if (!rentals?.length) return [];
  const lines = [];
  for (const r of rentals.slice(0, 3)) {
    lines.push(
      `• ${r.reference} — ${clip(r.stage ?? r.status, 40)} — ${clip(r.pickupTime, 40)} ${say('to', 'se', 'تا')} ${clip(r.returnTime, 40)}${say('', ' tak', '')}`,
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

function recommendationSection(recommendations, base, say) {
  if (!recommendations?.length) return [];
  const lines = [];
  for (const rec of recommendations.slice(0, 2)) {
    const e = rec.equipment ?? {};
    if (!e.slug) continue;
    const price =
      e.pricing?.dailyRate != null
        ? ` — ${rs(e.pricing.dailyRate)}${say('/day', ' per din', ' یومیہ')}`
        : '';
    const deposit =
      e.pricing?.securityDeposit != null
        ? ` + ${rs(e.pricing.securityDeposit)} ${say('deposit', 'deposit', 'ضمانت')}`
        : '';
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
export function formatWhatsappReply({ response, extras = {}, appBaseUrl, linked, escalationLine }) {
  const base = appBaseUrl;
  const say = translate(response?.language);
  const sections = [];
  const message = cleanModelText(response?.message);

  const plan = extras.eventPlan ?? response?.eventPlan ?? null;
  sections.push(planSection(plan, say));
  if (linked) {
    sections.push(proposalSection(extras.proposal ?? response?.rentalProposal ?? null, base, say));
    sections.push(extensionSection(extras.extensionQuotes, base, say));
    sections.push(documentsSection(extras.documents, base, say));
    sections.push(rentalsSection(response?.rentals, base, say));
  }
  if (!plan) sections.push(recommendationSection(response?.recommendations, base, say));

  const links = [];
  for (const action of response?.actions ?? []) {
    if (!linked && PRIVATE_ACTIONS.has(action.type)) continue;
    const path = ACTION_PATHS[action.type]?.(action.params ?? {});
    if (path) links.push(linkFor(base, path));
  }
  // With the Chatwoot desk the caller supplies the line (an offer to connect, or nothing).
  const escalation = !response?.supportEscalation
    ? null
    : escalationLine !== undefined
      ? escalationLine || null
      : `${say(
          'For the shop team, use Messages on the website:',
          'Shop se baat karne ke liye website par Messages kholein:',
          'دکان سے بات کرنے کے لیے ویب سائٹ پر Messages کھولیں۔',
        )} ${linkFor(base, '/account/messages')}`;
  const shown = new Set(sections.flat().flatMap((l) => l.match(/https?:\/\/\S+/g) ?? []));
  const extraLinks = shown.size ? [] : links.slice(0, 1);
  if (escalation && (escalationLine || shown.size || !extraLinks.length))
    extraLinks.push(escalation);
  if (extraLinks.length) sections.push(extraLinks);

  const parts = sections.filter((s) => s.length).map((s) => s.join('\n'));
  let details = parts.join('\n\n');
  const detailsLimit = message ? MAX_REPLY_CHARS - 300 : MAX_REPLY_CHARS;
  if (details.length > detailsLimit) {
    // Preserve complete verified lines and leave room for the answer.
    const lines = details.split('\n');
    const kept = [];
    let size = 0;
    const lastLink = lines.findLast((line) => /^https?:\/\/\S+$/.test(line));
    const linkReserve = lastLink && lastLink.length < detailsLimit ? lastLink.length + 1 : 0;
    for (const line of lines) {
      if (size + line.length + 1 > detailsLimit - linkReserve) break;
      kept.push(line);
      size += line.length + 1;
    }
    if (linkReserve && !kept.includes(lastLink)) kept.push(lastLink);
    details = kept.join('\n');
  }
  const available = MAX_REPLY_CHARS - (details ? details.length + 2 : 0);
  const prose =
    message.length > available
      ? `${message
          .slice(0, available - 1)
          .replace(/[\uD800-\uDBFF]$/u, '')
          .trimEnd()}…`
      : message;
  const text = [prose, details].filter(Boolean).join('\n\n');
  return (
    text ||
    say(
      'Sorry, I could not prepare an answer. Please try again.',
      'Abhi jawab nahi de saka. Dobara try karein?',
      'ابھی جواب نہیں دے سکا۔ دوبارہ کوشش کریں۔',
    )
  );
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
