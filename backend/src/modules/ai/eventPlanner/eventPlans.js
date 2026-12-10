import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../utils/ApiError.js';
import { op } from '../../../utils/query.js';
import { Category } from '../../inventory/category.model.js';
import { Equipment } from '../../inventory/equipment.model.js';
import { packagesService } from '../../packages/packages.js';
import { evaluateBudget } from '../budget.js';
import { AiRentalProposal, durationLabel, proposalView } from '../proposals.js';
import { sanitizeText } from '../responses.js';
import { eventRequirementsSchema } from './requirements.js';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Flo Event Planner (Batch D): catalogue-grounded event plans.
 *
 * A plan is an ESTIMATE, never a reservation. Building one:
 *
 *   strict requirements + selections (slugs, quantities, roles)
 *   → every listing resolved against the PUBLIC catalogue (active equipment in an active
 *     category; active packages whose components are all bookable) — unknown or archived
 *     references are refused, never guessed
 *   → ONE authoritative quote from the existing reservation service (period rules,
 *     package expansion, pricing, deposits, aggregate availability per equipment)
 *   → backend-computed rows, totals, essential/optional split, budget comparison
 *     (existing budget.js), bounded alternatives for unavailable equipment, package
 *     comparison, and limitations stated from what the catalogue does NOT record.
 *
 * Plans are bound to the session customer and the conversation. Any change builds a
 * NEW plan and supersedes the old one, so an outdated plan can never be submitted.
 * Submitting goes through the existing proposal flow (`proposals.prepare` → the
 * confirmation card → `proposals.confirm`): the plan itself reserves nothing and
 * records no business events. The model never supplies a price, total or stock level.
 *
 * Channel-independent: views are plain data, reusable by the Batch E WhatsApp channel.
 */

export const PLAN_TTL_MS = 30 * 60_000; // priced figures are "current" for 30 minutes
export const PLAN_STATUSES = Object.freeze([
  'current', // the latest plan of its conversation
  'proposing', // being turned into a rental request (short-lived claim)
  'proposed', // a rental request proposal was prepared from it
  'superseded', // replaced by a newer plan (requirements or selection changed)
  'closed', // its conversation was deleted
]);
export const MAX_PLAN_ITEMS = 8; // the reservation engine's per-request item cap for AI flows
export const MAX_PLAN_PACKAGES = 4;
const MAX_ALTERNATIVE_ROWS = 3;
const MAX_ALTERNATIVES = 4;
const MAX_PACKAGE_COMPARISONS = 2;

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use an identifier (slug) from a tool result')
  .max(80);
const role = z.enum(['essential', 'optional']).default('essential');
const purpose = z.string().trim().max(200).default('');

export const planSelectionSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        equipment: slug,
        quantity: z.number().int().min(1).max(20),
        role,
        purpose,
      }),
    )
    .max(MAX_PLAN_ITEMS)
    .default([]),
  packages: z
    .array(
      z.strictObject({
        package: slug,
        quantity: z.number().int().min(1).max(10),
        role,
        purpose,
      }),
    )
    .max(MAX_PLAN_PACKAGES)
    .default([]),
});

const lineSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['equipment', 'package'], required: true },
    slug: { type: String, required: true },
    quantity: { type: Number, required: true },
    role: { type: String, enum: ['essential', 'optional'], default: 'essential' },
    purpose: { type: String, maxlength: 200, default: '' },
  },
  { _id: false },
);

const planSchema = new mongoose.Schema(
  {
    // Batch E: a public WhatsApp plan has no customer; it is owned by the sender's contact
    // and can be read or revised only in that WhatsApp conversation (never proposed).
    customer: {
      type: ObjectId,
      ref: 'User',
      default: null,
      required() {
        return !this.waContact;
      },
    },
    waContact: { type: ObjectId, ref: 'WhatsappContact', default: undefined },
    channel: { type: String, enum: ['web', 'whatsapp'], default: 'web' },
    conversation: { type: ObjectId, ref: 'AiConversation', default: null },
    status: { type: String, enum: PLAN_STATUSES, default: 'current' },
    requirements: { type: Mixed, required: true },
    startAt: { type: Date, required: true },
    endAt: { type: Date, required: true },
    lines: { type: [lineSchema], default: [] },
    notes: { type: [String], default: [] },
    quoteVersion: { type: String, required: true },
    planVersion: { type: String, required: true },
    pricedAt: { type: Date, required: true },
    // Customer-facing plan (snapshot of the backend-built view; live status added on read).
    snapshot: { type: Mixed, required: true },
    supersededBy: { type: ObjectId, default: null },
    proposal: { type: ObjectId, default: null },
    proposingUntil: { type: Date, default: null },
  },
  { timestamps: true },
);
planSchema.index({ customer: 1, conversation: 1, status: 1 });
planSchema.index({ waContact: 1, status: 1 }, { sparse: true });
// Plans are working records (like proposals): removed after 30 days.
planSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

