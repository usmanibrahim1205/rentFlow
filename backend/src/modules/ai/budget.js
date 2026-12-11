/**
 * Budget enforcement for the customer assistant (Phase 8 follow-up).
 *
 * The budget is read deterministically from the customer's message (the
 * model may only supply one when nothing could be parsed). Every comparison
 * uses authoritative figures: the quotation service's rental subtotal,
 * deposit total and total payable for the exact items, quantities and
 * period. Without dates only a clearly labelled PRELIMINARY per-day estimate
 * is possible. A selection is never "within budget" unless the verified
 * figure is at or below the budget.
 */

const NUMBER = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*(k|thousand|hazar|hazaar|ہزار)?/i;
const MONEY_CONTEXT =
  // Batch D: "rs" / "pkr" only as whole words — "outdoors" or "hours" are not money words
  // (a guest count such as "150 guests outdoors" was read as a Rs 150 budget).
  /(?:budget|under|below|upto|up to|max(?:imum)?|within|tak|se kam|\brs\b\.?|\bpkr\b|rupees?|rupay|rupaye|روپے|بجٹ)/i;

function toAmount(match) {
  const n = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const scaled = match[2] ? n * 1000 : n;
  return Number.isSafeInteger(Math.round(scaled)) && scaled > 0 ? Math.round(scaled) : null;
}

export const PER_DAY =
  /(?:per|a|\/|each)\s*day|daily|per din|\bdin\b|roz(?:ana)?|ek din|فی دن|یومیہ|روزانہ/i;
export const UPFRONT =
  /upfront|up-front|total payable|in total|altogether|including (?:the )?deposit|deposit (?:included|ke saath|samait|bhi)|سمیت|کل رقم/i;
export const RENTAL_ONLY =
  /rental only|rent only|only (?:the )?rent|excluding (?:the )?deposit|without (?:the )?deposit|deposit (?:alag|ke ilawa)|kiraya|کرایہ/i;

/**
 * { amount, per: 'day' | 'total', basis: 'rental' | 'upfront' | 'unclear' } or null.
 * `per` is 'total' unless the message clearly says per day.
 */
// Phase 10C (live finding): budgets written as number words — "پانچ ہزار" (Urdu script)
// or "paanch hazar" (Roman Urdu) — are read as amounts. Units 1–10, 15, 20, 25, 50
// thousand and the halves "ڈیڑھ" (1.5) / "ڈھائی" (2.5). Anything else is left unparsed.
const NUMBER_WORDS = [
  [/(?:ایک|ek)/, 1],
  [/(?:ڈیڑھ|dairh|derh)/, 1.5],
  [/(?:دو|do)/, 2],
  [/(?:ڈھائی|dhai)/, 2.5],
  [/(?:تین|teen)/, 3],
  [/(?:چار|char|chaar)/, 4],
  [/(?:پانچ|panch|paanch)/, 5],
  [/(?:چھ|chay|chhe|che)/, 6],
  [/(?:سات|saat|sat)/, 7],
  [/(?:آٹھ|aath|aat)/, 8],
  [/(?:نو|nau)/, 9],
  [/(?:دس|das)/, 10],
  [/(?:پندرہ|pandrah|pandra)/, 15],
  [/(?:بیس|bees)/, 20],
  [/(?:پچیس|pachees|pachis)/, 25],
  [/(?:پچاس|pachas|pachaas)/, 50],
];
function numberWords(value) {
  let out = value;
  for (const [word, n] of NUMBER_WORDS) {
    out = out.replace(
      new RegExp(
        String.raw`(^|[^\p{L}\p{M}])(?:${word.source})\s*(?:ہزار|hazar|hazaar)(?=$|[^\p{L}\p{M}])`,
        'giu',
      ),
      (_, lead) => `${lead}${n * 1000}`,
    );
  }
  return out;
}

export function parseBudget(text) {
  // Phase 10C: Urdu digits (۵۰۰۰) are read like ASCII digits.
  const value = numberWords(String(text ?? '')).replace(/[۰-۹٠-٩]/g, (d) =>
    String((d.charCodeAt(0) - (d.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)) % 10),
  );
  if (!/budget|under|below|upto|up to|within|tak|se kam|max|بجٹ|تک/i.test(value)) return null;
  // The first number that sits near a money/budget word.
  const pattern = new RegExp(NUMBER.source, 'gi');
  for (const match of value.matchAll(pattern)) {
    const around = value.slice(Math.max(0, match.index - 25), match.index + match[0].length + 25);
    if (!MONEY_CONTEXT.test(around)) continue;
    const amount = toAmount(match);
    if (!amount || amount < 100) continue;
    return {
      amount,
      per: PER_DAY.test(value) ? 'day' : 'total',
      basis: RENTAL_ONLY.test(value) ? 'rental' : UPFRONT.test(value) ? 'upfront' : 'unclear',
      source: 'message',
    };
  }
  return null;
}

