import { createHash } from 'node:crypto';
import { ApiError } from '../../../utils/ApiError.js';
import { op } from '../../../utils/query.js';
import { Reservation } from '../../reservations/reservation.model.js';
import { businessMidnight, nextDay } from '../../reservations/time.js';
import { VENDOR_ROUTES, link } from '../blocks.js';
import { STATUS_LABELS, dataText, escapeRegex, isId, pkt } from '../common.js';

/**
 * Batch AI-3 — helpers shared by the vendor action kinds.
 *
 * A kind's `prepare` returns ONE of:
 *   { needs }   mandatory information is missing or invalid → Flo asks the vendor
 *   { clarify } several records match → Flo asks which one (never picks)
 *   { blocked } the operation is not possible right now (lifecycle, conflicts…) → explained
 *   { ready }   a complete, validated proposal (target, params, preview, baseline)
 */

export const needs = (missing, message, extra = {}) => ({
  needs: { missing: [].concat(missing), message, ...extra },
});
export const clarify = (kind, matches, message) => ({
  clarify: {
    kind,
    matches,
    message: message ?? `Several ${kind} records match. Ask which one is meant; do not pick one.`,
  },
});
export const blocked = (code, message, extra = {}) => ({ blocked: { code, message, ...extra } });

/** Stable fingerprint of the record state a preview was computed from. */
export const fingerprint = (value) =>
  createHash('sha256')
    .update(JSON.stringify(value ?? null))
    .digest('hex')
    .slice(0, 32);

export const statusLabel = (status) => STATUS_LABELS[status] ?? String(status).replaceAll('_', ' ');
export const text = (value, max = 200) => dataText(value, max);
export const period = (r) => `${pkt(r.startAt)} → ${pkt(r.endAt)}`;
export const reservationLink = (r) =>
  link(`Open ${r.reference}`, VENDOR_ROUTES.reservation(String(r._id)));

/** An ApiError thrown by an existing service, as a short `blocked` explanation. */
export function fromServiceError(error) {
  if (error instanceof ApiError && error.statusCode < 500)
    return blocked(error.code ?? 'NOT_ALLOWED', text(error.message, 300));
  throw error;
}

const REF = /^RF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

/** A rental by reference (vendor view: every rental of the shop). */
export async function rentalByReference(reference) {
  const ref = String(reference ?? '')
    .trim()
    .toUpperCase();
  if (!REF.test(ref)) return null;
  return Reservation.findOne({ reference: ref });
}

const karachiDate = (date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(date);

/** "today" | "tomorrow" | YYYY-MM-DD → [start, end) of that Pakistan business day. */
export function dayRange(day, now) {
  const today = karachiDate(now);
  const iso =
    day === 'tomorrow' ? nextDay(today) : day === 'today' || !day ? today : String(day).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  return [businessMidnight(iso), businessMidnight(nextDay(iso)), iso];
}

/**
 * Resolves the rental a vendor means: an exact reference, or words (customer name, note,
 * equipment) plus an optional pickup day. Several matches → clarification, never a guess.
 */
export async function resolveRental({ reference, search, day, statuses }, now) {
  if (reference) {
    const doc = await rentalByReference(reference);
    if (!doc)
      return needs(
        'reference',
        `No rental has the reference "${text(reference, 20)}". Ask the vendor to check it.`,
      );
    return { doc };
  }
  if (!search && !day) return needs('reference', 'Ask which rental (its RF- reference) is meant.');
  const clauses = [];
  if (statuses) clauses.push({ status: op({ $in: statuses }) });
  if (day) {
    const range = dayRange(day, now);
    if (!range) return needs('day', 'Use today, tomorrow or a date (YYYY-MM-DD).');
    clauses.push({ startAt: op({ $gte: range[0], $lt: range[1] }) });
  }
  const words = String(search ?? '')
    .toLowerCase()
    .split(/[\s,]+/)
    .filter((w) => w.length > 2 && !['the', 'and', 'for', 'rental', 'event', 'booking'].includes(w))
    .slice(0, 5);
  for (const w of words) {
    const rx = new RegExp(escapeRegex(w), 'i');
    clauses.push({
      $or: [
        { 'customerSnapshot.fullName': rx },
        { customerNotes: rx },
        { vendorNotes: rx },
        { 'items.equipmentName': rx },
      ],
    });
  }
  const found = await Reservation.find(clauses.length ? { $and: clauses } : {})
    .sort({ startAt: 1 })
    .limit(9);
  if (found.length === 1) return { doc: found[0] };
  if (found.length === 0)
    return needs(
      'reference',
      'No matching rental was found. Ask the vendor for the rental reference (RF-…).',
    );
  return clarify(
    'rental',
    found.slice(0, 8).map((r) => ({
      reference: r.reference,
      customer: text(r.customerSnapshot?.fullName, 60),
      pickup: pkt(r.startAt),
      status: statusLabel(r.status),
      items: (r.items ?? []).map((i) => `${text(i.equipmentName, 50)} ×${i.quantity}`).join(', '),
    })),
  );
}

/** Lines of a reservation for an itemised preview. */
export const reservationLines = (r) =>
  (r.items ?? []).map((item, index) => ({
    label: `${item.quantity} × ${text(item.equipmentName, 80)}`,
    detail:
      (r.allocations ?? [])
        .filter((a) => a.itemIndex === index)
        .map((a) => a.assetCode)
        .filter(Boolean)
        .join(', ') ||
      (item.unitAssetCodes ?? []).join(', ') ||
      null,
    amount: item.pricing?.rentalCharge ?? null,
  }));

export const objectIdString = (v) => (isId(v) ? String(v) : null);
