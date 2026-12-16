import mongoose from 'mongoose';
import { z } from 'zod';
import { op } from '../../utils/query.js';
import { Category } from '../inventory/category.model.js';
import { Equipment } from '../inventory/equipment.model.js';
import { RentalPackage } from '../packages/package.model.js';
import { BusinessPeriodError, periodSchema, resolveBusinessPeriod } from './periods.js';

/** Shared helpers for the Flo for Business tools (Batch AI-2). */

export const STATUS_LABELS = Object.freeze({
  pending_confirmation: 'Awaiting your approval',
  confirmed: 'Approved — not yet prepared',
  preparing: 'Being prepared',
  ready_for_pickup: 'Ready for pickup',
  active: 'With the customer',
  overdue: 'Overdue',
  partially_returned: 'Partially returned',
  awaiting_inspection: 'Returned — awaiting inspection',
  completed: 'Completed',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  expired: 'Expired (not approved in time)',
});

export const EXTENSION_STATUS_LABELS = Object.freeze({
  pending: 'Waiting for your decision',
  awaiting_customer: 'Revised terms sent — waiting for the customer',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  expired: 'Expired',
});

const TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
/** Pakistan time for people ("Tue, 15 Dec 2026, 10:00 PKT"). */
export const pkt = (date) => (date ? `${TIME.format(new Date(date))} PKT` : null);
export const pktDate = (date) => (date ? DATE.format(new Date(date)) : null);

export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const toId = (v) => new mongoose.Types.ObjectId(String(v));
export const isId = (v) => mongoose.isValidObjectId(v) && /^[a-f0-9]{24}$/i.test(String(v));

/** Untrusted stored text (names, notes, reviews) → bounded single-line DATA for the model. */
export const dataText = (value, max = 160) =>
  String(value ?? '')
    // eslint-disable-next-line no-control-regex -- strips control characters on purpose
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export const toolError = (code, message, extra = {}) => ({
  ok: false,
  error: { code, message, ...extra },
});

export const REFERENCE = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^RF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/, 'A rental reference looks like RF-ABC234');
export const NAME_QUERY = z.string().trim().min(2).max(80);
export const LIMIT = (max, def) => z.number().int().min(1).max(max).default(def);
export const ISO_DATETIME = z.iso.datetime({ offset: true });

/** Parses an optional period argument; `fallback` is a preset name. */
export function periodFrom(spec, fallback, now) {
  try {
    return { period: resolveBusinessPeriod(spec ?? { preset: fallback }, now) };
  } catch (error) {
    if (error instanceof BusinessPeriodError)
      return { error: toolError('INVALID_PERIOD', error.message) };
    throw error;
  }
}
export { periodSchema };

/**
 * Resolves a catalogue name to records: an exact slug or name wins; otherwise every word of
 * the query must appear in the name (case-insensitive). Archived records are included only
 * when nothing active matches. Returns { match } or { matches } (needs clarification) or {}.
 */
async function resolveByName(Model, query, { extra = {}, fields, populate } = {}) {
  const q = String(query).trim();
  const lower = q.toLowerCase();
  const find = (filter) => {
    let cursor = Model.find({ ...filter, ...extra }, fields).limit(12);
    if (populate) cursor = cursor.populate(populate);
    return cursor.lean();
  };
  const exact = await find({
    $or: [{ slug: lower }, { name: new RegExp(`^${escapeRegex(q)}$`, 'i') }],
  });
  const exactSlug = exact.find((record) => record.slug === lower);
  if (exactSlug) return { match: exactSlug };
  if (exact.length === 1) return { match: exact[0] };
  const words = lower
    .split(/[\s-]+/)
    .filter((w) => w.length > 1)
    .slice(0, 6);
  if (!words.length) return {};
  const all = await find({
    $and: words.map((w) => ({ name: new RegExp(escapeRegex(w), 'i') })),
  });
  const active = all.filter((r) => r.status !== 'archived');
  const list = active.length ? active : all;
  if (list.length === 1) return { match: list[0] };
  if (list.length > 1) return { matches: list.slice(0, 8) };
  return {};
}

export const resolveEquipment = (query) =>
  resolveByName(Equipment, query, {
    fields: { name: 1, slug: 1, category: 1, status: 1, pricing: 1, brand: 1, model: 1 },
    populate: { path: 'category', select: 'name slug status' },
  });
export const resolvePackage = (query) =>
  resolveByName(RentalPackage, query, {
    populate: {
      path: 'components.equipment',
      select: 'name slug status pricing category',
      populate: { path: 'category', select: 'name slug status' },
    },
  });
export const resolveCategory = (query) =>
  resolveByName(Category, query, { fields: { name: 1, slug: 1, status: 1 } });

/** Tool answer when a name matches several records: the vendor must choose. */
export const clarification = (kind, matches) => ({
  ok: true,
  data: {
    needsClarification: true,
    message: `Several ${kind} records match. Ask the user which one they mean; do not pick one.`,
    matches: matches.map((m) => ({ name: m.name, slug: m.slug, status: m.status ?? 'active' })),
  },
});

export const notFound = (kind, query) =>
  toolError(
    'NOT_FOUND',
    `No ${kind} matches "${dataText(query, 60)}". Ask the user to check the name.`,
  );

/** Items of a reservation as "Name ×2, Other ×1" (bounded). */
export const itemsSummary = (r, max = 4) => {
  const lines = (r.items ?? []).map((i) => `${dataText(i.equipmentName, 60)} ×${i.quantity}`);
  return lines.length > max
    ? `${lines.slice(0, max).join(', ')} +${lines.length - max} more`
    : lines.join(', ');
};

/** Allocated units prepared / total (preparation progress). */
export function preparationProgress(r) {
  const allocations = r.allocations ?? [];
  const total = allocations.length;
  const prepared = allocations.filter((a) => a.state !== 'allocated').length;
  return { prepared, total, percent: total ? Math.round((prepared / total) * 100) : null };
}

export const activeEquipmentFilter = () => ({ status: op({ $ne: 'archived' }) });