const days = (quote) => Math.max(1, quote.billableHours / 24);

/**
 * Compares a verified selection against the budget.
 * - `quote`: authoritative quote (exact items/quantities/period) or null;
 * - `items`: [{ pricing: { dailyRate, securityDeposit }, quantity }] for the
 *   preliminary (undated) estimate.
 * Returns { status, preliminary, compared, explanation, needsBasis }.
 *   status: within | exceeds | depends_on_basis | insufficient_information
 */
export function evaluateBudget(budget, { quote, items }) {
  if (!budget) return null;
  const { amount, per } = budget;
  let basis = budget.basis;
  if (quote) {
    const t = quote.totals;
    const rental = per === 'day' ? Math.ceil(t.rentalSubtotal / days(quote)) : t.rentalSubtotal;
    // A refundable deposit is paid once; a per-day budget compares rental only.
    if (per === 'day' && basis === 'unclear') basis = 'rental';
    const upfront = t.totalPayable;
    const compared = {
      rentalCharge: t.rentalSubtotal,
      rentalPerDay: Math.ceil(t.rentalSubtotal / days(quote)),
      deposit: t.depositTotal,
      totalUpfront: upfront,
    };
    let status;
    if (basis === 'rental') status = rental <= amount ? 'within' : 'exceeds';
    else if (basis === 'upfront') status = upfront <= amount ? 'within' : 'exceeds';
    else if (upfront <= amount) status = 'within';
    else if (rental > amount) status = 'exceeds';
    else status = 'depends_on_basis'; // rental fits, rental + deposit does not
    return {
      ...budget,
      basis,
      status,
      preliminary: false,
      compared,
      needsBasis: status === 'depends_on_basis',
    };
  }
  const list = (items ?? []).filter((i) => i?.pricing);
  if (!list.length)
    return { ...budget, status: 'insufficient_information', preliminary: true, compared: null };
  const perDay = list.reduce((s, i) => s + i.pricing.dailyRate * (i.quantity ?? 1), 0);
  const deposit = list.reduce((s, i) => s + i.pricing.securityDeposit * (i.quantity ?? 1), 0);
  const compared = { rentalPerDay: perDay, deposit };
  if (per !== 'day') {
    // A total budget cannot be checked without knowing how many days.
    return { ...budget, status: 'insufficient_information', preliminary: true, compared };
  }
  return {
    ...budget,
    basis: basis === 'unclear' ? 'rental' : basis,
    status: perDay <= amount ? 'within' : 'exceeds',
    preliminary: true,
    compared,
  };
}

const rs = (n) => `Rs ${Number(n).toLocaleString('en-US')}`;

/** Backend-written, customer-facing budget statement (never model text). */
export function budgetFact(check) {
  if (!check) return null;
  const target = `${rs(check.amount)}${check.per === 'day' ? ' per day' : ''}`;
  if (check.status === 'insufficient_information') {
    return `Budget ${target}: cannot be checked yet — rental dates are needed for an exact quote.`;
  }
  const c = check.compared;
  if (check.preliminary) {
    return `Preliminary estimate (no dates): ${rs(c.rentalPerDay)} per day in rental charges for the selection, plus ${rs(c.deposit)} refundable deposit — ${check.status === 'within' ? 'within' : 'over'} your ${target} budget. The exact quote may differ.`;
  }
  const base = `Verified quote: rental ${rs(c.rentalCharge)}${check.per === 'day' ? ` (${rs(c.rentalPerDay)} per day)` : ''}, refundable deposit ${rs(c.deposit)}, total upfront ${rs(c.totalUpfront)}.`;
  if (check.status === 'depends_on_basis') {
    return `${base} The rental charge fits your ${target} budget, but the total upfront payment (rental + deposit) does not.`;
  }
  const what = check.basis === 'upfront' ? 'total upfront payment' : 'rental charge';
  return `${base} The ${what} is ${check.status === 'within' ? 'within' : 'over'} your ${target} budget.`;
}

export const WITHIN_BUDGET_CLAIM =
  /within (?:your |the )?budget|under (?:your |the )?budget|fits? (?:in |within )?(?:your|the) budget|in (?:your|the) budget|affordable|budget (?:ke )?andar|budget mein|بجٹ (?:کے اندر|میں)/i;