export const AiEventPlan = mongoose.models.AiEventPlan ?? mongoose.model('AiEventPlan', planSchema);

// ---- helpers ---------------------------------------------------------------------------------

const PKT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const pkt = (value) => `${PKT.format(new Date(value))} PKT`;
const rs = (n) => `Rs ${Number(n).toLocaleString('en-US')}`;
const clip = (value, max) => sanitizeText(value).slice(0, max);
const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sum = (rows, pick) => rows.reduce((s, r) => s + pick(r), 0);

function isPublic(doc) {
  return doc?.status === 'active' && doc.category?.status === 'active';
}

async function publicEquipment(slugs) {
  if (!slugs.length) return new Map();
  const docs = await Equipment.find({ slug: op({ $in: slugs }), status: 'active' })
    .populate('category', 'name slug status')
    .limit(40);
  return new Map(docs.filter(isPublic).map((d) => [d.slug, d]));
}

const VENUE_LABELS = { indoor: 'indoor', outdoor: 'outdoor', both: 'indoor and outdoor' };

/** "Wedding · 150 guests · outdoor" style title from validated requirements. */
function titleOf(req) {
  const type = req.eventType.charAt(0).toUpperCase() + req.eventType.slice(1);
  const parts = [type];
  if (req.guestCount) parts.push(`${req.guestCount.toLocaleString('en-US')} guests`);
  if (VENUE_LABELS[req.venue]) parts.push(VENUE_LABELS[req.venue]);
  return parts.join(' · ');
}

const OUTDOOR_SPEC = /weather|waterproof|water[- ]resist|splash|\bip[x0-9]{2}\b|outdoor|rain/i;
const CAPACITY_SPEC =
  /capacity|coverage|range|audience|guests|seats|throw|output|watt|lumen|lux|spl|power|beam/i;

function catalogueText(doc) {
  return [
    doc.description ?? '',
    ...(doc.specifications ?? []).map((s) => `${s.key} ${s.value}`),
  ].join(' ');
}

/**
 * Limitations the planner states itself (never model text): what the catalogue
 * does not record, so suitability cannot be confirmed.
 */
function catalogueLimitations(req, docs) {
  const out = [];
  if (req.guestCount) {
    const sized = docs.filter((d) =>
      (d.specifications ?? []).some((s) => CAPACITY_SPEC.test(s.key)),
    );
    out.push(
      sized.length === docs.length
        ? `Suitability for ${req.guestCount.toLocaleString('en-US')} guests depends on the venue; RentFlow cannot guarantee coverage from catalogue specifications alone.`
        : `The catalogue does not record audience size or coverage for ${docs
            .filter((d) => !sized.includes(d))
            .slice(0, 4)
            .map((d) => d.name)
            .join(
              ', ',
            )}, so RentFlow cannot confirm the setup is sufficient for ${req.guestCount.toLocaleString('en-US')} guests.`,
    );
  }
  if (req.venue === 'outdoor' || req.venue === 'both') {
    const unknown = docs.filter((d) => !OUTDOOR_SPEC.test(catalogueText(d)));
    if (unknown.length) {
      out.push(
        `Weather resistance is not recorded for ${unknown
          .slice(0, 4)
          .map((d) => d.name)
          .join(', ')}; check outdoor suitability (and power access) with the shop.`,
      );
    }
  }
  return out;
}

function unresolvedOf(req) {
  const out = [];
  if (!req.guestCount)
    out.push('Guest count not given — quantities are not sized to the audience.');
  if (req.venue === 'unknown') out.push('Venue not given (indoor or outdoor).');
  if (!req.budget) out.push('No budget given — no budget comparison was made.');
  else if (req.budget.basis === 'unclear')
    out.push(
      'Budget basis unclear: is it for the rental charge only, or the total upfront payment including refundable deposits?',
    );
  return out;
}

