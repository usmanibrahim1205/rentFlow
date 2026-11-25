import { executeTool } from './tools.js';
import { availabilityFor } from './responses.js';

/**
 * Mandatory tool execution (Phase 8 follow-up). Prompt instructions are not
 * trusted to make the model call the tools a capability needs, so before an
 * answer is validated the orchestrator obtains the missing facts itself,
 * deterministically, through the SAME authorised tools:
 *
 *   recommendations / alternatives with known dates → availability check
 *   bundle with known dates                         → authoritative quote
 *   comparison                                      → catalogue details
 *   any cited reservation                           → ownership-checked record
 *
 * If dates are unknown, availability cannot be verified: the answer is marked
 * incomplete (and the UI says availability was not checked) — never filled in.
 */

const REFERENCE = /\bRF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}\b/gi;
const slugOf = (value) => String(value ?? '').toLowerCase();

/** The rental period the answer is about: page context first, else the single checked period. */
export function knownPeriod(selection, verified) {
  if (selection?.startAt && selection?.endAt) {
    return { startAt: selection.startAt, endAt: selection.endAt };
  }
  if (verified.periods.size === 1) {
    const [startAt, endAt] = [...verified.periods][0].split('|');
    return { startAt, endAt };
  }
  return null;
}

const sameInstant = (a, b) => new Date(a).getTime() === new Date(b).getTime();

export async function ensureRequiredData(args, ctx, { selection, quantity, log }) {
  const { verified } = ctx;
  const a = args && typeof args === 'object' ? args : {};
  const list = (v) => (Array.isArray(v) ? v : []);
  const autoFetched = [];
  const incomplete = [];
  const run = async (name, toolArgs) => {
    const started = Date.now();
    const result = await executeTool({ name, args: toolArgs }, ctx);
    log({
      name,
      ok: Boolean(result.ok),
      errorCode: result.ok ? null : (result.error?.code ?? 'ERROR'),
      durationMs: Date.now() - started,
      auto: true,
    });
    if (result.ok) autoFetched.push(name);
    return result;
  };

  // Comparison needs catalogue specifications for every compared item.
  for (const slug of list(a.comparison?.equipment).slice(0, 4).map(slugOf)) {
    if (/^[a-z0-9-]{1,80}$/.test(slug) && !verified.equipment.has(slug)) {
      await run('getEquipmentDetails', { equipment: slug });
    }
  }

  const period = knownPeriod(selection, verified);
  // Items whose availability must be known for the answer's period.
  const wanted = new Map();
  const want = (slug, qty) => {
    const s = slugOf(slug);
    if (!verified.equipment.has(s)) return; // unknown slugs are rejected by validation
    wanted.set(s, Math.max(wanted.get(s) ?? 0, Math.min(20, Number(qty) || 1)));
  };
  for (const r of list(a.recommendations)) want(r?.equipment, r?.quantity ?? quantity);
  for (const x of list(a.alternatives)) want(x?.equipment, quantity);
  for (const s of list(a.comparison?.equipment)) want(s, 1);

  const bundleItems = new Map();
  for (const i of list(a.bundle?.items)) {
    const s = slugOf(i?.equipment);
    if (verified.equipment.has(s)) {
      bundleItems.set(s, Math.min(20, (bundleItems.get(s) ?? 0) + (Number(i?.quantity) || 1)));
    }
  }

  if (period) {
    const missing = [...wanted].filter(([slug]) => {
      const current = availabilityFor(verified, slug);
      return (
        current.status === 'unchecked' ||
        !sameInstant(current.startAt, period.startAt) ||
        !sameInstant(current.endAt, period.endAt)
      );
    });
    if (missing.length) {
      await run('checkAvailability', {
        items: missing.slice(0, 8).map(([equipment, q]) => ({ equipment, quantity: q })),
        ...period,
      });
    }
    if (bundleItems.size) {
      const quoted = verified.quotes.some(
        (q) =>
          sameInstant(q.startAt, period.startAt) &&
          sameInstant(q.endAt, period.endAt) &&
          q.lines.length === bundleItems.size &&
          q.lines.every((l) => bundleItems.get(l.equipment) === l.quantity),
      );
      if (!quoted) {
        await run('calculateQuote', {
          items: [...bundleItems].map(([equipment, q]) => ({ equipment, quantity: q })),
          packages: [],
          ...period,
        });
      }
    }
  } else if (wanted.size || bundleItems.size) {
    incomplete.push('availability_not_checked_no_dates');
  }

  // Cited reservations must come from the customer's own, current record.
  const refs = new Set(
    [
      ...list(a.actions).map((x) => x?.reference),
      a.supportEscalation?.reference,
      ...String(a.message ?? '').matchAll(REFERENCE),
    ]
      .map((r) => (Array.isArray(r) ? r[0] : r))
      .filter((r) => typeof r === 'string' && /^RF-[A-Z0-9]{6}$/i.test(r))
      .map((r) => r.toUpperCase()),
  );
  for (const reference of [...refs].slice(0, 3)) {
    if (!verified.rentals.has(reference)) await run('getMyRentalDetails', { reference });
  }

  return { autoFetched, incomplete, period };
}
