/**
 * Text versions of Flo's structured website answers, for Chatwoot (which cannot show
 * RentFlow's interactive cards). The website keeps the real cards; agents get a readable
 * summary of what the customer saw.
 */
const PKR = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 0 });
const rs = (n) => (Number.isFinite(Number(n)) ? `Rs ${PKR.format(Math.round(Number(n)))}` : null);

const nameOf = (x) => x?.equipment?.name ?? x?.name ?? x?.equipment?.slug ?? x?.slug ?? null;

export function structuredText(structured) {
  if (!structured) return '';
  const lines = [String(structured.message ?? '').trim()];
  const cards = [];
  for (const r of structured.recommendations ?? []) {
    const name = nameOf(r);
    if (!name) continue;
    const price = rs(r.equipment?.pricePerDay ?? r.pricePerDay);
    cards.push(`• ${name}${price ? ` — ${price}/day` : ''}`);
  }
  if (structured.bundle?.items?.length) {
    cards.push(
      `• Bundle: ${structured.bundle.items
        .map((i) => `${nameOf(i) ?? '?'}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`)
        .join(', ')}`,
    );
  }
  for (const a of structured.alternatives ?? []) {
    const name = nameOf(a);
    if (name) cards.push(`• Alternative: ${name}`);
  }
  if (structured.comparison?.items?.length) {
    cards.push(
      `• Comparison: ${structured.comparison.items.map((i) => i.name ?? i.slug).join(' vs ')}`,
    );
  }
  const plan = structured.eventPlan;
  if (plan) {
    const total = rs(plan.totals?.upfront ?? plan.totals?.total);
    cards.push(
      `• Event plan: ${plan.requirements?.eventType ?? 'event'}${plan.period?.text ? `, ${plan.period.text}` : ''}${total ? `, est. ${total}` : ''}`,
    );
  }
  const proposal = structured.proposal;
  if (proposal) {
    cards.push(
      `• Rental proposal (${proposal.status ?? 'prepared'}) — the customer confirms it on the website`,
    );
  }
  if (structured.supportEscalation) {
    cards.push(
      `• Suggested a support request: ${structured.supportEscalation.summary ?? ''}`.trim(),
    );
  }
  if (cards.length) lines.push('', '[Cards shown on the website]', ...cards.slice(0, 12));
  return lines.join('\n').trim().slice(0, 4000);
}