function budgetSummary(budget, quote, rows) {
  if (!budget) return null;
  const forTotals = (rentalSubtotal, depositTotal) =>
    evaluateBudget(
      { amount: budget.amount, per: 'total', basis: budget.basis, source: 'customer' },
      {
        quote: {
          billableHours: quote.billableHours,
          totals: { rentalSubtotal, depositTotal, totalPayable: rentalSubtotal + depositTotal },
        },
      },
    );
  const all = forTotals(quote.pricing.rentalSubtotal, quote.pricing.depositTotal);
  const essentials = rows.filter((r) => r.role === 'essential');
  const optional = rows.filter((r) => r.role === 'optional');
  const essentialCheck =
    all.status !== 'within' && optional.length && essentials.length
      ? forTotals(
          sum(essentials, (r) => r.rentalCharge),
          sum(essentials, (r) => r.depositTotal),
        )
      : null;
  const what = all.basis === 'upfront' ? 'total upfront payment' : 'rental charge';
  let explanation;
  if (all.status === 'within') {
    explanation = `The estimated ${all.basis === 'unclear' ? 'total upfront payment' : what} is within your ${rs(budget.amount)} budget.`;
  } else if (all.status === 'depends_on_basis') {
    explanation = `The rental charge (${rs(all.compared.rentalCharge)}) fits your ${rs(budget.amount)} budget, but the total upfront payment including refundable deposits (${rs(all.compared.totalUpfront)}) does not.`;
  } else {
    explanation = `The estimated ${what} (${rs(all.basis === 'upfront' ? all.compared.totalUpfront : all.compared.rentalCharge)}) is over your ${rs(budget.amount)} budget.`;
  }
  if (essentialCheck) {
    explanation += ` Without the optional items (${optional
      .map((r) => r.name)
      .join(
        ', ',
      )}) the plan would be rental ${rs(essentialCheck.compared.rentalCharge)} + refundable deposit ${rs(essentialCheck.compared.deposit)} = ${rs(essentialCheck.compared.totalUpfront)} upfront — ${essentialCheck.status === 'within' ? 'within' : essentialCheck.status === 'depends_on_basis' ? 'rental within, upfront over' : 'still over'} budget.`;
  }
  return {
    amount: budget.amount,
    basis: all.basis,
    status: all.status, // within | exceeds | depends_on_basis
    compared: all.compared,
    essentialsOnly: essentialCheck
      ? { status: essentialCheck.status, compared: essentialCheck.compared }
      : null,
    explanation,
    note: 'Refundable deposits are part of the upfront payment and are never hidden. No discounts apply.',
  };
}

// ---- views ---------------------------------------------------------------------------------

function liveStatus(doc, now) {
  if (doc.status === 'current' && doc.pricedAt.getTime() + PLAN_TTL_MS <= now.getTime())
    return 'stale';
  if (doc.status === 'proposing') return 'current';
  return doc.status;
}

/** The customer-facing plan with its live status (and its rental proposal, if any). */
export function planView(doc, now = new Date(), proposal = null) {
  const status = liveStatus(doc, now);
  return {
    ...doc.snapshot,
    id: String(doc._id),
    status, // current | stale | proposed | superseded | closed
    current: status === 'current' || status === 'stale',
    stale: status === 'stale',
    planVersion: doc.planVersion,
    validUntil: new Date(doc.pricedAt.getTime() + PLAN_TTL_MS).toISOString(),
    supersededBy: doc.supersededBy ? String(doc.supersededBy) : null,
    proposal: proposal ? proposalView(proposal, now) : null,
  };
}

// ---- service -------------------------------------------------------------------------------

export function createEventPlanService({ reservations, proposals, storage = null }) {
  const owned = async (user, id) => {
    if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Event plan not found');
    // Same 404 whether the plan does not exist or belongs to someone else.
    const doc = await AiEventPlan.findOne({ _id: id, customer: user._id });
    if (!doc) throw ApiError.notFound('Event plan not found');
    return doc;
  };

  /**
   * Validates and prices a plan. Throws ApiError (422 INVALID_PLAN for listings that
   * are not public, or the reservation service's own period / selection errors).
   */
  async function evaluate({ requirements, startAt, endAt, lines }, now) {
    const req = eventRequirementsSchema.parse(requirements);
    if (!lines.length) {
      throw ApiError.validation([{ path: 'items', message: 'Select at least one item' }]);
    }
    const items = lines.filter((l) => l.kind === 'equipment');
    const packages = lines.filter((l) => l.kind === 'package');
    if (items.length > MAX_PLAN_ITEMS || packages.length > MAX_PLAN_PACKAGES) {
      throw new ApiError(
        422,
        'PLAN_TOO_LARGE',
        `A single rental request can hold at most ${MAX_PLAN_ITEMS} equipment items and ${MAX_PLAN_PACKAGES} packages. Split the event into two requests.`,
      );
    }
    const dup = (list) => new Set(list.map((l) => l.slug)).size !== list.length;
    if (dup(items) || dup(packages)) {
      throw ApiError.validation([{ path: 'items', message: 'List each item once' }]);
    }

    // Listings must be customer-visible now (never invented, archived or hidden).
    const equipment = await publicEquipment(items.map((l) => l.slug));
    const publicPackages = packages.length ? await packagesService.listPublic() : [];
    const pkgBySlug = new Map(publicPackages.map((p) => [p.slug, p]));
    const missing = [
      ...items.filter((l) => !equipment.has(l.slug)).map((l) => `equipment "${l.slug}"`),
      ...packages.filter((l) => !pkgBySlug.has(l.slug)).map((l) => `package "${l.slug}"`),
    ];
    if (missing.length) {
      throw new ApiError(
        422,
        'INVALID_PLAN',
        `Not in the customer-visible catalogue: ${missing.slice(0, 4).join(', ')}. Use only identifiers returned by catalogue tools.`,
        missing.slice(0, 4).map((m) => ({ path: 'items', message: `${m} not found` })),
      );
    }

    const quote = await reservations.quote(
      {
        startAt,
        endAt,
        items: items.map((l) => ({ equipment: l.slug, quantity: l.quantity })),
        packages: packages.map((l) => ({ package: l.slug, quantity: l.quantity })),
      },
      now,
    );
    const free = new Map(quote.availability.map((a) => [a.equipment.slug, a]));

    const rows = [];
    for (const l of items) {
      const line = quote.lines.find((q) => !q.package && q.equipment.slug === l.slug);
      const doc = line.equipment;
      const a = free.get(l.slug);
      rows.push({
        kind: 'equipment',
        slug: l.slug,
        name: String(doc.name).slice(0, 120),
        brand: String(doc.brand ?? '').slice(0, 60),
        category: doc.category?.name ? { name: doc.category.name, slug: doc.category.slug } : null,
        quantity: l.quantity,
        role: l.role,
        purpose: clip(l.purpose, 200),
        dailyRate: line.pricing.dailyRate,
        hourlyRate: line.pricing.hourlyRate ?? null,
        unitDeposit: line.pricing.securityDeposit,
        billing: durationLabel(line.pricing.days * 24 + line.pricing.hours),
        rentalCharge: line.pricing.rentalCharge,
        depositTotal: line.pricing.deposit,
        includedAccessories: (doc.includedAccessories ?? []).slice(0, 6).map((x) => clip(x, 60)),
        imageUrl: doc.images?.[0]?.key && storage ? storage.urlFor(doc.images[0].key) : null,
        components: [],
        availability: {
          available: a.available,
          availableQuantity: a.availableQuantity,
          requestedQuantity: a.requestedQuantity,
        },
        alternatives: [],
      });
    }
    for (const l of packages) {
      const pkg = pkgBySlug.get(l.slug);
      const pkgLines = quote.lines.filter((q) => q.package?.slug === l.slug);
      const unavailable = pkgLines.filter((q) => !free.get(q.equipment.slug).available);
      rows.push({
        kind: 'package',
        slug: l.slug,
        name: String(pkg.name).slice(0, 120),
        brand: '',
        category: null,
        quantity: l.quantity,
        role: l.role,
        purpose: clip(l.purpose, 200),
        dailyRate: sum(pkgLines, (q) => q.pricing.dailyRate * (q.quantity / l.quantity)),
        hourlyRate: null,
        unitDeposit: sum(pkgLines, (q) => q.pricing.securityDeposit * (q.quantity / l.quantity)),
        billing: durationLabel(quote.billableHours),
        rentalCharge: sum(pkgLines, (q) => q.pricing.rentalCharge),
        depositTotal: sum(pkgLines, (q) => q.pricing.deposit),
        includedAccessories: [],
        imageUrl: null,
        components: pkgLines.map((q) => ({
          equipment: q.equipment.slug,
          name: String(q.equipment.name).slice(0, 120),
          quantity: q.quantity,
          available: free.get(q.equipment.slug).available,
        })),
        availability: {
          available: unavailable.length === 0,
          availableQuantity: unavailable.length
            ? Math.min(...unavailable.map((q) => free.get(q.equipment.slug).availableQuantity))
            : null,
          requestedQuantity: l.quantity,
        },
        alternatives: [],
      });
    }
    return { req, quote, rows, equipment, pkgBySlug };
  }

  /** Available same-category substitutes for unavailable equipment rows (bounded, one quote). */
  async function alternativesFor(rows, { startAt, endAt }, now) {
    const targets = rows
      .filter((r) => r.kind === 'equipment' && !r.availability.available && r.category)
      .slice(0, MAX_ALTERNATIVE_ROWS);
    if (!targets.length) return;
    const taken = new Set(rows.filter((r) => r.kind === 'equipment').map((r) => r.slug));
    const candidates = [];
    for (const row of targets) {
      const category = await Category.findOne({ slug: row.category.slug, status: 'active' });
      if (!category) continue;
      const docs = await Equipment.find({
        status: 'active',
        category: category._id,
        slug: op({ $nin: [...taken] }),
      })
        .populate('category', 'name slug status')
        .limit(40);
      const same = docs
        .filter((d) => isPublic(d) && d.category.slug === row.category.slug)
        .sort(
          (a, b) =>
            Math.abs(a.pricing.dailyRate - row.dailyRate) -
              Math.abs(b.pricing.dailyRate - row.dailyRate) || a.name.localeCompare(b.name),
        )
        .slice(0, MAX_ALTERNATIVES);
      for (const d of same) {
        if (candidates.length >= 8) break;
        if (candidates.some((c) => c.doc.slug === d.slug)) continue;
        candidates.push({ row, doc: d });
      }
    }
    if (!candidates.length) return;
    let quote;
    try {
      quote = await reservations.quote(
        {
          startAt,
          endAt,
          items: candidates.map((c) => ({ equipment: c.doc.slug, quantity: c.row.quantity })),
          packages: [],
        },
        now,
      );
    } catch {
      return; // alternatives are a convenience: never fail the plan for them
    }
    for (const c of candidates) {
      const a = quote.availability.find((x) => x.equipment.slug === c.doc.slug);
      const line = quote.lines.find((x) => x.equipment.slug === c.doc.slug);
      if (!a?.available || !line) continue;
      c.row.alternatives.push({
        equipment: c.doc.slug,
        name: String(c.doc.name).slice(0, 120),
        quantity: c.row.quantity,
        availableQuantity: a.availableQuantity,
        dailyRate: line.pricing.dailyRate,
        unitDeposit: line.pricing.securityDeposit,
        rentalCharge: line.pricing.rentalCharge,
        depositTotal: line.pricing.deposit,
      });
    }
  }

  /** Existing packages that contain only items already in the plan: same period, priced. */
  async function packageComparisons(rows, { startAt, endAt }, now) {
    const equipmentRows = new Map(
      rows.filter((r) => r.kind === 'equipment').map((r) => [r.slug, r]),
    );
    if (equipmentRows.size < 2) return [];
    const chosen = new Set(rows.filter((r) => r.kind === 'package').map((r) => r.slug));
    const candidates = (await packagesService.listPublic())
      .filter(
        (p) =>
          !chosen.has(p.slug) &&
          p.components.length >= 2 &&
          p.components.every((c) => {
            const row = equipmentRows.get(c.equipment.slug);
            return row && row.quantity >= c.quantity;
          }),
      )
      .slice(0, MAX_PACKAGE_COMPARISONS);
    const out = [];
    for (const pkg of candidates) {
      try {
        const q = await reservations.quote(
          { startAt, endAt, items: [], packages: [{ package: pkg.slug, quantity: 1 }] },
          now,
        );
        const individual = sum(pkg.components, (c) => {
          const row = equipmentRows.get(c.equipment.slug);
          return (row.rentalCharge / row.quantity) * c.quantity;
        });
        const difference = q.pricing.rentalSubtotal - individual;
        out.push({
          package: pkg.slug,
          name: String(pkg.name).slice(0, 120),
          covers: pkg.components.map((c) => ({
            equipment: c.equipment.slug,
            name: String(c.equipment.name).slice(0, 120),
            quantity: c.quantity,
          })),
          packageRental: q.pricing.rentalSubtotal,
          individualRental: individual,
          difference,
          available: q.available,
          summary:
            difference === 0
              ? `${pkg.name} covers ${pkg.components.length} of your items at the same rental price (${rs(q.pricing.rentalSubtotal)}); packages are a convenience, not a discount.`
              : `${pkg.name} would cost ${rs(Math.abs(difference))} ${difference < 0 ? 'less' : 'more'} in rental than the same items individually.`,
        });
      } catch {
        // a package that cannot be quoted is simply not compared
      }
    }
    return out;
  }

  /** Builds and stores a plan; supersedes the conversation's current plan. */
  async function build(
    user,
    { conversation = null, requirements, startAt, endAt, items = [], packages = [], notes = [] },
    now = new Date(),
    // Batch E: where the plan was made ({ channel: 'whatsapp', waContact }).
    origin = {},
  ) {
    const lines = [
      ...items.map((l) => ({ kind: 'equipment', slug: l.equipment, ...pick(l) })),
      ...packages.map((l) => ({ kind: 'package', slug: l.package, ...pick(l) })),
    ];
    const { req, quote, rows, equipment } = await evaluate(
      { requirements, startAt, endAt, lines },
      now,
    );
    await alternativesFor(rows, { startAt, endAt }, now);
    const comparisons = await packageComparisons(rows, { startAt, endAt }, now);

    const essentials = rows.filter((r) => r.role === 'essential');
    const optional = rows.filter((r) => r.role === 'optional');
    const unavailable = rows.filter((r) => !r.availability.available);
    const limitations = [
      ...unavailable.map(
        (r) =>
          `${r.name}: only ${r.availability.availableQuantity ?? 0} of ${r.availability.requestedQuantity} available for these dates${r.alternatives.length ? ' — available alternatives are listed' : ''}.`,
      ),
      ...catalogueLimitations(req, [...equipment.values()]),
    ];
    const cleanNotes = notes
      .map((n) => clip(n, 200))
      .filter(Boolean)
      .slice(0, 4);
    const snapshot = {
      estimate: true,
      label: 'Estimate — not a reservation',
      title: titleOf(req),
      summary: {
        eventType: req.eventType,
        guestCount: req.guestCount ?? null,
        venue: req.venue,
        existingEquipment: req.existingEquipment,
        preferences: req.preferences,
      },
      requirements: req,
      period: {
        startAt: quote.startAt.toISOString(),
        endAt: quote.endAt.toISOString(),
        text: `${pkt(quote.startAt)} → ${pkt(quote.endAt)}`,
        billableHours: quote.billableHours,
        duration: durationLabel(quote.billableHours),
      },
      items: rows,
      totals: {
        currency: 'PKR',
        rentalSubtotal: quote.pricing.rentalSubtotal,
        depositTotal: quote.pricing.depositTotal,
        totalPayable: quote.pricing.totalPayable,
        essential: {
          rentalSubtotal: sum(essentials, (r) => r.rentalCharge),
          depositTotal: sum(essentials, (r) => r.depositTotal),
          totalPayable: sum(essentials, (r) => r.rentalCharge + r.depositTotal),
        },
        optional: {
          rentalSubtotal: sum(optional, (r) => r.rentalCharge),
          depositTotal: sum(optional, (r) => r.depositTotal),
          totalPayable: sum(optional, (r) => r.rentalCharge + r.depositTotal),
        },
        additionalCharges: [],
      },
      budget: budgetSummary(req.budget, quote, rows),
      availability: {
        allAvailable: quote.available,
        unavailableCount: unavailable.length,
      },
      packageComparisons: comparisons,
      limitations,
      notes: cleanNotes,
      unresolved: unresolvedOf(req),
      pricedAt: now.toISOString(),
      quoteVersion: quote.quoteVersion,
    };
    const planVersion = sha({
      quoteVersion: quote.quoteVersion,
      lines: lines.map(({ kind, slug: s, quantity, role: r }) => [kind, s, quantity, r]),
      requirements: req,
    });
    // `user` is the session customer, or { waContact } for a public WhatsApp sender.
    const publicOwner = !user?._id && user?.waContact ? user.waContact : null;
    const waContact = publicOwner ?? origin.waContact ?? null;
    const doc = await AiEventPlan.create({
      customer: publicOwner ? null : user._id,
      ...(waContact && { waContact }),
      channel: origin.channel ?? (publicOwner ? 'whatsapp' : 'web'),
      conversation,
      requirements: req,
      startAt,
      endAt,
      lines,
      notes: cleanNotes,
      quoteVersion: quote.quoteVersion,
      planVersion,
      pricedAt: now,
      snapshot,
    });
    if (conversation && !publicOwner) {
      await AiEventPlan.updateMany(
        {
          customer: user._id,
          conversation,
          status: op({ $in: ['current', 'proposed'] }),
          _id: op({ $ne: doc._id }),
        },
        { $set: { status: 'superseded', supersededBy: doc._id } },
      );
    }
    // Batch E: in a WhatsApp conversation the newest plan of that chat replaces the previous.
    if (doc.waContact) {
      await AiEventPlan.updateMany(
        {
          waContact: doc.waContact,
          status: 'current',
          _id: op({ $ne: doc._id }),
        },
        { $set: { status: 'superseded', supersededBy: doc._id } },
      );
    }
    return doc;
  }

  const NOT_CURRENT = {
    superseded: 'This plan was replaced by a newer one. Use the latest plan.',
    closed: 'This plan belongs to a deleted conversation.',
  };
  const notCurrent = (status) =>
    new ApiError(409, 'PLAN_NOT_CURRENT', NOT_CURRENT[status] ?? 'This plan is not current.', [
      { status },
    ]);

  function assertVersion(doc, planVersion) {
    if (planVersion !== doc.planVersion) {
      throw new ApiError(
        409,
        'PLAN_STALE',
        'This plan changed since it was shown. Review the latest plan first.',
      );
    }
  }

  const selectionOf = (doc) => ({
    items: doc.lines
      .filter((l) => l.kind === 'equipment')
      .map((l) => ({ equipment: l.slug, quantity: l.quantity, role: l.role, purpose: l.purpose })),
    packages: doc.lines
      .filter((l) => l.kind === 'package')
      .map((l) => ({ package: l.slug, quantity: l.quantity, role: l.role, purpose: l.purpose })),
  });

  /**
   * Structured customization: a NEW validated plan from changed dates, budget,
   * quantities, removals, a replacement or a plain price refresh.
   */
  async function revise(user, id, changes) {
    const now = new Date();
    const doc = await owned(user, id);
    if (!['current', 'proposed'].includes(doc.status)) throw notCurrent(doc.status);
    assertVersion(doc, changes.planVersion);
    const { items, packages } = selectionOf(doc);
    let lines = [
      ...items.map((l) => ({ kind: 'equipment', slug: l.equipment, ...pick(l) })),
      ...packages.map((l) => ({ kind: 'package', slug: l.package, ...pick(l) })),
    ];
    const key = (x) => `${x.kind}:${x.slug}`;
    const has = (x) => lines.some((l) => key(l) === key(x));
    for (const q of changes.quantities ?? []) {
      if (!has(q)) throw ApiError.validation([{ path: 'quantities', message: 'Not in this plan' }]);
      lines = lines.map((l) => (key(l) === key(q) ? { ...l, quantity: q.quantity } : l));
    }
    for (const r of changes.remove ?? []) {
      if (!has(r)) throw ApiError.validation([{ path: 'remove', message: 'Not in this plan' }]);
      lines = lines.filter((l) => key(l) !== key(r));
    }
    for (const r of changes.roles ?? []) {
      if (!has(r)) throw ApiError.validation([{ path: 'roles', message: 'Not in this plan' }]);
      lines = lines.map((l) => (key(l) === key(r) ? { ...l, role: r.role } : l));
    }
    if (changes.replace) {
      const { from, to } = changes.replace;
      if (!has(from))
        throw ApiError.validation([{ path: 'replace.from', message: 'Not in this plan' }]);
      if (lines.some((l) => l.kind === 'equipment' && l.slug === to)) {
        throw ApiError.validation([{ path: 'replace.to', message: 'Already in this plan' }]);
      }
      lines = lines.map((l) =>
        key(l) === key(from)
          ? {
              kind: 'equipment',
              slug: to,
              quantity: l.quantity,
              role: l.role,
              purpose: l.purpose,
            }
          : l,
      );
    }
    if (!lines.length) {
      throw new ApiError(
        422,
        'PLAN_EMPTY',
        'A plan needs at least one item. Ask Flo for a new plan instead.',
      );
    }
    const requirements = { ...doc.requirements };
    if (changes.budget !== undefined) {
      if (changes.budget === null) delete requirements.budget;
      else requirements.budget = changes.budget;
    }
    const next = await build(
      user,
      {
        conversation: doc.conversation,
        requirements,
        startAt: changes.startAt ?? doc.startAt,
        endAt: changes.endAt ?? doc.endAt,
        items: lines
          .filter((l) => l.kind === 'equipment')
          .map((l) => ({ equipment: l.slug, ...pick(l) })),
        packages: lines
          .filter((l) => l.kind === 'package')
          .map((l) => ({ package: l.slug, ...pick(l) })),
        notes: doc.notes,
      },
      now,
    );
    // Without a conversation `build` cannot supersede: do it explicitly.
    await AiEventPlan.updateOne(
      { _id: doc._id, status: op({ $in: ['current', 'proposed'] }) },
      { $set: { status: 'superseded', supersededBy: next._id } },
    );
    return next;
  }

  /**
   * Turns the current plan into a rental-request proposal (existing proposal flow).
   * Revalidates first: changed prices or availability produce a NEW plan to review.
   * Concurrent or repeated calls return the same proposal (claim on the plan).
   */
  async function propose(user, id, { planVersion }) {
    const now = new Date();
    const doc = await owned(user, id);
    if (doc.status === 'proposed' && doc.proposal) {
      const existing = await AiRentalProposal.findOne({ _id: doc.proposal, customer: user._id });
      const open =
        existing && ['proposed', 'submitted'].includes(proposalView(existing, now).status);
      if (open) return { plan: doc, proposal: existing, replayed: true };
    }
    if (!['current', 'proposing', 'proposed'].includes(doc.status)) throw notCurrent(doc.status);
    assertVersion(doc, planVersion);
    if (doc.status === 'proposing' && doc.proposingUntil > now) {
      throw new ApiError(409, 'PLAN_BUSY', 'This plan is already being turned into a request.');
    }

    // Revalidate the exact selection now (prices and availability may have moved).
    const { items, packages } = selectionOf(doc);
    const fresh = await reservations.quote(
      {
        startAt: doc.startAt,
        endAt: doc.endAt,
        items: items.map(({ equipment, quantity }) => ({ equipment, quantity })),
        packages: packages.map(({ package: p, quantity }) => ({ package: p, quantity })),
      },
      now,
    );
    if (fresh.quoteVersion !== doc.quoteVersion || !fresh.available) {
      const next = await build(
        user,
        {
          conversation: doc.conversation,
          requirements: doc.requirements,
          startAt: doc.startAt,
          endAt: doc.endAt,
          items,
          packages,
          notes: doc.notes,
        },
        now,
      );
      await AiEventPlan.updateOne(
        { _id: doc._id, status: op({ $in: ['current', 'proposed'] }) },
        { $set: { status: 'superseded', supersededBy: next._id } },
      );
      throw new ApiError(
        409,
        fresh.available ? 'PLAN_CHANGED' : 'PLAN_UNAVAILABLE',
        fresh.available
          ? 'Prices changed since this estimate. Review the updated plan before submitting.'
          : 'Some equipment in this plan is not available for these dates. Nothing was submitted — remove or replace it first.',
        [{ plan: planView(next, now) }],
      );
    }

    // Claim the plan so a double click prepares only one proposal.
    const claimed = await AiEventPlan.findOneAndUpdate(
      {
        _id: doc._id,
        $or: [
          { status: 'current' },
          { status: 'proposed', proposal: doc.proposal },
          { status: 'proposing', proposingUntil: op({ $lte: now }) },
        ],
      },
      { $set: { status: 'proposing', proposingUntil: new Date(now.getTime() + 30_000) } },
      { returnDocument: 'after' },
    );
    if (!claimed) {
      const latest = await owned(user, id);
      if (latest.status === 'proposed' && latest.proposal) {
        const existing = await AiRentalProposal.findOne({
          _id: latest.proposal,
          customer: user._id,
        });
        if (existing) return { plan: latest, proposal: existing, replayed: true };
      }
      if (latest.status === 'proposing') {
        throw new ApiError(409, 'PLAN_BUSY', 'This plan is already being turned into a request.');
      }
      throw notCurrent(latest.status);
    }
    let proposal;
    try {
      proposal = await proposals.prepare(
        user,
        {
          conversation: doc.conversation,
          items: items.map(({ equipment, quantity }) => ({ equipment, quantity })),
          packages: packages.map(({ package: p, quantity }) => ({ package: p, quantity })),
          startAt: doc.startAt,
          endAt: doc.endAt,
          customerNotes: `Event plan: ${doc.snapshot.title}`.slice(0, 300),
        },
        now,
      );
    } catch (error) {
      await AiEventPlan.updateOne(
        { _id: doc._id, status: 'proposing' },
        { $set: { status: 'current', proposingUntil: null } },
      );
      throw error;
    }
    const plan = await AiEventPlan.findOneAndUpdate(
      { _id: doc._id },
      { $set: { status: 'proposed', proposal: proposal._id, proposingUntil: null } },
      { returnDocument: 'after' },
    );
    return { plan, proposal, replayed: false };
  }

  async function get(user, id) {
    const doc = await owned(user, id);
    const proposal = doc.proposal
      ? await AiRentalProposal.findOne({ _id: doc.proposal, customer: user._id })
      : null;
    return { doc, proposal };
  }

  async function closeForConversation(user, conversation) {
    await AiEventPlan.updateMany(
      { customer: user._id, conversation, status: op({ $ne: 'superseded' }) },
      { $set: { status: 'closed' } },
    );
  }

  /** Replaces stored plan snapshots in messages with their live state. */
  async function hydrate(user, messages) {
    const ids = messages
      .map((m) => m.structured?.eventPlan?.id)
      .filter((v) => v && mongoose.isValidObjectId(v));
    if (!ids.length) return messages;
    const docs = await AiEventPlan.find({ _id: op({ $in: ids }), customer: user._id });
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    const proposalIds = docs.map((d) => d.proposal).filter(Boolean);
    const proposalDocs = proposalIds.length
      ? await AiRentalProposal.find({ _id: op({ $in: proposalIds }), customer: user._id })
      : [];
    const proposalsById = new Map(proposalDocs.map((p) => [String(p._id), p]));
    const now = new Date();
    return messages.map((m) => {
      const id = m.structured?.eventPlan?.id;
      if (!id) return m;
      const plain = typeof m.toObject === 'function' ? m.toObject() : m;
      const doc = byId.get(id);
      return {
        ...plain,
        structured: {
          ...plain.structured,
          eventPlan: doc
            ? planView(doc, now, doc.proposal ? proposalsById.get(String(doc.proposal)) : null)
            : { ...plain.structured.eventPlan, status: 'closed', current: false },
        },
      };
    });
  }

  return { build, revise, propose, get, hydrate, closeForConversation };
}

function pick(l) {
  return { quantity: l.quantity, role: l.role ?? 'essential', purpose: l.purpose ?? '' };
}

/** Figures of a plan (for grounding the model's text against it). */
export function planFigures(view) {
  return {
    totals: view.totals,
    budget: view.budget?.compared ?? null,
    essentialsOnly: view.budget?.essentialsOnly?.compared ?? null,
    items: view.items.map((r) => ({
      dailyRate: r.dailyRate,
      unitDeposit: r.unitDeposit,
      rentalCharge: r.rentalCharge,
      depositTotal: r.depositTotal,
      quantity: r.quantity,
      alternatives: r.alternatives.map((a) => [a.dailyRate, a.rentalCharge, a.depositTotal]),
    })),
    packageComparisons: view.packageComparisons.map((p) => [
      p.packageRental,
      p.individualRental,
      p.difference,
    ]),
    guests: view.summary.guestCount,
    budgetAmount: view.budget?.amount ?? null,
  };
}
